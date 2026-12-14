---
title: Design a Distributed Cache
summary: A shared in-memory cache tier holding 10 TB across hundreds of nodes at millions of reads a second, surviving node loss, stale data, stampedes and hot keys.
level: Medium
topics: [Caching, Consistent hashing, Replication, Cache invalidation, Hot keys]
---

## Clarify requirements

**Interviewer:** Design a distributed cache, something like Memcached or Redis as a shared service that many backend teams use.

**You:** OK. Is this a cache in front of databases, so the database stays the source of truth and losing cached data is only a performance problem? Or do teams want to store data only here?

**Interviewer:** A cache. The databases are the source of truth.

**You:** Good, that relaxes durability a lot. What's the interface? Plain get, set and delete on byte values with a TTL, or data structures too?

**Interviewer:** Get, set, delete, TTL, and a multi-get. Values are opaque bytes, mostly under 10 KB, max 1 MB.

**You:** Scale? How much data and how many requests?

**Interviewer:** About 10 TB of cached data, 5 million reads a second at peak, and writes around 5% of that.

**You:** Latency target, and how stale can a cached value be?

**Interviewer:** Sub-millisecond on the server, a millisecond or two from the client. Staleness: teams accept a few seconds, but they don't want a value stale forever because some invalidation got lost.

**You:** One more: when a node dies, is it OK if its keys are just misses for a while, or do teams need the hit rate to stay up?

**Interviewer:** Some services would get crushed if a big chunk of their cache disappeared at once. So hit rate matters.

**You:** Then here's the summary.

- **Functional:** `get`, `multiGet`, `set` with TTL, `delete`; byte values up to 1 MB; namespaces per team.
- **Non-functional:** 5M reads/sec and 250k writes/sec at peak; p99 under ~1 ms server-side; 10 TB of data; bounded staleness (TTL as a backstop to invalidation); node loss must not collapse the hit rate; no durability required.

**Interviewer:** Yes.

> **Coach:** The node-loss question matters more than it looks. "A cache can lose data" is true, but if a 10% hit-rate drop sends 500k extra reads a second to a database, losing cache data is an outage. Asking it is how you earn the right to add replication.

## Estimate scale

**You:** Memory first, then throughput.

| Quantity | Working | Result |
|----------|---------|--------|
| Data | given | 10 TB |
| Per-item overhead | key ~50 B + metadata ~50 B, values avg ~1 KB | ~10% overhead |
| Items | 10 TB ÷ ~1.1 KB | ~9 billion |
| Usable RAM per node | 128 GB box, ~100 GB for data | 100 GB |
| Primary nodes | 11 TB ÷ 100 GB | ~110 |
| With one replica each | × 2 | ~220 nodes |
| Reads per primary | 5M ÷ 110 | ~45k / sec |

**You:** A single well-written cache server handles hundreds of thousands of small ops a second, so 45k is comfortable. That tells me this tier is **memory-bound, not CPU-bound**. Node count comes from RAM. Throughput only becomes a problem when traffic isn't spread evenly, which means hot keys. Bandwidth per node is 45k × 1 KB, about 45 MB/s, which is fine on a 10–25 Gbps NIC.

## API design

**You:** A binary protocol over TCP, wrapped by a client library. The shape:

```text
get(ns, key)                      -> value | MISS
multiGet(ns, [keys])              -> { key: value }        // batched per node
set(ns, key, value, ttlSec)       -> OK
delete(ns, key)                   -> OK
leaseGet(ns, key)                 -> value | MISS + leaseToken | MISS + WAIT
leaseSet(ns, key, value, ttlSec, leaseToken) -> OK | STALE_LEASE
```

**You:** The lease calls exist to fix stale sets and thundering herds, which I'll explain in a deep dive. `multiGet` matters because a web request often needs 50–100 keys, and the client groups them by node and sends them in parallel.

## Data model

**You:** On each node:

```text
hash table:  key -> item*            (open addressing, resized incrementally)
item:        key, value bytes, expires_at, flags, cas_version,
             LRU links or frequency counter
memory:      slab allocator, size classes 64 B, 128 B, ... 1 MB
```

**You:** A hash table gives O(1) lookup. Memory goes through a slab allocator, with fixed size classes growing by about 1.25×, because with billions of small allocations and frees, a general-purpose `malloc` fragments badly and you lose 20–30% of RAM. The `cas_version` supports compare-and-set.

**You:** Partitioning is by hash of `namespace + key` on a consistent-hash ring. Cluster membership, meaning which nodes exist and where they sit on the ring, lives in a small strongly consistent store like etcd or ZooKeeper, and clients cache it.

## High-level design

**You:** Here's the overall shape.

```text
   app servers
 +--------------------------------+
 | app code                       |
 | cache client library           |      watch membership
 |  - L1 hot-key cache (~100 MB)  |<-----------------------+
 |  - consistent-hash ring        |                        |
 |  - multiGet batching           |              +---------+--------+
 +-------+----------+-------------+              | Cluster manager  |
         |          |                            | (etcd: ring,     |
         |          |                            |  health, drains) |
         v          v                            +------------------+
 +-----------+  +-----------+       +-----------+
 | Node 1    |  | Node 2    |  ...  | Node 110  |
 | primary   |  | primary   |       | primary   |
 +-----+-----+  +-----+-----+       +-----+-----+
       | async        | async             | async
       v              v                   v
   replica 1      replica 2           replica 110
```

**You:** **Read path:** the app calls `get`. The client checks its small local L1 for known hot keys, then hashes the key onto the ring, finds the primary, and sends the request. On a hit, done. On a miss, the app reads the database and populates the cache, which is the cache-aside pattern.

**You:** **Write path:** when the app updates the database, it then **deletes** the cache key rather than setting it. Deleting is idempotent and avoids races where two writers set values in the wrong order. The next reader repopulates it.

**You:** **Membership:** health checks run from the cluster manager, which updates the ring in etcd when a node is confirmed dead or a new node is added. Clients watch etcd and swap their ring atomically.

**Interviewer:** Why a client library rather than a proxy tier in front of the nodes?

**You:** A proxy adds a network hop, roughly doubling latency, and becomes another fleet to scale to 5M requests a second. A smart client goes straight to the right node. The downside is that ring logic lives in every service, in every language, so upgrades are slow. A middle ground is a local sidecar proxy on each app host: no extra network hop, and one implementation. I'd start with a client library for the main languages and offer the sidecar for the rest.

## Deep dive: Partitioning and replication

**Interviewer:** Why consistent hashing, and how do replicas work?

**You:** With plain `hash(key) mod N`, adding one node to 110 remaps about 99% of keys, which is a full cache flush. With consistent hashing, adding a node moves only about 1/111 of the keys. I'd give each node around 200 virtual nodes on the ring so load evens out; with one point per node, the biggest node could own two or three times the average.

**You:** For replication, each key has a primary and one replica, the next distinct physical node on the ring, preferably in another zone. Writes and deletes go to the primary, which forwards to the replica asynchronously. Reads go to the primary.

**Interviewer:** Async means the replica can be stale. If the primary dies, you promote a replica holding stale values?

**You:** Yes, and I'd accept it with a guard. The window is milliseconds, so the risk is a delete that reached the primary but not the replica, leaving a stale value. Two things bound that. First, every item has a TTL, so the worst case is TTL-bounded. Second, on promotion, the new primary reduces TTLs of all its keys to a short value like 30 seconds, so anything stale ages out quickly while the hit rate stays high. That's much better than an empty node.

**Interviewer:** Why not synchronous replication?

**You:** It doubles write latency and makes every write depend on two nodes being up, which hurts availability, to protect data that the database already has. For a cache, the right trade is async replication plus a TTL backstop.

**Interviewer:** And when you add capacity?

**You:** A new node joins the ring in a "warming" state: for its key ranges, clients read the new node first and, on a miss, fall back to the old owner and copy the value over. After about one TTL period, the new node is warm and the fallback is turned off. That avoids a hit-rate dip on scale-out.

> **Coach:** Every replication choice in a cache should be justified by "what does the database feel when this fails?" That framing keeps you from over-engineering consistency the system doesn't need.

## Deep dive: Invalidation and thundering herd

**Interviewer:** You said delete-on-write. Is that actually correct?

**You:** Not entirely. There's a classic race:

1. Reader A misses, reads the database and gets value v1.
2. Writer B updates the database to v2 and deletes the cache key.
3. Reader A, delayed, sets the cache to v1.

**You:** Now the cache holds v1 until the TTL expires. The fix is **leases**, the technique Facebook described in its public memcache paper. On a miss, the node hands out a lease token. A `delete` invalidates any outstanding lease for that key. When reader A finally calls `leaseSet` with its now-invalid token, the node rejects it. So a set that started before a delete can't win.

**Interviewer:** And the thundering herd? A hot key expires and 10,000 requests miss at once.

**You:** Leases fix that too. The node gives a lease to only one client per key every, say, 2 seconds. Everyone else who misses gets "WAIT", sleeps 10–50 ms and retries, by which point the lease holder has filled the value. So 10,000 misses turn into one database read. I'd combine it with three more measures:

- **Jittered TTLs:** a ±10% random spread, so keys written together don't expire together.
- **Stale-while-revalidate:** for keys that allow it, a node can return the expired value along with the lease to one client, so readers get slightly stale data instead of waiting.
- **Cold-start protection:** when a whole node restarts empty, its key ranges can read through to the replica first, so the database never sees that node's entire miss rate.

**Interviewer:** What if invalidations are lost entirely, say the app crashes between the database write and the delete?

**You:** Then the TTL is the backstop. For teams that need tighter guarantees, I'd offer invalidation from the database's change stream: a consumer tails the binlog or change feed and issues deletes, retrying until they succeed. That's at-least-once and doesn't depend on the app remembering.

## Deep dive: Hot keys and eviction

**Interviewer:** One key gets 500k reads a second. Your nodes do 45k on average. What happens?

**You:** That node melts, so I'd handle it at two levels. First, the client library's **L1 cache**: a small in-process cache with a 1–5 second TTL for keys the client sees as hot, using a count-min sketch to spot them. With 2,000 app servers, a 500k/s key becomes one fetch per server every few seconds. Second, for keys that must stay fresher, **replicate the key**: the client reads `key#r` with a random `r` in 1..8, spreading the load over 8 nodes, and writes or deletes all 8 copies.

**Interviewer:** And eviction when memory's full: LRU or LFU?

**You:** Neither in its textbook form.

| Policy | Strength | Weakness |
|--------|----------|----------|
| Exact LRU (doubly linked list) | Simple, good for recency | List lock on every hit; one big scan evicts everything useful |
| LFU with counters | Keeps long-term popular items | Old popular items never leave without decay |
| Segmented LRU / W-TinyLFU | Scan resistant, adapts | More complex |

**You:** I'd use segmented LRU per slab class: new items enter a probation segment and only move to the protected segment on a second hit, so a one-off batch scan doesn't flush the hot set. To avoid list contention on every read, an item is only bumped if it hasn't been bumped in the last 60 seconds. Teams with frequency-heavy patterns could opt into an approximate LFU with decaying counters, like Redis's 8-bit logarithmic counter. TTL-expired items are reclaimed lazily on access plus by a background crawler.

## Bottlenecks and trade-offs

**You:** Summary of what can hurt us:

- **Hot keys:** L1 client caching and key replication, with automatic detection.
- **Node loss:** replica promotion, TTL shortening after promotion, and read-through to replicas for cold nodes.
- **Correlated loss:** replicas are placed in a different zone; losing a zone loses no data, only capacity.
- **Noisy neighbors:** per-namespace memory quotas and per-namespace request rate limits, because a shared tier means one team's bug evicts another team's data.
- **10× spike:** throughput per node has headroom (45k vs several hundred thousand), so a spike mostly risks hot keys, which L1 handles.
- **Monitoring:** hit rate per namespace, eviction rate, p99 latency per node, lease WAIT rate (spikes mean stampedes), and replication lag. Alert when a namespace's hit rate drops more than 10 points.

**You:** The trade-offs I made deliberately: async replication and short-term staleness over write latency; a smart client over a proxy; delete-on-write plus leases instead of trying to keep the cache transactionally consistent with the database.

## Wrap-up

**Interviewer:** What would you do with more time?

**You:** To recap: a smart client hashes keys onto a consistent-hash ring with virtual nodes, reaching about 110 primaries with async replicas in other zones. Cache-aside with delete-on-write, leases to stop stale sets and stampedes, and TTLs as a backstop keep data fresh enough. Hot keys are handled by client-side L1 and key replication, and eviction is scan-resistant segmented LRU. With more time I'd add a flash tier for large, colder values, which could cut RAM cost for big namespaces. I'd add cross-region invalidation from the database change stream. And I'd build tooling that shows each team which keys are hot and which keys never hit.

**Interviewer:** Good.

> **Coach:** The stale-set race is the detail that sets strong answers apart on this question. Most candidates say "delete on write" and stop; walking through the three-step interleaving and fixing it with leases shows you've reasoned about concurrency, not just components.

## Cheat sheet

- **Core idea:** consistent-hash sharded in-memory nodes, a smart client, cache-aside with delete-on-write.
- **Numbers:** 10 TB ÷ ~100 GB usable per node ≈ 110 primaries, ×2 with replicas; 5M reads/sec ≈ 45k per node, so memory-bound, not CPU-bound.
- **Consistent hashing:** ~200 virtual nodes per server; adding one node moves ~1/N of keys, versus ~all with `mod N`.
- **Replication:** async primary to replica in another zone; on promotion, shorten TTLs so stale entries age out.
- **Invalidation:** leases reject a `set` that started before a `delete`; TTL with jitter is the backstop; change-stream deletes for stricter teams.
- **Thundering herd:** one lease holder per key refills; others wait or get stale-while-revalidate.
- **Hot keys:** client-side L1 with a few seconds of TTL, plus replicating the key across N nodes.
- **Trap:** synchronous replication or strong consistency in a cache; the database already holds the truth.
