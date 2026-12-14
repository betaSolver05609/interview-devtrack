# System Design Refresher (Interview-Focused, 3–8 YOE)

> Goal: revise the core ideas quickly, learn the trade-offs interviewers look for, and have a step-by-step approach for any "Design X" question.
> At mid level, interviewers want **sound fundamentals, clear trade-offs, and a working design you can defend**. They don't expect deep research-level detail.

---

## Table of Contents
1. [Interview Framework](#1-interview-framework)
2. [Back-of-the-Envelope Estimation](#2-back-of-the-envelope-estimation)
3. [Core Fundamentals](#3-core-fundamentals)
4. [Networking & Communication](#4-networking--communication)
5. [Load Balancing, Proxies & API Gateway](#5-load-balancing-proxies--api-gateway)
6. [Caching](#6-caching)
7. [Databases](#7-databases)
8. [Replication, Partitioning & Consistent Hashing](#8-replication-partitioning--consistent-hashing)
9. [Messaging & Async Processing](#9-messaging--async-processing)
10. [Distributed Systems Concepts](#10-distributed-systems-concepts)
11. [Microservices & Resilience Patterns](#11-microservices--resilience-patterns)
12. [Storage, Search & CDN](#12-storage-search--cdn)
13. [Reliability, Availability & Disaster Recovery](#13-reliability-availability--disaster-recovery)
14. [Observability](#14-observability)
15. [Security](#15-security)
16. [Probabilistic & Special Data Structures](#16-probabilistic--special-data-structures)
17. [Classic Design Problems – Cheat Sheet](#17-classic-design-problems--cheat-sheet)
18. [Trade-off Phrases, Red Flags & Final Checklist](#18-trade-off-phrases-red-flags--final-checklist)

---

## 1. Interview Framework

A typical 45–60 min round. Talk through each step out loud.

| Step | Time | What to do |
|---|---|---|
| 1. Requirements | 5–8 min | **Functional** (what the system does) + **Non-functional** (scale, latency, availability, consistency, durability). Ask questions and agree on scope. |
| 2. Estimation | 3–5 min | DAU, QPS (avg/peak), read:write ratio, storage per year, bandwidth. Use only what affects the design. |
| 3. API design | 3–5 min | Main endpoints, request/response, pagination, idempotency. |
| 4. Data model | 5 min | Entities, relationships, access patterns → SQL or NoSQL choice, keys, indexes. |
| 5. High-level design | 10 min | Boxes and arrows: client → LB → services → cache → DB → queue → workers. |
| 6. Deep dives | 10–15 min | 1–2 hard parts: scaling the hot path, consistency, fan-out, failure handling. |
| 7. Wrap-up | 3–5 min | Bottlenecks, single points of failure, monitoring, future improvements. |

**Questions to ask during requirements:**
- Who are the users? How many (DAU/MAU)?
- Read-heavy or write-heavy?
- Latency target (e.g., p99 < 200 ms)?
- Strong or eventual consistency acceptable?
- Global or single region?
- Data retention? Media/large files?
- What's explicitly **out of scope**?

---

## 2. Back-of-the-Envelope Estimation

### Handy numbers
| Quantity | Value |
|---|---|
| Seconds/day | 86,400 ≈ **10⁵** |
| 1M requests/day | ≈ **12 QPS** |
| 100M requests/day | ≈ **1,200 QPS** |
| Peak traffic | ≈ **2–3× average** (sometimes 10× for spiky events) |
| 2¹⁰ / 2²⁰ / 2³⁰ / 2⁴⁰ | KB / MB / GB / TB (≈10³ / 10⁶ / 10⁹ / 10¹²) |

### Latency numbers (orders of magnitude)
| Operation | Approx. |
|---|---|
| L1 cache reference | ~1 ns |
| Main memory reference | ~100 ns |
| Compress 1 KB | ~2–3 µs |
| SSD random read | ~100 µs |
| Round trip within same datacenter | ~0.5 ms |
| Read 1 MB sequentially from SSD | ~1 ms |
| HDD disk seek | ~10 ms |
| Round trip cross-continent | ~100–150 ms |

**Takeaways:** memory is far faster than disk, disk is faster than the network across regions, and sequential I/O beats random I/O. Avoid cross-region calls on the hot path.

### Typical single-node capacity (rough)
- Web/app server: ~1K–10K+ RPS (depends heavily on the work done)
- Relational DB (well-indexed): ~5K–20K simple QPS reads per node; writes are lower
- Redis: ~100K+ ops/sec per node
- Kafka: very high throughput (hundreds of MB/s per broker)

### Example: Twitter-like
- 200M DAU, each views 100 tweets/day → 20B reads/day → ~230K read QPS
- 200M × 2 tweets/day = 400M writes/day → ~4.6K write QPS
- Tweet ≈ 300 bytes → 400M × 300B ≈ 120 GB/day → ~44 TB/year (text only)
- **Conclusion:** read-heavy (~50:1), so cache heavily and precompute feeds.

---

## 3. Core Fundamentals

### Scalability
- **Vertical scaling (scale up):** bigger machine. Simple, but has a hardware limit and is a single point of failure (SPOF).
- **Horizontal scaling (scale out):** more machines. Needs **stateless** services, load balancing, and data partitioning.
- **Stateless services:** keep session/state in Redis or the DB, or in a token (JWT), so any instance can handle any request.

### Latency vs Throughput
- **Latency:** time for one request. Talk in percentiles: **p50, p95, p99**. Tail latency matters.
- **Throughput:** requests per unit time.
- Batching improves throughput but can add latency.

### Availability
| Availability | Downtime/year | Downtime/month |
|---|---|---|
| 99% | 3.65 days | 7.3 h |
| 99.9% | 8.76 h | 43.8 min |
| 99.99% | 52.6 min | 4.38 min |
| 99.999% | 5.26 min | 26 s |

- Components **in series**: A = A1 × A2 (availability goes down)
- Components **in parallel**: A = 1 − (1−A1)(1−A2) (availability goes up)

### CAP Theorem
When a **network Partition** happens, a distributed system has to choose:
- **CP:** stay consistent and reject some requests (e.g., HBase, ZooKeeper, etcd, MongoDB with majority writes)
- **AP:** stay available and return possibly stale data (e.g., Cassandra, DynamoDB default, DNS)
- "CA" isn't realistic in distributed systems because partitions will happen.

### PACELC (the more practical version)
- If **P**artition → choose **A** or **C**; **E**lse (normal operation) → choose **L**atency or **C**onsistency.
- E.g., DynamoDB/Cassandra = PA/EL; traditional RDBMS cluster = PC/EC.

### Consistency Models (strongest → weakest)
- **Linearizable / strong:** every read sees the latest write.
- **Sequential:** all nodes see operations in the same order.
- **Causal:** cause-and-effect order is preserved (a reply comes after its comment).
- **Read-your-writes:** a user always sees their own updates.
- **Monotonic reads:** a user never sees data go backwards in time.
- **Eventual:** replicas converge over time.

> Interview tip: Use **strong** consistency for money, inventory, and bookings. Use **eventual** for likes, feeds, view counts, and recommendations.

---

## 4. Networking & Communication

### Request flow
Browser → **DNS** lookup → **CDN** (static content) → **Load Balancer** → **API Gateway** → Service → Cache/DB

### TCP vs UDP
| TCP | UDP |
|---|---|
| Connection-oriented, reliable, ordered | Connectionless, no guarantees |
| Congestion control | Lower overhead and latency |
| HTTP/1.1, HTTP/2, DBs | Video calls, gaming, DNS, QUIC (HTTP/3) |

### HTTP versions
- **HTTP/1.1:** keep-alive; head-of-line blocking per connection.
- **HTTP/2:** multiplexing over one TCP connection, header compression (HPACK), binary framing.
- **HTTP/3:** runs on QUIC (UDP). No TCP head-of-line blocking, faster handshakes, handles network changes better.

### API styles
| Style | Use when | Notes |
|---|---|---|
| **REST** | Public CRUD APIs | Resource-based, HTTP verbs, cacheable |
| **gRPC** | Internal service-to-service | Protobuf, HTTP/2, streaming, strongly typed, fast |
| **GraphQL** | Many clients needing different data shapes | Avoids over/under-fetching; harder to cache; watch for N+1 queries |

**REST good practices:** proper verbs and status codes, versioning (`/v1/`), pagination (**cursor-based** is better than offset at scale), **idempotency keys** for POSTs like payments.

**Idempotent methods:** GET, PUT, DELETE (HEAD, OPTIONS). **POST is not**, so add an `Idempotency-Key` header.

### Real-time communication
| Technique | How it works | Use case |
|---|---|---|
| Short polling | Client asks every N seconds | Simple, wasteful |
| Long polling | Server holds the request until data arrives or a timeout | Fallback option |
| **SSE** (Server-Sent Events) | One-way server → client over HTTP | Live feeds, notifications, LLM streaming |
| **WebSockets** | Full-duplex persistent connection | Chat, multiplayer, collaborative editing |
| Webhooks | Server → server HTTP callback | Payment status, integrations |

> WebSocket scaling: connections are stateful. You need a **connection registry** (userId → gateway server, stored in Redis) and **pub/sub** between gateway servers.

### DNS
- Resolves domain → IP. Results are cached at the browser, OS, resolver, and TTL levels.
- Can be used for **GeoDNS** routing and simple load distribution. Failover is slow because of TTLs.

---

## 5. Load Balancing, Proxies & API Gateway

### Load Balancer
- **L4 (transport):** routes by IP/port. Fast, doesn't look at content.
- **L7 (application):** routes by URL, headers, cookies. Can do TLS termination and path-based routing.

**Algorithms:**
- Round robin / weighted round robin
- Least connections / least response time
- IP hash / consistent hashing (stickiness)
- Random with two choices ("power of two choices")

**Other concepts:** health checks, **sticky sessions** (avoid them; prefer stateless), active-passive or active-active LBs so the LB itself isn't a SPOF.

### Forward vs Reverse Proxy
- **Forward proxy:** acts on behalf of clients (corporate proxy, anonymity).
- **Reverse proxy:** acts on behalf of servers (Nginx, Envoy). Handles TLS termination, compression, caching, routing.

### API Gateway
Single entry point that handles **authentication, rate limiting, routing, request aggregation, logging, protocol translation, and canary/AB routing**.
- Watch out: it can become a bottleneck or SPOF, so scale it horizontally.
- **BFF (Backend for Frontend):** a separate gateway per client type (web or mobile).

### Rate Limiting
| Algorithm | How it works | Pros / Cons |
|---|---|---|
| **Token bucket** | Tokens refill at rate r; each request uses one; bucket capacity b | Allows bursts. Most common (AWS, Stripe). |
| Leaky bucket | Queue drained at a fixed rate | Smooth output; bursts get dropped |
| Fixed window counter | Count per time window | Simple; allows bursts at window edges (up to 2×) |
| Sliding window log | Stores every request timestamp | Accurate; memory-heavy |
| **Sliding window counter** | Weighted mix of current and previous window | Good balance |

- **Distributed rate limiting:** Redis + Lua script or `INCR` + `EXPIRE` (atomic).
- Respond with **HTTP 429** and `Retry-After` / `X-RateLimit-*` headers.
- Limit per user, API key, IP, or endpoint.

---

## 6. Caching

### Where caching happens
Client/browser → CDN → API gateway/reverse proxy → application (in-memory) → distributed cache (Redis/Memcached) → DB buffer pool

### Caching strategies
| Strategy | Read/Write flow | Good for | Risk |
|---|---|---|---|
| **Cache-aside (lazy loading)** | App checks cache → on a miss, reads DB → writes to cache | Most common; read-heavy | Stale data; first request is a miss |
| **Read-through** | Cache loads from the DB itself | Simpler app code | Cache must know about the DB |
| **Write-through** | Write to cache and DB synchronously | Consistency | Higher write latency |
| **Write-back (write-behind)** | Write to cache, flush to DB asynchronously | Write-heavy, low latency | **Data loss** if the cache crashes |
| **Write-around** | Write to DB only; cache fills on read | Data written but rarely read | Recent data misses the cache |

### Eviction policies
**LRU** (most common), LFU, FIFO, TTL-based, random.

### Cache invalidation (the hard part)
- TTL expiry
- Delete the cache entry **after** the DB write (common with cache-aside: "update DB, then delete cache")
- Event-driven invalidation through CDC/Kafka
- Versioned keys (`user:123:v5`)

### Common cache problems
| Problem | Description | Fix |
|---|---|---|
| **Cache stampede / thundering herd** | A hot key expires and many requests hit the DB at once | Mutex/lock on rebuild, request coalescing, early probabilistic refresh, staggered TTLs |
| **Cache penetration** | Requests for keys that don't exist always miss | Cache null results, **Bloom filter** |
| **Cache avalanche** | Many keys expire together, or the cache goes down | TTL jitter, cache cluster with replicas, circuit breaker |
| **Hot key** | One key gets huge traffic | Replicate the key (`key#1..N`), local in-process cache |

### Redis quick facts
- In-memory, single-threaded command execution (atomic ops), I/O threads in newer versions.
- Data structures: String, Hash, List, Set, **Sorted Set** (leaderboards), Bitmap, HyperLogLog, Streams, Geo.
- Persistence: **RDB** (snapshots) and **AOF** (append-only log).
- HA: replication + **Sentinel**; scaling: **Redis Cluster** (16,384 hash slots).
- Uses: cache, session store, rate limiter, distributed lock, leaderboard, pub/sub, queue.

---

## 7. Databases

### SQL vs NoSQL
| | SQL (Postgres, MySQL) | NoSQL |
|---|---|---|
| Schema | Fixed, relational | Flexible |
| Transactions | Full ACID | Varies (often single-item/partition) |
| Joins | Yes | Usually no (denormalize instead) |
| Scaling | Vertical + read replicas; sharding is harder | Built for horizontal scaling |
| Use when | Relationships, complex queries, strong consistency (payments, orders) | Huge scale, simple access patterns, flexible schema |

### NoSQL types
| Type | Examples | Use case |
|---|---|---|
| Key-value | Redis, DynamoDB | Cache, sessions, carts |
| Document | MongoDB, Couchbase | Product catalogs, user profiles, CMS |
| Wide-column | Cassandra, HBase, Bigtable | Write-heavy time series, messages, IoT, activity logs |
| Graph | Neo4j, Neptune | Social graphs, recommendations, fraud detection |
| Time-series | InfluxDB, TimescaleDB | Metrics, monitoring |
| Search | Elasticsearch, OpenSearch | Full-text search, log analytics |
| Vector | pgvector, Pinecone, Milvus | Semantic search, RAG, embeddings |

### ACID
- **Atomicity:** all or nothing
- **Consistency:** constraints and invariants hold
- **Isolation:** concurrent transactions don't interfere
- **Durability:** committed data survives crashes (WAL)

**BASE** (NoSQL): Basically Available, Soft state, Eventually consistent.

### Isolation levels and anomalies
| Level | Dirty read | Non-repeatable read | Phantom read |
|---|---|---|---|
| Read Uncommitted | ✔ possible | ✔ | ✔ |
| Read Committed (Postgres default) | ✘ | ✔ | ✔ |
| Repeatable Read (MySQL InnoDB default) | ✘ | ✘ | ✔ (mostly prevented in InnoDB) |
| Serializable | ✘ | ✘ | ✘ |

Also know: **lost update** and **write skew**. Fix with `SELECT ... FOR UPDATE`, optimistic locking, or serializable isolation.

### Locking
- **Pessimistic:** lock the row before updating (`SELECT ... FOR UPDATE`). Best under high contention.
- **Optimistic:** a `version` column; `UPDATE ... WHERE id=? AND version=?`, retry on conflict. Best under low contention.

### Indexes
- **B+ tree:** default in RDBMS; good for range queries and reads.
- **LSM tree** (Cassandra, RocksDB): fast writes (memtable → SSTables + compaction); reads are slower and use Bloom filters.
- **Hash index:** O(1) equality lookups, no ranges.
- **Composite index:** order matters (leftmost-prefix rule).
- **Covering index:** the index contains every column the query needs.
- Trade-off: faster reads, slower writes, more storage.

### Normalization vs Denormalization
- Normalize to avoid duplication and keep integrity (OLTP).
- Denormalize for read performance (fewer joins). This is common in NoSQL and read models.

### OLTP vs OLAP
- **OLTP:** many small transactions (row stores: Postgres, MySQL).
- **OLAP:** analytics over large datasets (columnar stores: Snowflake, BigQuery, Redshift, ClickHouse).
- Pipeline: OLTP → CDC/ETL → data warehouse or lake.

### Connection pooling
Opening DB connections is expensive, so use pools (HikariCP, PgBouncer). Too many connections will hurt the DB.

---

## 8. Replication, Partitioning & Consistent Hashing

### Replication
| Type | How it works | Pros | Cons |
|---|---|---|---|
| **Leader–follower (master–slave)** | Writes go to the leader; reads can go to followers | Simple, scales reads | Replication lag; leader failover needed |
| **Multi-leader** | Several nodes accept writes (often one per region) | Low-latency writes across regions | **Write conflicts** (LWW, CRDTs, custom merge) |
| **Leaderless** (Dynamo-style) | Writes/reads go to multiple replicas | High availability | Needs quorums and read repair |

- **Sync vs async replication:** sync is durable but slower; async is fast but can lose data on failover.
- **Replication lag problems:** read-your-writes (route a user's reads to the leader for N seconds after they write), monotonic reads (pin the user to one replica).

### Quorum (leaderless)
- N = replicas, W = write acks, R = read acks
- **W + R > N** → reads overlap the latest write (e.g., N=3, W=2, R=2)
- W=1 means fast writes; R=1 means fast reads (weaker consistency)

### Partitioning / Sharding
| Strategy | How it works | Pros | Cons |
|---|---|---|---|
| **Range-based** | Key ranges (A–M, N–Z, or by date) | Range queries are efficient | **Hotspots** (e.g., the latest date) |
| **Hash-based** | hash(key) % N | Even spread | Range queries are hard; resharding moves most data with plain modulo |
| **Consistent hashing** | Keys and nodes on a hash ring | Adding/removing a node moves only ~1/N of keys | Needs virtual nodes for balance |
| **Directory/lookup** | A lookup service maps key → shard | Flexible | Extra hop; the directory can become a SPOF |
| Geo-based | By region | Data locality, compliance | Uneven load |

**Choosing a shard key:** high cardinality, even distribution, matches the main access pattern (e.g., `user_id` for user data, `chat_id` for messages).

**Sharding challenges:** cross-shard joins and transactions, hotspots (celebrity problem), rebalancing, unique global IDs.

### Consistent Hashing
- Nodes and keys are hashed onto a ring (0 … 2³²−1). Each key goes to the next node clockwise.
- **Virtual nodes:** each physical node gets many points on the ring, which balances load and helps with different machine sizes.
- Used in: Cassandra, DynamoDB, Memcached clients, CDNs, load balancers.

### Unique ID generation
| Approach | Notes |
|---|---|
| DB auto-increment | Simple; SPOF; not great across shards |
| UUID v4 | No coordination needed; 128-bit, random (poor index locality) |
| **UUID v7 / ULID** | Time-ordered, sortable, good for indexes |
| **Snowflake** | 64-bit: timestamp (41) + machine ID (10) + sequence (12). Sortable, ~4K IDs/ms/node |
| Ticket server / range allocation | Hand out ranges of IDs to services |

---

## 9. Messaging & Async Processing

### Why use async?
Decoupling, absorbing traffic spikes (load leveling), retries, fan-out, and offloading slow work (emails, video encoding).

### Queue vs Pub/Sub
- **Message queue (point-to-point):** each message is handled by one consumer (SQS, RabbitMQ). Work distribution.
- **Pub/Sub:** each subscriber group gets every message (Kafka, SNS, Google Pub/Sub). Event broadcast.

### Kafka essentials
- **Topic** → split into **partitions** (the unit of parallelism and ordering).
- **Ordering is guaranteed only within a partition**, so use a partition key (e.g., `order_id`) for per-entity order.
- **Consumer group:** each partition is consumed by one consumer in the group. Max parallelism = number of partitions.
- **Offsets:** consumers track their position, so messages can be replayed.
- Durable log with retention (time/size based) and log compaction.
- Replication factor + ISR (in-sync replicas), `acks=all` for durability.

### RabbitMQ vs Kafka
| RabbitMQ | Kafka |
|---|---|
| Smart broker, push model, flexible routing | Dumb broker/smart consumer, pull model, append-only log |
| Messages deleted after ack | Retained; replayable |
| Task queues, complex routing | Event streaming, high throughput, event sourcing, CDC |

### Delivery semantics
- **At-most-once:** may lose messages; never duplicates.
- **At-least-once:** may duplicate; never loses. **This is the most common**, so make consumers **idempotent**.
- **Exactly-once:** hard. Effectively achieved with at-least-once delivery + idempotency/deduplication (or Kafka transactions within Kafka).

### Idempotency techniques
- Idempotency key / message ID stored in a dedup table or Redis (with TTL)
- Upserts instead of inserts
- Conditional updates (`WHERE status='PENDING'`)

### Other key concepts
- **Dead Letter Queue (DLQ):** where messages go after N failed attempts.
- **Retries with exponential backoff + jitter.**
- **Backpressure:** slow producers down when consumers fall behind (bounded queues, rate limits).
- **Consumer lag:** a key metric to monitor.
- **Poison message:** a message that always fails. Send it to the DLQ.

---

## 10. Distributed Systems Concepts

### Consensus
- Getting nodes to agree on a value or leader despite failures. **Raft** (easier to understand) and **Paxos**.
- Raft: leader election (terms, randomized timeouts), log replication, commit when a majority acknowledges.
- Needs **2f+1 nodes to tolerate f failures** (3 nodes tolerate 1, 5 tolerate 2).
- Used in: etcd, ZooKeeper (ZAB), Consul, Kafka KRaft, CockroachDB.

### Leader election
Via ZooKeeper/etcd (ephemeral nodes, leases) or Raft. Watch out for **split brain**; fencing tokens prevent it.

### Distributed transactions
| Pattern | How it works | Pros | Cons |
|---|---|---|---|
| **2PC (Two-Phase Commit)** | A coordinator runs prepare → commit | Atomic | Blocking; coordinator is a SPOF; slow |
| **Saga** | A sequence of local transactions with **compensating actions** on failure | Scalable, no global locks | Eventual consistency; compensation logic is complex |

**Saga types:**
- **Choreography:** services react to each other's events. Decentralized, harder to trace.
- **Orchestration:** a central orchestrator (e.g., Temporal, Step Functions) directs the steps. Easier to reason about.

### Transactional Outbox Pattern
Problem: you write to the DB **and** publish an event, and one can succeed while the other fails (the "dual write" problem).
Solution: write the business row **and** an outbox row in the **same DB transaction**. A relay process (or CDC such as Debezium) publishes outbox rows to Kafka.

### CDC (Change Data Capture)
Stream DB changes (from the binlog/WAL) to Kafka to keep caches, search indexes, and warehouses in sync.

### CQRS
Separate **write model** (commands) from **read model** (queries). The read side is often denormalized and updated through events. Useful when reads and writes have very different shapes or scale.

### Event Sourcing
Store **events** (state changes) instead of current state; rebuild state by replaying them. You get an audit trail and time travel. Trade-offs: complexity and schema evolution. Use snapshots to speed up replays.

### Time & Ordering
- Physical clocks drift (NTP is imperfect), so don't rely on timestamps across machines for ordering.
- **Lamport clocks:** logical ordering.
- **Vector clocks:** detect concurrent (conflicting) writes.
- **Last-Write-Wins (LWW):** simple, but can lose data.
- **CRDTs:** data types that merge without conflicts (counters, sets). Used in collaborative editing.

### Distributed Locks
- Redis `SET key value NX PX ttl` (+ Redlock for multiple nodes, which is debated), ZooKeeper/etcd (stronger guarantees).
- Always use a **TTL/lease** and **fencing tokens** to protect against a paused client that thinks it still holds the lock.
- Release safely: only delete the lock if the value matches (Lua script).

### Failure modes to mention
Node crashes, network partitions, slow nodes (gray failure), message loss/duplication/reordering, clock skew, cascading failures.

### Gossip protocol
Nodes spread state (membership, failure detection) to random peers. Used in Cassandra and Consul.

### Heartbeats & failure detection
Periodic heartbeats; if none arrive within a timeout, the node is marked suspect or dead.

---

## 11. Microservices & Resilience Patterns

### Monolith vs Microservices
| Monolith | Microservices |
|---|---|
| Simple to build, test, deploy | Independent deploys and scaling, team autonomy |
| Hard to scale parts independently | Network overhead, distributed complexity, harder debugging |
| Good for early stage / small teams | Good for large orgs with clear domains |

> A **modular monolith** is often the right starting point. Split services by **bounded context** (DDD).

### Key building blocks
- **Service discovery:** client-side (Eureka) or server-side (LB, K8s Services, Consul).
- **Service mesh:** sidecar proxies (Envoy via Istio/Linkerd) handle mTLS, retries, traffic shifting, and observability.
- **Config management:** a centralized config service and feature flags.
- **Database per service:** avoid a shared DB; share data through APIs or events.

### Resilience patterns
| Pattern | Purpose |
|---|---|
| **Timeouts** | Never wait forever. Always set them. |
| **Retries + exponential backoff + jitter** | Handle transient failures without a retry storm. Retry only idempotent operations. |
| **Circuit breaker** | Closed → Open (fail fast) → Half-open (trial requests). Prevents cascading failures. |
| **Bulkhead** | Separate thread/connection pools so one slow dependency doesn't drain everything. |
| **Fallback / graceful degradation** | Serve cached or default data, or turn off non-critical features. |
| **Load shedding** | Reject low-priority requests under overload. |
| **Rate limiting / throttling** | Protect services from abuse. |
| **Health checks** | Liveness (restart me?) vs readiness (send me traffic?). |

### Deployment strategies
- **Rolling:** replace instances gradually.
- **Blue-Green:** two environments; switch traffic over; instant rollback.
- **Canary:** send a small % of traffic to the new version, watch metrics, then increase.
- **Feature flags:** separate deploying code from releasing features.
- Backward-compatible DB migrations (**expand → migrate → contract**).

---

## 12. Storage, Search & CDN

### Storage types
| Type | Example | Use |
|---|---|---|
| Block | EBS | DB disks, VMs |
| File | EFS, NFS | Shared file systems |
| **Object** | S3, GCS, Azure Blob | Images, videos, backups, logs. Cheap, very durable, accessed over HTTP. |

**Large file upload pattern:** the client gets a **pre-signed URL** from your service → uploads directly to S3 (use **multipart upload** for big files) → an S3 event triggers processing (thumbnails, transcoding) → metadata is saved to the DB.

### CDN
- Edge servers cache content close to users, which cuts latency and origin load.
- **Push CDN:** you upload content in advance (static, rarely changing).
- **Pull CDN:** the edge fetches from origin on a miss (most common).
- Invalidation: TTLs, versioned file names (`app.3f9a.js`), purge APIs.
- Can also cache API responses and run edge compute.

### Search
- **Inverted index:** term → list of documents (postings). This is what powers full-text search.
- Elasticsearch/OpenSearch: shards + replicas, analyzers (tokenize, lowercase, stem), relevance scoring (BM25).
- Pattern: the primary DB is the source of truth → CDC/Kafka → search index (eventually consistent).
- Don't use the search engine as your primary database.

### Blob + metadata separation
Store large binaries in object storage and keep the metadata (owner, size, URL, status) in the DB.

---

## 13. Reliability, Availability & Disaster Recovery

- **Redundancy:** no single point of failure (multiple instances, AZs, replicas).
- **Failover:** active-passive (standby takes over) vs active-active (all nodes serve traffic).
- **Multi-AZ:** protects against a datacenter failure. **Multi-region:** protects against a region outage and lowers latency for global users, but makes consistency harder.
- **RPO (Recovery Point Objective):** how much data you can afford to lose (time).
- **RTO (Recovery Time Objective):** how quickly you must recover.
- DR strategies (cheapest → fastest): backup & restore → pilot light → warm standby → multi-site active-active.
- **Backups:** regular, tested restores, point-in-time recovery, stored off-site/cross-region.
- **Chaos engineering:** inject failures on purpose (Chaos Monkey).
- **Graceful degradation:** core features keep working when non-core ones fail.

---

## 14. Observability

### Three pillars
- **Logs:** structured (JSON), centralized (ELK/OpenSearch, Loki), with correlation/request IDs.
- **Metrics:** counters, gauges, histograms (Prometheus + Grafana).
- **Traces:** follow a request across services (OpenTelemetry, Jaeger, Zipkin) to find latency bottlenecks.

### What to monitor
- **RED** (for services): Rate, Errors, Duration.
- **USE** (for resources): Utilization, Saturation, Errors.
- **Four Golden Signals** (Google SRE): Latency, Traffic, Errors, Saturation.
- Business metrics: orders/min, signups, payment success rate.

### SLI / SLO / SLA
- **SLI:** what you measure (e.g., % of requests < 200 ms).
- **SLO:** your internal target (e.g., 99.9% of requests < 200 ms over 30 days).
- **SLA:** a contract with customers, with penalties.
- **Error budget:** 100% − SLO. If it's used up, freeze risky releases.

### Alerting
Alert on symptoms (user impact) rather than causes, avoid alert fatigue, and keep runbooks for each alert.

---

## 15. Security

- **Authentication (who are you?)** vs **Authorization (what can you do?)**.
- **Sessions vs tokens:** server-side sessions (in Redis) vs **JWT** (stateless, signed). JWTs are hard to revoke, so use short expiry + refresh tokens + a denylist if needed.
- **OAuth 2.0:** delegated authorization (Authorization Code + **PKCE** for SPAs/mobile, Client Credentials for service-to-service).
- **OIDC:** an identity layer on top of OAuth 2.0 (ID token).
- **SSO:** SAML / OIDC.
- **RBAC vs ABAC:** role-based vs attribute-based access control.
- **Encryption:** in transit (TLS/HTTPS, mTLS between services) and at rest (AES-256, KMS-managed keys).
- **Password storage:** bcrypt / scrypt / Argon2 with a salt. Never plain hashes like MD5/SHA-1.
- **Secrets management:** Vault, AWS Secrets Manager. Never in code.
- **Common attacks:** SQL injection (use parameterized queries), XSS (escape output, CSP), CSRF (SameSite cookies, tokens), DDoS (CDN/WAF, rate limiting), SSRF.
- **Principle of least privilege**, audit logs, input validation, PII handling (GDPR: right to deletion, data residency).

---

## 16. Probabilistic & Special Data Structures

| Structure | What it does | Use case |
|---|---|---|
| **Bloom filter** | "Definitely not present" or "possibly present". No false negatives; some false positives. | Avoid DB lookups for missing keys, crawler URL dedup, LSM tree reads, username availability |
| **HyperLogLog** | Approximate count of distinct items with tiny memory (~12 KB in Redis, ~0.81% error) | Unique visitors, distinct searches |
| **Count-Min Sketch** | Approximate frequency counts | Top-K / heavy hitters, trending topics |
| **Trie (prefix tree)** | Prefix lookups | Autocomplete / typeahead |
| **Geohash** | Encodes lat/long into a string; shared prefix means nearby | Nearby search (Redis GEO) |
| **Quadtree** | Recursively splits 2D space | Location-based services, maps |
| **Skip list** | Probabilistic sorted structure, O(log n) | Redis sorted sets |
| **Merkle tree** | Hash tree for efficient data comparison | Anti-entropy sync (Cassandra, Dynamo), Git, blockchains |
| **Ring buffer** | Fixed-size circular queue | Logging, streaming buffers |

---

## 17. Classic Design Problems – Cheat Sheet

For each one: **key requirements → core components → tricky parts to discuss.**

### 1. URL Shortener (TinyURL / bit.ly)
- **Core:** `POST /shorten`, `GET /{code}` → 301/302 redirect.
- **ID generation:** Base62 encoding of a unique ID (counter/Snowflake/range allocation) or a hash (MD5 → first 7 chars, handle collisions). 62⁷ ≈ 3.5 trillion codes.
- **Storage:** key-value store (DynamoDB/Cassandra) `code → longURL`.
- **Very read-heavy:** cache popular codes in Redis; add a CDN.
- **301 vs 302:** 301 is cached by browsers (less load); 302 lets you track every click for analytics.
- Extras: custom aliases, expiry, analytics through async events to Kafka.

### 2. Rate Limiter
- Token bucket / sliding window counter in **Redis** (atomic Lua script).
- Where it lives: API gateway or middleware. Rules config: per user/IP/API key.
- Return 429 + headers. Fail-open vs fail-closed if Redis is down.
- Multi-region: local counters + async sync (approximate is fine).

### 3. Chat System (WhatsApp / Slack)
- **WebSockets** through chat gateway servers; Redis registry for userId → server.
- Message flow: sender → gateway → chat service → store (**Cassandra**, partitioned by `chat_id`, clustered by time/message ID) → deliver to the recipient's gateway (pub/sub) or **push notification** if offline.
- **Message IDs:** Snowflake-style for ordering within a chat.
- Delivery states: sent / delivered / read (acks).
- **Group chat:** fan-out to members; large groups get special handling.
- **Presence:** heartbeats + TTL in Redis; throttle presence broadcasts.
- Offline sync: client sends its last-seen message ID and fetches the gap.
- E2E encryption (Signal protocol) can be mentioned.

### 4. News Feed (Twitter / Instagram)
- **Fan-out on write (push):** when someone posts, write the post ID into each follower's feed cache. Fast reads, very expensive for celebrities.
- **Fan-out on read (pull):** build the feed when it's requested. Slow reads, cheap writes.
- **Hybrid (the expected answer):** push for normal users, pull for celebrities and merge at read time.
- Feed cache: Redis list/sorted set of post IDs (keep the latest ~500–1000).
- Media in S3 + CDN; ranking service; cursor pagination.

### 5. Notification System
- Producers → **Kafka** → per-channel workers (push via APNs/FCM, SMS via Twilio, email via SES).
- User preferences and opt-outs, templates, rate limiting per user, **deduplication (idempotency)**, retries + DLQ, priority queues, scheduled notifications, delivery tracking.

### 6. Typeahead / Autocomplete
- **Trie** with the top-K suggestions precomputed at each node, or prefix → top-K stored in Redis.
- Data pipeline: search logs → aggregate (batch/stream) → rebuild trie periodically.
- Client: debounce (~100–300 ms), browser cache. Shard by prefix. Latency target < 100 ms.

### 7. Web Crawler
- Seed URLs → **URL frontier** (priority + politeness queues per host) → fetchers → parse → extract links → **dedup (Bloom filter for URLs, hash/SimHash for content)** → back to the frontier.
- Respect `robots.txt`, per-domain rate limits, DNS caching, handle crawler traps (depth limits). Store pages in object storage.

### 8. Ride-Sharing (Uber / Lyft)
- Drivers send location every ~3–5 s → location service (in-memory: **Redis GEO / geohash / quadtree / H3**).
- Matching service: find nearby available drivers, send offers, handle accept/timeout.
- Trip state machine (requested → matched → in progress → completed). Strong consistency for assignment (one driver per ride: lock or conditional update).
- WebSockets for live tracking; surge pricing; ETA service; payments come later in the flow.

### 9. Video Streaming (YouTube / Netflix)
- Upload: pre-signed URL → S3 → **transcoding pipeline** (queue + workers) into multiple resolutions/codecs → segmented (HLS/DASH).
- Playback: **CDN** + **adaptive bitrate streaming** (client switches quality based on bandwidth).
- Metadata DB, view counts (approximate, async), recommendations, resumable uploads.

### 10. Distributed Cache / Key-Value Store
- Consistent hashing + virtual nodes, replication (N), quorum (R/W), eviction (LRU), gossip for membership, hinted handoff, read repair, Merkle trees for anti-entropy. (Based on the Dynamo design.)

### 11. Payment System
- **Idempotency keys** everywhere. Strong consistency; **double-entry ledger** (append-only).
- States: created → authorized → captured → settled / failed / refunded.
- Integrates with a PSP (Stripe/Adyen) through webhooks; **reconciliation** jobs against PSP reports.
- Saga for multi-step flows, outbox for events, retries with care, audit logs, PCI compliance (tokenize cards and never store raw PANs).

### 12. Ticket / Hotel Booking (BookMyShow / Ticketmaster)
- Main problem: **no double booking** under high concurrency.
- Seat hold with TTL (Redis `SET NX EX` or a DB row with `status=HELD, expires_at`) → payment → confirm.
- DB constraints / optimistic locking / `SELECT ... FOR UPDATE`.
- High-demand events: **virtual waiting room / queue**, rate limiting, read-heavy seat maps served from cache.

### 13. Leaderboard
- **Redis Sorted Set** (`ZADD`, `ZREVRANGE`, `ZREVRANK`). Shard by region/game; periodic snapshots to the DB.

### 14. Distributed Job Scheduler
- Job store (DB) + scheduler polls due jobs (`next_run_at` index) → pushes to a queue → workers.
- Make sure each job runs once: leader election or `SELECT ... FOR UPDATE SKIP LOCKED`, idempotent jobs, retries, DLQ.

### 15. File Storage & Sync (Dropbox / Google Drive)
- Split files into **chunks** (~4 MB), content-hash each chunk (**dedup**), upload only changed chunks.
- Metadata DB (files, versions, chunk lists), object storage for chunks, sync service + notifications (long polling/WebSocket), conflict handling (create a conflicted copy or keep versions).

---

## 18. Trade-off Phrases, Red Flags & Final Checklist

### Useful trade-off phrasing
- "We could do X, which gives us **A** at the cost of **B**. Given our requirement for **C**, I'd go with X."
- "For likes/views, **eventual consistency** is acceptable, so I'll count asynchronously."
- "Payments need **strong consistency and idempotency**, so I'll use an RDBMS with transactions."
- "This is read-heavy at 100:1, so I'll add a **cache-aside** Redis layer and read replicas."
- "To avoid the dual-write problem, I'll use the **transactional outbox** pattern."
- "To avoid a hotspot on celebrity users, I'll use a **hybrid fan-out**."

### Red flags to avoid
- ❌ Drawing the design before clarifying requirements
- ❌ Overengineering (Kafka + microservices + 5 DBs for 100 users)
- ❌ Naming technologies without reasons ("use MongoDB because it scales")
- ❌ Ignoring failure scenarios and single points of failure
- ❌ Not mentioning caching, indexing, or pagination
- ❌ Writing to the DB and the queue without addressing consistency
- ❌ Not driving the conversation, or not responding to hints
- ❌ Going silent; always think out loud

### Final checklist for any design
- [ ] Functional and non-functional requirements agreed
- [ ] Estimates done (QPS, storage, read/write ratio)
- [ ] APIs defined (with pagination and idempotency where needed)
- [ ] Data model and DB choice justified
- [ ] High-level diagram: client, LB, gateway, services, cache, DB, queue, storage, CDN
- [ ] Scaling: stateless services, replication, sharding key chosen
- [ ] Caching strategy and invalidation
- [ ] Async processing for slow or fan-out work
- [ ] Consistency model stated per feature
- [ ] Failure handling: retries, timeouts, circuit breakers, DLQ, failover
- [ ] No single points of failure
- [ ] Monitoring, alerting, and SLOs
- [ ] Security: auth, rate limiting, encryption
- [ ] Bottlenecks and future improvements discussed

---

### Recommended resources
- *Designing Data-Intensive Applications* — Martin Kleppmann (the most valuable book for this)
- *System Design Interview* Vol. 1 & 2 — Alex Xu
- ByteByteGo, Hello Interview (system design guides)
- Engineering blogs: Netflix, Uber, Discord, Meta, Stripe, Cloudflare
- Papers (for fun): Dynamo, Bigtable, GFS, Kafka, Raft

> **Last-day tip:** Practise 5–6 classic problems end-to-end out loud with a timer. At this level, how clearly you explain your reasoning matters as much as the design.
