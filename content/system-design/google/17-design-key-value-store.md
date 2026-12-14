---
title: Design a Key-Value Store
summary: A distributed get/put store across a hundred nodes that stays writable through node and network failures, with tunable consistency, conflict resolution and disk compaction.
level: Hard
topics: [Consistent hashing, Replication, Quorums, Vector clocks, Gossip protocol, LSM trees]
---

## Clarify requirements

**Interviewer:** Design a distributed key-value store. Simple `get(key)` and `put(key, value)`, highly available.

**You:** OK. The biggest design choice is what happens during a network partition, so let me start there. If replicas can't talk to each other, should we keep accepting writes on both sides and reconcile later, or refuse writes on the minority side to stay consistent?

**Interviewer:** Keep accepting writes. Think of a shopping cart or session data: a rejected write is worse than a conflict we fix later.

**You:** Then this is an AP system in CAP terms, Dynamo-style rather than Spanner-style. Do callers ever need read-your-writes or stronger guarantees for specific keys?

**Interviewer:** Some callers want stronger reads. Make it tunable per request if you can.

**You:** What sizes are we talking about? Keys, values and total data?

**Interviewer:** Keys under 256 bytes, values average 1 KB, max 1 MB. About 50 billion keys.

**You:** Traffic and latency?

**Interviewer:** 500k operations a second at peak, roughly half reads, half writes. p99 under 10 ms within a region.

**You:** Do we need range scans or secondary indexes, or only point lookups?

**Interviewer:** Only point lookups.

**You:** Single region or multi-region?

**Interviewer:** Start with one region across three zones. Mention multi-region.

**You:** Summary:

- **Functional:** `get(key)` returns a value, or several conflicting versions plus a context; `put(key, value, context)`; `delete(key)`; per-request consistency level.
- **Non-functional:** always writable through node or zone failure and partitions; p99 under 10 ms; 500k ops/sec; ~50 TB of user data; durable (no acknowledged write lost to a single failure); eventual consistency by default.

**Interviewer:** That's it.

> **Coach:** Asking about the partition behavior first is the right opening, because every later choice (quorums, vector clocks, hinted handoff) follows from "stay writable". Interviewers on this question want to hear you pick a side of CAP explicitly, with a use case to justify it.

## Estimate scale

**You:** Sizing the cluster:

| Quantity | Working | Result |
|----------|---------|--------|
| Raw data | 50B × (1 KB + ~100 B key and metadata) | ~55 TB |
| Replicated | × 3 | ~165 TB |
| With compaction headroom | × ~1.5 for LSM space amplification | ~250 TB |
| Nodes | 250 TB ÷ ~3 TB usable NVMe per node | ~85, say 90 |
| Ops per node | 500k × 3 replicas ÷ 90 | ~17k replica ops / sec |

**You:** 17k replica operations a second per node is comfortable for an LSM engine on NVMe. Writes are sequential appends; reads are a memtable check plus, at worst, a few SSTable lookups that Bloom filters mostly skip. So the hard parts aren't raw capacity. They're replication semantics, failure handling and keeping compaction from hurting tail latency.

## API design

**You:** The client-facing API:

```text
get(key, consistency = ONE | QUORUM | ALL)
  -> { values: [bytes], context: opaque }     // >1 value means a conflict

put(key, value, context, consistency = ONE | QUORUM | ALL)
  -> OK                                        // context from the last get

delete(key, context) -> OK                     // writes a tombstone
```

**You:** The `context` is the opaque version information, the vector clock. The client passes back what it read, so the store knows which versions this write supersedes. If a `get` returns two values, the application merges them, like taking the union of two carts, and writes the result with the combined context.

## Data model

**You:** Each replica stores, per key:

```text
key -> [ (value | tombstone, vector_clock, write_ts) ... ]   // usually 1 entry
vector_clock = { node_id: counter, ... }                       // e.g. {A:3, C:1}
```

**You:** Storage on each node is an LSM tree: writes go to a commit log and an in-memory memtable, which flushes to immutable sorted files called SSTables. That suits a 50% write workload far better than a B-tree updating pages in place. The partition key is the key itself, hashed with a uniform hash like MurmurHash onto a consistent-hash ring.

## High-level design

**You:** Here's the overall shape.

```text
           clients (smart client or via any node)
                      |
                      v
          +-----------------------+
          | coordinator = any     |   preference list for key k:
          | node owning k         |   first 3 distinct nodes clockwise
          +-----+-------+------+--+
                |       |      |
        replica |  replica     | replica           gossip every 1 s
                v       v      v                 <------------------->
          +--------+ +--------+ +--------+       +--------+ +--------+
          | Node B | | Node C | | Node D |  ...  | Node X | | Node Y |
          | zone 1 | | zone 2 | | zone 3 |       |        | |        |
          +---+----+ +---+----+ +---+----+       +--------+ +--------+
              |          |          |
          commit log + memtable + SSTables (LSM), Merkle trees per range
```

**You:** **Partitioning:** the ring has about 256 virtual nodes per physical node, so data spreads evenly and a failed node's load spreads over many peers. A key's **preference list** is the first three distinct physical nodes clockwise from its hash, chosen so they land in three different zones.

**You:** **Write path:** the client sends `put` to any node; ideally a smart client sends it straight to the first node in the preference list, which acts as coordinator. The coordinator increments its own entry in the vector clock, writes locally, and sends the write to the other two replicas. With N=3 and W=2, it acknowledges once two replicas, including itself, have written to their commit logs.

**You:** **Read path:** the coordinator asks all three replicas and waits for R=2 responses. If they agree, it returns the value. If one version's vector clock dominates another, it returns the newer one and asynchronously writes it back to the stale replica, which is read repair. If the clocks are concurrent, it returns both versions to the client.

**Interviewer:** R=2, W=2, N=3 means R + W > N, so reads always see the latest write. Correct?

**You:** Only in the happy path. The overlap guarantees that the read set and write set share at least one replica, but it isn't linearizability. Two concurrent writes can each land on different pairs. A write can fail after reaching one replica and still be visible later. And once I add sloppy quorums for availability, writes can go to nodes outside the preference list, so the overlap guarantee disappears during failures. I'd describe QUORUM as "usually read-your-writes, not guaranteed". Callers who need real linearizability need a consensus-based store, which is a different design.

> **Coach:** Correcting the "R + W > N means strong consistency" claim is the single most valuable thing you can say on this question. It's a common misconception, and interviewers at infrastructure-heavy companies listen for it.

## Deep dive: Conflict resolution

**Interviewer:** Why vector clocks? Why not just last-write-wins with timestamps?

**You:** Let me compare.

| Approach | How | Problem |
|----------|-----|---------|
| Last-write-wins | Keep the value with the highest timestamp | Clock skew silently drops writes; concurrent cart adds lose an item |
| Vector clocks | Per-node counters; compare to detect "happened before" vs "concurrent" | Clients must merge; clocks grow |
| CRDTs | Data types that merge automatically (sets, counters) | Only for specific types |

**You:** For a shopping cart, LWW is wrong: if two devices add different items during a partition, one add is lost with no trace. Vector clocks detect that the two writes are concurrent, so neither is dropped. I'd make the resolver configurable per table: LWW for data where losing a concurrent write is fine, like "last seen" timestamps, and vector clocks with siblings for data where it isn't.

**Interviewer:** Walk me through an example.

**You:** Sure.

1. Client writes cart `[book]` via node A. Clock: `{A:1}`.
2. Client reads it and adds a pen via A: `[book, pen]`, `{A:2}`. This dominates `{A:1}`.
3. A partition happens. Phone writes `[book, pen, mug]` via B with context `{A:2}`: `{A:2, B:1}`.
4. Laptop writes `[book, pen, lamp]` via C with context `{A:2}`: `{A:2, C:1}`.
5. A later read sees `{A:2, B:1}` and `{A:2, C:1}`. Neither dominates, so both come back.
6. The app merges to `[book, pen, mug, lamp]` and writes with context `{A:2, B:1, C:1}`, and the new write increments the coordinator's entry, so it dominates both.

**Interviewer:** Vector clocks grow with every node that coordinates a write. With 90 nodes?

**You:** Two things keep them small. Coordination stays within the three-node preference list in normal operation, so most clocks have at most three entries. And I'd store a timestamp per entry and truncate the oldest when a clock exceeds about ten entries. Truncation can, rarely, make two versions look concurrent when one actually descends from the other, which produces an unnecessary sibling, not lost data. That's the safe direction to be wrong in.

**Interviewer:** And deletes?

**You:** A delete is a write of a tombstone with a vector clock, so it participates in conflict resolution like any value. Tombstones are kept for a grace period, say 10 days, longer than any node can be down before being rebuilt. If we purged them earlier, a replica that missed the delete could resurrect the value during anti-entropy.

## Deep dive: Membership and failure handling

**Interviewer:** How do nodes know who's in the cluster and who's down?

**You:** By **gossip**. Every second, each node picks a random peer and exchanges its membership table: node ID, ring tokens, status and a heartbeat counter. Information spreads to all 90 nodes in O(log N) rounds, about 7, so within several seconds. There's no central coordinator to fail.

**You:** Failure detection is local and probabilistic, a phi-accrual detector: each node tracks the inter-arrival times of heartbeats from peers and computes a suspicion level instead of a fixed timeout, which adapts to GC pauses and network jitter. Importantly, "down" for request routing is separate from "removed from the ring". A node that's temporarily unreachable isn't removed; an operator or automation explicitly removes it after it's been gone long enough. Otherwise a 30-second network blip would trigger terabytes of rebalancing.

**Interviewer:** A replica is down and a write arrives. What happens?

**You:** **Sloppy quorum with hinted handoff.** The coordinator writes to the next healthy node past the preference list, tagged with a hint, "this belongs to node C". The write still gets W=2 acknowledgments, so we stay writable. When gossip shows C is back, the hint holder streams the hinted writes to C and deletes them.

**Interviewer:** What if the hint holder dies before handing off?

**You:** That's what **anti-entropy** is for. Each node keeps a Merkle tree per key range, a hash tree where leaves hash small buckets of keys. Two replicas of a range compare root hashes; if they differ, they walk down only the differing branches and sync only those keys. With a tree of depth about 15 per range, finding a few differing keys among hundreds of millions takes a handful of round trips instead of a full scan. I'd run it continuously in the background with a bandwidth cap.

**You:** So there are three layers of repair: read repair for keys that are read, hinted handoff for short outages, and Merkle anti-entropy for everything else.

## Deep dive: Storage engine and compaction

**Interviewer:** You chose LSM. What does compaction cost you?

**You:** Compaction merges SSTables, dropping overwritten versions and expired tombstones. Two strategies:

| Strategy | Write amplification | Read amplification | Space |
|----------|--------------------|--------------------|-------|
| Size-tiered | Low | Higher: a key may be in many files | Up to 2× during big merges |
| Leveled | Higher, ~10× per level | Low: about one file per level | ~1.1× |

**You:** With 50% reads and a 10 ms p99, I'd use leveled compaction, since bounding the files a read touches matters more than write amplification on NVMe. Each SSTable has a Bloom filter at about 10 bits per key, giving a 1% false-positive rate, so a read for a missing key almost never touches disk. To protect tail latency, compaction runs with an I/O throttle, and coordinators prefer replicas that aren't mid-compaction, using per-replica latency tracking.

## Bottlenecks and trade-offs

**You:** Where it strains:

- **Hot keys:** one viral key hits three replicas. Reads with consistency ONE spread across all three; beyond that, a client-side cache with a short TTL.
- **Node loss:** virtual nodes spread a dead node's load over many peers; hinted handoff keeps writes flowing; full rebuild streams ~3 TB from many peers in parallel.
- **Zone loss:** replicas span three zones, so W=2 still succeeds.
- **10× spike:** writes are commit-log appends, so they absorb spikes; compaction falls behind and is allowed to catch up later, with alerts on pending compaction bytes.
- **Monitoring:** p99 per operation and consistency level, hinted handoff queue size, sibling rate per table (high means clients aren't merging), Merkle repair volume, pending compactions and gossip convergence time.

**You:** Deliberate trade-offs: availability over consistency during partitions, client-visible siblings in exchange for never losing a concurrent write, and leveled compaction's write amplification in exchange for predictable reads.

## Wrap-up

**Interviewer:** And multi-region, or what would you add next?

**You:** To recap: a consistent-hash ring with virtual nodes and three zone-spread replicas; tunable N, R, W quorums with sloppy quorums and hinted handoff to stay writable; vector clocks to detect concurrent writes; gossip and phi-accrual for membership; Merkle trees for anti-entropy; and an LSM engine with leveled compaction and Bloom filters. For multi-region, I'd replicate asynchronously between regions and resolve with the same vector clocks, with `LOCAL_QUORUM` for latency. I'd add CRDT types like sets and counters so common merges happen server-side. And I'd add per-table TTLs to drop expiring data during compaction.

**Interviewer:** Good.

## Cheat sheet

- **Core idea:** Dynamo-style AP store: consistent hashing, N=3 replicas across zones, tunable R/W quorums.
- **Numbers:** 50B keys × ~1.1 KB ≈ 55 TB raw, ~165 TB replicated, ~90 nodes; ~17k replica ops/sec per node.
- **Quorums:** R + W > N gives overlap, not linearizability; sloppy quorums remove even that during failures.
- **Conflicts:** vector clocks detect concurrency; siblings go to the client to merge; LWW only where losing a write is fine.
- **Repair layers:** read repair, hinted handoff for short outages, Merkle-tree anti-entropy for everything else.
- **Membership:** gossip every second (O(log N) rounds), phi-accrual detection, explicit removal from the ring.
- **Storage:** LSM with leveled compaction, Bloom filters ~10 bits/key, tombstones kept past the longest outage.
- **Trap:** claiming quorum reads make it strongly consistent, or using LWW for data that can't lose writes.
