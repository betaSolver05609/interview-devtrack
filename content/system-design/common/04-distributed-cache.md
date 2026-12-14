---
title: Design a Distributed Cache
summary: Serve a million reads a second from memory spread across dozens of nodes, keeping cached data fresh enough and the database safe when nodes or hot keys fail.
level: Easy
topics: [Caching, Consistent hashing, Eviction policies, Cache invalidation, Hot keys]
---

## Clarify requirements

**Interviewer:** Design a distributed in-memory cache, something like Memcached or Redis Cluster, that our services put in front of their databases.

**You:** OK. First, how do services use it? Cache-aside, where the app reads the cache, falls back to the database and fills the cache itself, or do they expect the cache to load from the database on its own?

**Interviewer:** Cache-aside. The cache is a generic get/set/delete store with TTLs; it doesn't know about databases.

**You:** What's the scale: requests per second, total data, and value sizes?

**Interviewer:** About 1 million operations a second at peak, mostly reads. Roughly 5 TB of hot data. Keys up to 250 bytes, values typically 1–10 KB, capped at 1 MB.

**You:** If a cache node dies, is losing its contents acceptable, as long as the data is still in the database?

**Interviewer:** Losing data is acceptable. Hammering the database isn't; it can take maybe 5% of the read load.

**You:** That's the key constraint, then. The database can only survive the cache being mostly available and mostly warm. How stale can cached data be after the database changes?

**Interviewer:** A few seconds is fine for most data. Unbounded staleness isn't.

**You:** And latency?

**Interviewer:** p99 under 2 ms from inside the same datacenter.

**You:** Here's what I have.

- **Functional:** `get`, `set` with optional TTL, `delete`, multi-get; eviction when memory is full; a way for writers to invalidate keys when the source of truth changes.
- **Non-functional:** 1M ops/sec, 5 TB of data, p99 under 2 ms; losing cached data is fine, but the database must never see more than ~5% of reads, even when a node dies or a key gets hot; staleness bounded to seconds; nodes can be added without a cold restart.

**Interviewer:** Right.

> **Coach:** "The database can take 5% of reads" turns a vague cache question into an engineering one. It tells you that hit ratio, node failure and stampedes are the real design problems, not storage.

## Estimate scale

**You:** Let me size it.

| Quantity | Working | Result |
|----------|---------|--------|
| Memory | 5 TB + ~25% overhead (pointers, fragmentation) | ~6.5 TB |
| Nodes | 64 GB usable RAM each | ~100 nodes |
| Ops per node | 1M ÷ 100 | ~10k / sec |
| Bandwidth per node | 10k × ~5 KB | ~50 MB/s, ~400 Mbps |
| DB budget | 5% of 1M reads | ≤ 50k reads / sec |

**You:** A single Memcached or Redis node can do well over 100k ops a second, so at 10k per node we're **memory-bound, not CPU-bound**. That has a sharp consequence for failure: one node is 1% of keys, so losing it sends about 10k reads a second to the database, which is within budget. But a hot key could put far more than 10k a second on one node. So the design work is in hot keys and stampedes, not throughput.

## API design

**You:** A simple binary protocol, shown as calls:

```text
get(key)                        -> value | miss
mget([k1, k2, ...])             -> { k1: v1, k2: miss, ... }
set(key, value, ttlSec)         -> ok
delete(key)                     -> ok
lease_get(key)                  -> value | { miss, leaseToken }
set_with_lease(key, value, ttlSec, leaseToken) -> ok | rejected
```

**You:** The lease calls exist to fix two specific race conditions in cache-aside, which I'll explain in the invalidation deep dive. `mget` matters because a page render often needs 100 keys, and the client library splits it by node and fetches in parallel.

## Data model

**You:** Each node holds a hash table plus eviction metadata:

```text
entry: key (≤250 B), value (≤1 MB), expires_at, flags,
       cas_version (64-bit), eviction metadata (LRU links or frequency)
```

**You:** Memory is allocated in slab classes by size (64 B, 128 B, 256 B and so on) to avoid fragmentation, which is how Memcached does it. Cluster membership, meaning which nodes exist and their ring tokens, lives in a small strongly consistent store like etcd or ZooKeeper. That's only kilobytes, but every client needs to agree on it.

**You:** The partition key is the hash of the cache key. Callers namespace keys like `user:123:profile` so different services don't collide.

## High-level design

**You:** Here's the overall shape.

```text
 app servers
 +--------------------------------------+
 | app code -> cache client library     |
 |   - hash ring (vnodes), local copy   |
 |   - near cache for hot keys (L1)     |
 |   - request coalescing               |
 +-------+-----------+-----------+------+
         | TCP       | TCP       | TCP
         v           v           v
    +---------+ +---------+ +---------+
    | cache   | | cache   | | cache   |  ... ~100 nodes, in-memory
    | node 1  | | node 2  | | node N  |
    +---------+ +---------+ +---------+
         ^ ring membership, health
    +------------+         +-------------------------------+
    | etcd       |         | DB --> CDC (binlog) --> Kafka |
    | (members)  |         |    --> invalidator --> delete |
    +------------+         +-------------------------------+
```

**You:** **Read path:** the app calls `get`. The client library hashes the key, finds the owning node on its local copy of the ring, and sends the request directly. On a hit, done. On a miss, the app reads the database and calls `set` with a TTL.

**You:** **Write path:** the app writes the database first, then **deletes** the cache key rather than setting the new value. Separately, a change-data-capture pipeline tails the database's log and deletes affected keys again, which catches writers that forgot to invalidate.

**Interviewer:** Why route in the client rather than through a proxy?

**You:** One fewer network hop, which matters for a 2 ms p99, and no proxy tier to scale. The cost is that every client must have the same ring, so membership comes from etcd and clients watch it. A proxy like Twemproxy or mcrouter is better when clients are written in many languages and you want routing logic in one place. I'd start with a client library and add a proxy only if language sprawl makes that painful.

## Deep dive: Sharding and node failure

**Interviewer:** How are keys spread over nodes, and what happens when one dies?

**You:** Plain `hash(key) mod 100` would remap about 99% of keys when we go to 101 nodes, which would be a cache-wide cold start and would flatten the database. So I'd use **consistent hashing with virtual nodes**: each node owns about 200 tokens on a hash ring, and a key goes to the first token clockwise. Adding a node moves about 1% of keys, taken evenly from every node. Removing one spreads its keys over all the others instead of doubling one neighbor's load.

**You:** When a node dies, health checks in etcd mark it down after a couple of seconds and clients drop it from their rings. Its 1% of keys become misses that refill from the database: about 10k extra reads a second, within budget.

**Interviewer:** What if three nodes die at once, say a rack?

**You:** That's 30k extra reads a second, which is near our 50k limit. Two choices:

| Option | Cost | Benefit |
|--------|------|---------|
| No replication | none | a rack loss costs 3% of hits for a few minutes |
| Replicate every key to a 2nd node | 2× memory, ~100 more nodes | failover with no misses |
| Replicate only a "hot" tier | small | protects the keys that matter most |

**You:** I'd place nodes across racks and availability zones, rely on the fact that a few percent of misses refill within minutes, and replicate only for specific keyspaces where a miss is very expensive, such as a result that takes 500 ms to compute. Doubling memory to protect cheap-to-rebuild data is poor value. That's a deliberate trade.

**Interviewer:** What about a node that's flapping, up and down every few seconds?

**You:** Then keys keep moving back and forth, and each move is a miss and a stale-data risk. I'd require a node to be healthy for, say, 30 seconds before it rejoins the ring, and when it rejoins I'd flush it, so it can't serve values that went stale while it was away.

## Deep dive: Eviction

**Interviewer:** Memory is full. What gets evicted?

**You:** The options are:

| Policy | Good at | Weakness |
|--------|---------|----------|
| LRU | recency-heavy workloads | one big scan evicts the whole hot set |
| LFU | stable popularity | old favorites never leave; needs decay |
| Sampled LRU (Redis) | cheap approximation, no list per key | slightly less precise |
| Segmented LRU / W-TinyLFU | resists scans, adapts | more complex |

**You:** I'd use **segmented LRU**: a "probation" segment for new keys and a "protected" segment for keys hit at least twice. A key only gets promoted on a second hit, so a batch job that touches millions of keys once churns probation and leaves the real hot set alone. That's the main failure of plain LRU in shared caches. Within each slab class we evict from the tail of probation first.

**You:** TTL expiry is separate from eviction. Expired keys are removed lazily when read, and a background sweeper samples random keys each second and removes expired ones, so memory isn't wasted on dead entries that nobody reads.

> **Coach:** Naming the scan problem with LRU is the sign you've run a shared cache. The interviewer wants to hear why the choice matters for this workload, not a definition of each policy.

## Deep dive: Invalidation, stampedes and hot keys

**Interviewer:** Why delete on write instead of updating the cache with the new value?

**You:** Because two concurrent writers can race. Writer 1 sets the DB to A, writer 2 sets it to B, but their cache sets arrive as B then A, and the cache holds A forever. A delete is idempotent, so the order doesn't matter: the next read refills from the database.

**Interviewer:** Is delete-on-write enough?

**You:** No, there's still a classic race. Reader R misses and reads the old value V1 from the DB. Writer W updates the DB to V2 and deletes the key. Then R's delayed `set(V1)` arrives and the stale value sits there until TTL. The fix is **leases**, as described in Facebook's published Memcache paper. On a miss, the node hands R a lease token. A delete invalidates outstanding leases for that key. When R calls `set_with_lease`, the node rejects it because its lease is stale. Plus every key has a TTL, say 5 minutes, as a backstop.

**You:** Leases also fix the **stampede**. If a popular key expires and 5,000 requests miss at once, only the first gets a lease; the others get "lease pending, retry in 50 ms" and then hit the freshly filled value. The database sees one query instead of 5,000. The client library also coalesces identical in-flight misses within one app process.

**Interviewer:** What about one key so hot it melts its node? Say, 200k reads a second for a homepage config.

**You:** That's 20 times a node's normal load. Three defenses, in order:

1. **Near cache:** the client library keeps the top few thousand hottest keys in process memory with a 1–5 second TTL. The node then sees one request per app server per few seconds. The cost is that this data can be up to 5 seconds stale, which is within our requirement.
2. **Key splitting:** for keys flagged as hot, write copies as `key#0` to `key#9` on different nodes and read a random one; invalidation deletes all ten.
3. **Detection:** nodes report their top keys by request rate every few seconds, so the library can turn on the near cache automatically.

**You:** And for invalidation coverage, the CDC pipeline reads the database's binlog into Kafka, and an invalidator maps row changes to cache keys and deletes them. That catches writes from batch jobs or other services that never call the cache, typically within a second or two.

## Bottlenecks and trade-offs

**You:** Here's the rest of the risk list.

- **10× spike:** 10M ops/sec. Nodes are memory-bound at about 10% CPU, so throughput headroom is large; the risk is new hot keys, which the near cache handles.
- **Cold start:** a fresh cluster at 0% hit rate would send 1M reads a second to the database. Warm a new cluster by mirroring reads from the old one, or add nodes a few at a time.
- **Network:** multi-get fan-out to 100 nodes per page creates tail latency. Group related keys with a shared hash tag so they live on one node.
- **etcd outage:** clients keep their last ring; nothing breaks except membership changes.
- **Monitoring:** hit ratio per keyspace, evictions per second, p99 per node, top keys, lease rejections and database read rate. Alert when the database read rate passes 70% of its budget.

**You:** Trade-offs I chose: no replication by default, accepting brief miss spikes after failures; delete-on-write plus leases instead of strong consistency, with seconds of staleness; a near cache that trades freshness for hot-key protection.

## Wrap-up

**Interviewer:** Where would you take this next?

**You:** To recap: a client library routes keys over about 100 memory-bound nodes with consistent hashing and virtual nodes, nodes evict with segmented LRU, and freshness comes from delete-on-write, leases, CDC-driven invalidation and TTL backstops. Hot keys are absorbed by a near cache and key splitting, and node loss costs about 1% of hits. Next, I'd add cross-region invalidation, so a write in one region deletes keys in all regions' caches. I'd add tiered storage, putting cold values on local NVMe to cut RAM cost. And I'd offer per-tenant memory quotas so one service can't evict another's hot set.

**Interviewer:** Good, let's stop there.

## Cheat sheet

- **Core idea:** cache-aside over ~100 memory-bound nodes, routed by a client library with consistent hashing and virtual nodes.
- **Numbers:** 1M ops/sec, 5 TB data ≈ 100 nodes × 64 GB; ~10k ops/sec per node; one node lost ≈ 1% of keys ≈ 10k DB reads/sec.
- **Writes:** update the DB, then delete the key; never set the new value, because concurrent sets can race.
- **Leases:** stop stale sets after a delete and collapse stampedes to one DB query per key.
- **Eviction:** segmented LRU so one-off scans can't flush the hot set; lazy plus sampled TTL expiry.
- **Hot keys:** near cache in the client (1–5 s TTL), split keys across nodes, detect top keys automatically.
- **Invalidation safety net:** CDC from the DB log, plus a TTL on everything.
- **Trap:** `hash mod N` sharding, which remaps nearly every key whenever the cluster size changes.
