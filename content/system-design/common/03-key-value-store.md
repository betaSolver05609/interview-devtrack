---
title: Design a Key-Value Store
summary: Build a distributed get/put store holding 10 TB across dozens of nodes that stays writable through node and network failures and resolves conflicting writes.
level: Medium
topics: [Consistent hashing, Replication, Quorums, Conflict resolution, LSM trees]
---

## Clarify requirements

**Interviewer:** Design a distributed key-value store. Clients put, get and delete values by key.

**You:** OK. Let me start with the interface. Is it just `get`, `put` and `delete` by exact key, or do we need range scans or prefix listing too?

**Interviewer:** Point operations are the core. Optional TTL on keys. Range scans are out of scope.

**You:** That matters a lot, because without range scans I can hash keys to partitions, which spreads load evenly. What are the sizes: how many keys, and how big are values?

**Interviewer:** About 10 billion keys, values average 1 KB and are capped at 1 MB. Data doubles every year.

**You:** What's the traffic, and what latency do clients expect?

**Interviewer:** 100k reads a second and 20k writes a second at peak. p99 under 10 ms for both.

**You:** Now the important one. When there's a network partition or a few nodes are down, would you rather the store keep accepting writes and maybe return a slightly stale or conflicting value, or refuse writes to stay strictly consistent?

**Interviewer:** Think of things like shopping carts and session data. Being unwritable is worse than a brief inconsistency.

**You:** So availability first, with eventual consistency by default. I'd still let callers ask for a stronger read per request when they need it. And durability: once we acknowledge a write, can it ever be lost?

**Interviewer:** No. An acknowledged write must survive a node crash.

**You:** Here's my summary.

- **Functional:** `get(key)`, `put(key, value, ttl?)`, `delete(key)`; binary values up to 1 MB; per-request consistency level; conflicting concurrent writes are detected and resolved, not silently lost.
- **Non-functional:** 10 billion keys, ~10 TB raw, doubling yearly; 100k reads and 20k writes a second; p99 under 10 ms; always writable while any replica is reachable; acknowledged writes are durable; adding nodes doesn't need downtime.

**Interviewer:** Yes, that's the brief.

> **Coach:** The partition question decides the whole architecture. "Always writable" leads to leaderless replication with quorums and conflict resolution; "strictly consistent" leads to a leader per partition with Raft. Ask it before drawing anything.

## Estimate scale

**You:** Let me size the cluster.

| Quantity | Working | Result |
|----------|---------|--------|
| Raw data | 10B × ~1 KB | ~10 TB |
| Replicated | × 3 replicas | ~30 TB |
| Per node | 4 TB NVMe, kept ≤ 50% full for compaction headroom | ~2 TB usable |
| Nodes today | 30 TB ÷ 2 TB | ~15, so start at ~24 |
| Next year | data doubles | ~48 nodes |
| Ops per node | (100k reads × 2 + 20k writes × 3) ÷ 24 | ~11k ops / sec |

**You:** Each read touches 2 replicas and each write 3, given the quorum settings I'll propose. Around 11k ops a second per node is comfortable for an SSD-backed LSM engine. What this tells me: the cluster will grow from roughly 24 to 50 nodes within a year, so adding nodes must move only a small fraction of data. That's the requirement that points at consistent hashing.

## API design

**You:** A small binary RPC protocol, shown here as HTTP for readability.

```text
PUT    /kv/{key}?w=2           body: bytes, header: X-TTL: 3600
       header: X-Context: <opaque version token from the last read>
       -> 204
GET    /kv/{key}?r=2
       -> 200 body: bytes, X-Context: <version token>
       -> 300 multiple values + one merged context (conflict siblings)
       -> 404
DELETE /kv/{key}?w=2           header: X-Context
       -> 204
```

**You:** The context token is the important part: it's the vector clock of the version the client read. Sending it back on `put` tells the store "this write supersedes what I saw", which is how we tell an update from a concurrent conflicting write. The `r` and `w` parameters let a caller trade latency for consistency per request.

## Data model

**You:** Each stored record looks like this:

```text
key          bytes (up to 256 B)
value        bytes (up to 1 MB), or a tombstone marker on delete
vclock       list of (nodeId, counter) pairs
expires_at   timestamp, nullable
```

**You:** On each node, the storage engine is an **LSM tree**, like RocksDB. A write appends to a write-ahead log and fsyncs, goes into an in-memory memtable, and is acknowledged. Full memtables flush to immutable sorted SSTable files, and background compaction merges them. Reads check the memtable, then SSTables newest first, with a Bloom filter per SSTable so most files are skipped without a disk read. I'd choose an LSM over a B-tree because writes are sequential, which suits 20k writes a second plus replication traffic, and our 4:1 read mix is well served by Bloom filters and a block cache.

**You:** The partition key is the hash of the key. With no range scans, hashing gives even spread.

## High-level design

**You:** Here's the overall shape. It's leaderless: every node can coordinate any request.

```text
 clients (smart client library knows the ring, or goes via any node)
    |
    v
 +-------------------+  hash(key) -> ring position -> N=3 replicas
 | coordinator node  |------------------------------------+
 +---------+---------+                                    |
           |  parallel RPCs to the 3 replicas             |
     +-----+-----------+------------------+               |
     v                 v                  v               |
 +--------+        +--------+         +--------+          |
 | node B |        | node C |         | node D |   (each: WAL ->
 | LSM    |        | LSM    |         | LSM    |    memtable ->
 +--------+        +--------+         +--------+    SSTables)
     ^                 ^                  ^
     +---- gossip membership + failure detection ----+
     +---- Merkle-tree anti-entropy between replicas -+
```

**You:** **Write path:** the coordinator hashes the key, finds its three replicas on the ring, and sends the write to all three in parallel with a new vector clock. When `W=2` of them have written to their WAL, it acknowledges the client. The third replica catches up asynchronously.

**You:** **Read path:** the coordinator asks all three replicas, waits for `R=2` responses, and compares vector clocks. If one version descends from the other, it returns the newer one and, in the background, writes it to any replica that was behind. That's **read repair**. If the versions are concurrent, it returns both as siblings.

**You:** With N=3, R=2, W=2, we get `R + W > N`, so in normal operation every read quorum overlaps the latest write quorum. Callers who want lower latency can read with R=1 and accept staleness.

**Interviewer:** Does `R + W > N` make it strongly consistent?

**You:** No, and it's worth being precise. It gives read-your-latest-acknowledged-write in the common case. But with sloppy quorums, which I'll use for availability, the W nodes may not be the "home" replicas, so overlap isn't guaranteed. And concurrent writes can still conflict. If a caller needs true linearizability, such as for a uniqueness check, this design isn't the right tool. That would need a leader per partition with Raft, at the cost of writes being blocked during leader elections.

> **Coach:** Interviewers love asking whether quorum overlap equals strong consistency. Saying "no, and here's exactly when it breaks" scores far better than claiming it does.

## Deep dive: Partitioning and replication

**Interviewer:** How do keys map to nodes as the cluster grows from 24 to 48?

**You:** Options:

| Scheme | Adding a node moves | Problem |
|--------|---------------------|---------|
| `hash(key) mod N` | almost every key | unusable when N changes |
| Consistent hashing, one token per node | ~1/N of keys | uneven ranges, and all load from a dead node lands on one neighbor |
| Consistent hashing with virtual nodes | ~1/N of keys, from many nodes | a bit more metadata |

**You:** I'd use **consistent hashing with virtual nodes**. The hash space, say 64-bit, is a ring. Each physical node owns about 256 random tokens on it. A key belongs to the first token clockwise from its hash, and its N=3 replicas are the next three tokens that belong to *distinct physical nodes*, ideally in distinct racks or availability zones. That list is the key's **preference list**.

**You:** Virtual nodes give three things. Ranges are even, because 256 random tokens per node average out. When a node joins, it takes a small slice from *every* existing node instead of halving one neighbor, so rebalancing is spread out. And a stronger machine can simply hold more tokens.

**You:** Membership spreads by **gossip**: every second, each node exchanges its view of the ring and heartbeat counters with a few random peers, so a change reaches all 50 nodes in a few seconds with no central coordinator. A phi-accrual failure detector marks a node as suspect based on how late its heartbeats are, rather than on one fixed timeout.

**Interviewer:** Node C in a key's preference list is down. What happens to writes?

**You:** With a strict quorum, the write still succeeds if B and D answer, since W=2. If two replicas are down, a strict quorum would fail the write, which contradicts "always writable". So I'd use a **sloppy quorum with hinted handoff**: the coordinator writes to the next healthy node on the ring, say E, with a hint saying "this belongs to C". E keeps hinted writes in a separate store and replays them to C when gossip says C is back, then deletes them. Writes keep succeeding through a failure, and the data finds its way home.

**Interviewer:** And if C is gone for good?

**You:** Then an operator, or automation after something like 30 minutes, removes C from the ring. Its tokens' ranges are now owned by the next nodes, which stream the data from the surviving replicas. Hints are a short-term fix; for permanent loss, re-replication from the other two copies restores N=3.

## Deep dive: Conflict resolution and repair

**Interviewer:** Two clients update the same cart during a partition. What happens?

**You:** First we have to *detect* that the writes were concurrent rather than one following the other. Options:

| Approach | How | Cost |
|----------|-----|------|
| Last-write-wins by timestamp | highest wall-clock timestamp wins | Silently drops one write; clock skew can drop the *newer* one |
| Vector clocks | each version carries (node, counter) pairs; compare to see if one descends from the other | Detects concurrency exactly; the client must merge siblings |
| CRDTs | data types that merge automatically (sets, counters) | Only works for data that fits a CRDT type |

**You:** I'd use **vector clocks** by default, with LWW as an opt-in per table for data where losing a concurrent write is fine, like a "last seen" timestamp. Here's the cart example:

1. The cart is at version `[A:1]`. Client 1 reads it, adds an item, and writes through node A: `[A:2]`.
2. During a partition, client 2 also read `[A:1]`, removes an item, and writes through node B: `[A:1, B:1]`.
3. Neither clock descends from the other, so a later read returns both siblings.
4. The application merges them (for a cart, a union of items) and writes back with the merged context `[A:2, B:1]`, which supersedes both.

**You:** To stop vector clocks from growing forever, we cap them at about 10 entries and drop the oldest by timestamp. That can very rarely turn a descendant into a false conflict, which only causes an unnecessary merge, never data loss.

**Interviewer:** Deletes? If a replica missed the delete, won't read repair bring the value back?

**You:** Yes, which is why a delete writes a **tombstone** with its own vector clock rather than removing the record. The tombstone wins over older versions everywhere. Tombstones are purged by compaction only after a grace period, say 10 days, which must be longer than the longest time a replica might be offline before being repaired. Otherwise a deleted key can come back from a stale replica.

**Interviewer:** Read repair only fixes keys that get read. What about cold keys?

**You:** **Anti-entropy with Merkle trees.** Each node keeps a Merkle tree per token range: leaves are hashes of key buckets, parents hash their children. Two replicas compare roots; if they match, the range is identical. If not, they walk down only the differing branches, so finding a few divergent keys among millions costs a handful of hash exchanges, not a full scan. This runs continuously in the background at low priority.

> **Coach:** Hinted handoff, read repair and Merkle anti-entropy are three layers of repair for three time scales: seconds, on-read, and background. Naming all three, and what each one misses, shows a complete picture of eventual consistency.

## Bottlenecks and trade-offs

**You:** Where it gets strained:

- **Hot keys:** one viral key lands on three nodes. For read-heavy hot keys, a client-side cache with a short TTL or reading with R=1 from any replica spreads load. A hot write key is fundamentally limited to its replicas, so the fix is in the data model, like splitting one counter into 10 sub-keys.
- **Compaction:** LSM compaction competes with foreground I/O and can spike p99. Throttle compaction bandwidth and keep disks at most about 50% full.
- **Rebalancing:** streaming data to a new node is rate-limited so it doesn't starve live traffic; adding 24 nodes is done a few at a time.
- **Large values:** 1 MB values hurt tail latency. Above about 100 KB, I'd store the value in blob storage and keep a pointer.
- **Durability:** WAL fsync before ack, plus 3 replicas across zones. I'd group-commit fsyncs every few milliseconds to keep write throughput high.
- **Monitoring:** p99 per operation, hinted-handoff queue size, read-repair rate, sibling rate, compaction backlog and disk usage per node.

**You:** What I gave up deliberately: strong consistency, in exchange for writes that succeed through failures; exact simplicity, since clients must handle siblings; and range scans, in exchange for even, hash-based distribution.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: a leaderless store where consistent hashing with virtual nodes places each key on three replicas, tunable quorums of N=3, R=2, W=2 serve reads and writes, vector clocks detect conflicting writes, and hinted handoff, read repair and Merkle trees bring replicas back into agreement. Each node runs an LSM engine with a WAL for durability. With more time, I'd add multi-datacenter replication with a local quorum per datacenter, so writes never wait on cross-region latency. I'd add CRDT types for counters and sets so common cases merge without application code. And I'd offer a strongly consistent mode for selected tables using Raft per partition.

**Interviewer:** OK, let's stop there.

## Cheat sheet

- **Core idea:** Dynamo-style leaderless store: consistent hashing, N replicas, tunable R/W quorums, and repair mechanisms for eventual consistency.
- **Numbers:** 10B × 1 KB = 10 TB, 30 TB replicated, ~24 nodes growing to ~48; N=3, R=2, W=2.
- **Partitioning:** consistent hashing with ~256 virtual nodes per machine; replicas on distinct nodes and zones.
- **Availability:** sloppy quorum plus hinted handoff keeps writes flowing when replicas are down.
- **Conflicts:** vector clocks detect concurrent writes and return siblings for the client to merge; LWW only where losing a write is fine.
- **Repair:** hinted handoff (seconds), read repair (on read), Merkle-tree anti-entropy (background); tombstones with a grace period for deletes.
- **Storage:** LSM tree with WAL, memtable, SSTables, Bloom filters and compaction.
- **Trap:** claiming `R + W > N` means linearizable; sloppy quorums and concurrent writes break that.
