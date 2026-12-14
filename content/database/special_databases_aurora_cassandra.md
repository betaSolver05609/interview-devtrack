# Specialized Databases: Interview Refresher (Amazon Aurora and Apache Cassandra)

Target: mid-level developers (3–8 years). These are the "pick the right database and explain why" interviews. Expect **architecture explanations, trade-off reasoning, failure scenarios, and data modeling**, not syntax drills.

> **Note on versions and limits:** Service limits, version numbers, and feature availability change often (especially Aurora features and Cassandra 5.x). Treat specific numbers here as interview-level approximations and verify against current AWS / Apache docs before relying on them.

---

# PART 1: AMAZON AURORA

## 1.1 What Aurora Is

- AWS-managed **relational database** compatible with **MySQL** and **PostgreSQL** (same drivers, SQL, and most tooling).
- Key idea: AWS **re-architected the storage layer** while keeping the SQL engine familiar. Marketing claims (e.g., up to ~5x MySQL / ~3x PostgreSQL throughput) are workload-dependent; say "significantly higher throughput for write-heavy, I/O-bound workloads" rather than quoting numbers as guarantees.
- Positioned between a traditional RDS instance and a fully distributed database: still **single-writer** by default, so it scales reads easily but not writes horizontally.

## 1.2 Architecture (The #1 Interview Topic)

**Compute and storage are decoupled.**

```
        +-----------+       +-----------+  +-----------+
        |  Writer   |       | Reader 1  |  | Reader N  |   (up to 15 replicas)
        | instance  |       | instance  |  | instance  |
        +-----+-----+       +-----+-----+  +-----+-----+
              \                  |              /
        ======= Shared, distributed cluster volume =======
         AZ-a: 2 copies | AZ-b: 2 copies | AZ-c: 2 copies
         (10 GB protection groups ("segments"), auto-grows, up to ~128 TiB)
```

Key points:
- **Cluster volume** is shared by the writer and all readers. Storage is **6 copies across 3 Availability Zones**.
- **Quorum model:** write quorum **4 of 6**, read quorum **3 of 6**. Survives loss of an entire AZ (+ 1 more copy) for reads, and an AZ for writes.
- **"The log is the database":** the writer sends only **redo log records** to storage (not full data pages, and no checkpointing/double-write buffer pressure like classic MySQL/InnoDB). Storage nodes **materialize pages** from the log in the background and handle recovery continuously.
  - Result: less network and I/O amplification, **fast crash recovery** (no long redo replay at instance start), fast commits.
- **Readers** share the same storage: replica lag is typically **tens of milliseconds** (they receive cache-invalidation/log stream, not a full copy of data). Contrast with RDS read replicas, which replicate full binlogs/WAL into separate volumes and can lag significantly.
- Storage **auto-scales** in 10 GB increments; self-heals bad segments from peers.
- **Failover:** a reader is promoted to writer, typically in **~30 seconds or less** (DNS endpoint update); with RDS Proxy or the AWS Advanced JDBC/Python wrapper drivers, application-visible disruption can be reduced further.

## 1.3 Endpoints (Frequently Asked)

| Endpoint | Purpose |
|---|---|
| **Cluster (writer) endpoint** | Always points to the current writer; use for writes (and reads needing latest data) |
| **Reader endpoint** | Load-balances (connection-level, DNS round robin) across readers |
| **Instance endpoints** | Direct to a specific instance (debugging, special workloads) |
| **Custom endpoints** | Subset of instances (e.g., analytics readers vs. API readers) |

Interview gotcha: reader endpoint balances **connections, not queries**. A long-lived pooled connection stays on one replica, so you can get uneven load.

## 1.4 Key Features

| Feature | What to say |
|---|---|
| **Aurora Replicas** | Up to 15 read replicas, same shared volume, also failover targets (assign **failover priority tiers**) |
| **Aurora Global Database** | Cross-region replication at the **storage layer**, typically **under 1 second** lag; secondary regions are read-only; managed failover/switchover for DR with low RPO (about 1s) and RTO of minutes or less. Write forwarding available for some engines |
| **Aurora Serverless v2** | Instances scale compute in fine-grained **ACU** increments, near-instantly, based on load (v1 was coarser, with pause/resume; v2 is preferred). Good for spiky/unpredictable workloads, dev/test, multi-tenant; may cost more than provisioned for steady high load |
| **Fast cloning** | Copy-on-write clone of the cluster volume in minutes regardless of size; great for test data, migrations, analytics |
| **Backtrack** (MySQL-compatible) | "Rewind" the database to a point in time without restoring from backup; not a replacement for backups |
| **Backups / PITR** | Continuous backup to S3, no performance impact; PITR to any second within retention (up to 35 days); snapshots |
| **Parallel Query** (MySQL) | Pushes certain analytic scans down to the storage layer |
| **I/O-Optimized vs. Standard** | Pricing configuration: Standard charges per I/O request; **I/O-Optimized** has no per-I/O charge with higher instance/storage price, which can win for I/O-heavy workloads (roughly if I/O cost is a large share of spend) |
| **Zero-ETL to Redshift** | Near-real-time replication into Redshift for analytics without building pipelines |
| **RDS Proxy** | Connection pooling/multiplexing; helps Lambda/serverless connection storms, reduces failover time impact, IAM auth integration |
| **Data API** | HTTP-based SQL access (useful for serverless without managing connections), with throughput/latency trade-offs |
| **Aurora PostgreSQL Limitless Database** | Horizontally sharded write scaling for PostgreSQL-compatible Aurora (know it exists and when it's relevant: write scale beyond a single writer) |
| **Security** | VPC, KMS encryption at rest (set at creation), TLS, IAM database authentication, Secrets Manager rotation, security groups |

## 1.5 Aurora vs. Standard RDS vs. Others

| Aspect | RDS (MySQL/PG) | Aurora |
|---|---|---|
| Storage | EBS volumes per instance (Multi-AZ = synchronous standby copy) | Shared distributed volume, 6 copies / 3 AZs |
| Read replicas | Up to 5; separate storage; async lag can be seconds+ | Up to 15; shared storage; lag ~10s of ms |
| Failover | Standby promotion (~1–2 min typical) | Replica promotion (~30s or less) |
| Storage scaling | Provision/auto-scale with caveats | Auto-scales in increments |
| Cost | Cheaper at small scale | Premium over RDS; economical at scale or when HA/reads matter |
| Write scaling | Vertical only | Vertical only (single writer); Limitless/sharding options for PG |
| Portability | Standard engine | Compatible but AWS-specific features create lock-in |

**vs. DynamoDB:** Aurora = relational, joins, transactions, ad-hoc SQL, vertical write scaling. DynamoDB = key-value/wide-column, predictable single-digit-ms at any scale, access-pattern-first design, no joins.

## 1.6 Performance and Scaling Playbook

1. **Reads scale out:** add replicas, route read traffic to reader/custom endpoints, accept slight staleness. Beware read-your-writes (route critical reads to writer).
2. **Writes scale up:** bigger instance class, optimize queries/indexes, batch writes, reduce chatty transactions. If still limited: functional partitioning (split by service), application-level sharding, caching (ElastiCache), queues to smooth bursts, Limitless (PG).
3. **Connections:** Aurora instance max connections depends on memory; use **RDS Proxy** or app-side pooling (PgBouncer), especially with Lambda.
4. **Observability:** CloudWatch metrics, **Performance Insights** (DB load by wait event, top SQL), Enhanced Monitoring, slow query logs, `pg_stat_statements`.
5. **Long transactions** hurt (undo/MVCC bloat, replica query conflicts); watch `AuroraReplicaLag`, `DatabaseConnections`, `BufferCacheHitRatio`.
6. **Schema changes:** online DDL varies by engine/version; for large tables use tools like `gh-ost`/`pt-online-schema-change` (MySQL) or `pg_repack`/careful `CREATE INDEX CONCURRENTLY` (PG).

## 1.7 Aurora Interview Questions

**Conceptual**
1. How is Aurora's architecture different from MySQL on EC2 or standard RDS? *(Decoupled storage; log-based storage; 6-way replication; quorum; fast recovery; shared volume for replicas.)*
2. Explain Aurora's quorum: why 4/6 write and 3/6 read? *(Read + write > total ensures overlap; tolerates AZ failure plus one node for reads, AZ for writes; segmented 10 GB protection groups speed repair.)*
3. What does "the log is the database" mean? *(Only redo log shipped; storage nodes build pages; no checkpoints/full-page writes from the engine; fast recovery.)*
4. Why can Aurora replicas have such low lag? *(Shared storage; replicas don't re-apply writes to their own copy; they update caches from the log stream.)*
5. Walk me through a failover. What does the application see and how do you minimize impact? *(Writer fails → detection → replica promotion by priority tier → endpoint DNS flips; connections drop; use retry logic, short DNS TTLs, RDS Proxy, wrapper drivers, idempotent writes.)*
6. Aurora Global Database vs. cross-region read replica: differences? *(Storage-level replication, sub-second lag, faster managed failover, dedicated infrastructure.)*
7. When would you choose Serverless v2 vs. provisioned? *(Spiky/unknown load, dev/test, per-tenant → Serverless; steady high load → provisioned + reserved pricing.)*
8. Standard vs. I/O-Optimized pricing, how do you decide? *(Look at I/O charges as % of bill; I/O-heavy workloads benefit.)*
9. Can Aurora scale writes horizontally? *(Single writer; scale up; multi-master was discontinued; Limitless for PG; otherwise shard in app or choose a distributed DB.)*
10. What is Backtrack and when is it better/worse than PITR? *(In-place rewind in minutes for MySQL; limited window; not a backup replacement; PITR creates a new cluster.)*

**Scenario**
11. Your Lambda-based app exhausts DB connections during traffic spikes on Aurora. Fix? *(RDS Proxy, reduce per-invocation connections, reuse connections outside handler, right-size max connections, queue/limit concurrency, Data API for some use cases.)*
12. Users report stale data after updating profile; you use the reader endpoint for reads. Why? *(Replica lag + connection-level load balancing; route read-after-write to writer, use session stickiness/token, or short-lived consistency window.)*
13. Design a multi-region, DR-ready architecture for an e-commerce app on Aurora. *(Global Database primary in region A, secondary in B; Route 53 failover; app tier in both; define RPO/RTO; test failover runbooks; handle write forwarding vs. promotion; data residency considerations.)*
14. Reporting queries slow down OLTP. Options? *(Dedicated reader via custom endpoint, Parallel Query, zero-ETL to Redshift, clone for ad-hoc analysis, materialized views, caching.)*
15. Migrate a 5 TB on-prem MySQL/Oracle to Aurora with minimal downtime. *(AWS DMS with CDC, SCT for schema conversion if heterogeneous, or native replication/backup restore from Percona XtraBackup to Aurora MySQL; cutover plan, validation, rollback.)*
16. A heavy `UPDATE` job causes replica lag and slow queries. What do you check? *(Long transactions, batch size, hot rows/locks, undo/MVCC bloat, instance sizing, I/O, performance insights wait events; batch in smaller chunks.)*

---

# PART 2: APACHE CASSANDRA

## 2.1 What Cassandra Is

- Distributed, **wide-column / partitioned row store**, **masterless (peer-to-peer)**, designed for **high write throughput, linear horizontal scalability, and high availability** across nodes and data centers.
- **AP-leaning** in CAP terms, with **tunable consistency** per query. Eventual consistency by default behavior at lower consistency levels.
- Good for: time-series, IoT/telemetry, messaging/activity feeds, user-event stores, catalogs with known query patterns, multi-region always-on systems.
- Poor for: ad-hoc queries, joins, heavy aggregations, strong multi-row transactions, frequent updates/deletes of the same data (tombstone pain), small datasets where a single Postgres suffices.

## 2.2 Architecture

**Ring and partitioning**
- Data is distributed by **partition key**, hashed with a **partitioner** (default **Murmur3**) to a token on a ring (−2^63 … 2^63−1). Each node owns token ranges (via **vnodes**, typically 16 or 256 per node, which improves balance and streaming).
- **Replication factor (RF):** number of nodes holding each partition's copy (commonly **RF=3 per DC**).
- **Replication strategy:** `NetworkTopologyStrategy` for production (per-DC RF, rack-aware); `SimpleStrategy` only for dev/single-DC tests.
- **Snitch** tells Cassandra the DC/rack topology so replicas spread across racks/AZs.
- Any node can act as **coordinator** for a request; it routes to replicas. Token-aware drivers send requests directly to a replica.

**Gossip and failure detection:** nodes exchange state via gossip (every second); the **phi-accrual failure detector** marks nodes down.

**Consistency levels (per request)**

| Level | Meaning |
|---|---|
| `ONE` / `TWO` / `THREE` | That many replicas respond |
| `QUORUM` | Majority of all replicas across DCs: `floor(RF/2)+1` of total RF |
| `LOCAL_QUORUM` | Majority in the coordinator's DC (most common in multi-DC) |
| `EACH_QUORUM` | Quorum in every DC (writes only; expensive) |
| `ALL` | All replicas (hurts availability) |
| `ANY` | Writes only; even a hinted handoff counts (risky) |
| `SERIAL` / `LOCAL_SERIAL` | For lightweight transactions (Paxos) reads |

**Strong consistency rule:** **R + W > RF** → reads see the latest write (e.g., RF=3, QUORUM read + QUORUM write: 2+2 > 3). With `LOCAL_QUORUM` for both, this holds within a DC.

**Anti-entropy mechanisms**
- **Hinted handoff:** coordinator stores writes for a temporarily down replica (for a limited window) and replays later.
- **Read repair:** reconciles replicas on read when mismatches are detected.
- **Repair (`nodetool repair`, Merkle trees):** full anti-entropy; must run regularly within `gc_grace_seconds` to prevent resurrecting deleted data (tombstone problem). Use Reaper or incremental repair strategies.

## 2.3 Write Path (Know This Cold)

```
Client → Coordinator → replicas (per CL)
On each replica:
  1) Append to COMMIT LOG (sequential disk, durability)
  2) Write to MEMTABLE (in-memory, sorted)
  3) Acknowledge
Later: MEMTABLE flush → immutable SSTable on disk
Background: COMPACTION merges SSTables, drops tombstones past gc_grace
```
- Writes are **append-only and sequential** → very fast; no read-before-write (unless LWT/counters/`IF` conditions).
- **Updates are inserts** with a newer timestamp; **last-write-wins** by cell timestamp (client/server clock skew matters, so keep NTP healthy).
- **Deletes** write **tombstones**, not removing data immediately.

## 2.4 Read Path

```
Check MEMTABLE → for each SSTable candidate:
   Bloom filter (skip SSTables that don't have the key)
   → Partition key cache / partition index summary / index
   → Read data from SSTable(s)
Merge results (newest timestamp wins) → return
```
- Reads touch **multiple SSTables** → read amplification; compaction reduces it.
- Wide reads, many tombstones, and large partitions degrade latency.

## 2.5 Compaction Strategies

| Strategy | Best for | Trade-off |
|---|---|---|
| **STCS** (Size-Tiered) | Write-heavy, general default | Space amplification (needs free disk), read amplification |
| **LCS** (Leveled) | Read-heavy, update-heavy, predictable read latency | Higher write amplification / IO |
| **TWCS** (Time-Window) | **Time-series with TTL**, immutable data | Bad if you update/delete old data out-of-order |
| **UCS** (Unified, newer in 5.0) | Adaptive/tunable replacement for the others | Newer; check maturity for your version |

## 2.6 Data Modeling (Highest-Value Interview Topic)

**Rule 1: Model from queries, not from entities.** One table per query pattern; **denormalize and duplicate** freely. No joins.

**Primary key anatomy**
```sql
CREATE TABLE messages_by_chat (
  chat_id     uuid,
  bucket      text,          -- e.g. '2026-12' to bound partition size
  sent_at     timeuuid,
  sender_id   uuid,
  body        text,
  PRIMARY KEY ((chat_id, bucket), sent_at)
) WITH CLUSTERING ORDER BY (sent_at DESC);
```
- **Partition key** `((chat_id, bucket))`: decides node placement; queries must supply it (full).
- **Clustering columns** `sent_at`: define on-disk sort order within the partition; support range scans and ordering.
- Queries are efficient only when they restrict **partition key (equality)** and then **clustering columns in order** (equality then optional range on the last).

**Partition design rules of thumb**
- Aim for partitions **well under ~100 MB** and well under ~100k rows (or a few hundred thousand cells). Large/hot partitions hurt compaction, repair, and read latency.
- Even distribution: avoid low-cardinality partition keys (e.g., `country`) or "hot" partitions.
- Use **bucketing** (time bucket or hash bucket) to bound growth (e.g., `(sensor_id, day)`).

**Query patterns → tables** example (users and posts)
```
posts_by_user(user_id, post_time DESC, post_id, ...)
posts_by_tag(tag, bucket, post_time DESC, post_id, ...)
```
Writing the same post to both is normal; keep them consistent via application logic (and accept eventual consistency or use batches carefully).

**Anti-patterns**
| Anti-pattern | Why bad |
|---|---|
| `ALLOW FILTERING` in production | Full scans across the cluster |
| Secondary indexes on high-cardinality/low-cardinality columns (legacy 2i) | Scatter-gather, poor scaling; consider SAI (5.0) where appropriate, or a query table |
| Unbounded partitions | Memory/latency/compaction issues |
| Using Cassandra as a **queue** (insert/delete heavily) | Tombstone storms |
| `IN` on many partition keys | Coordinator overload; issue parallel queries instead |
| Logged **batches** for performance | Batches are for atomicity across tables, not speed; multi-partition batches stress the coordinator |
| Relying on counters/LWT widely | Counters are non-idempotent; LWT is slow (Paxos, 4 round trips) |
| Frequent full-row updates/deletes | Tombstones and read amplification |
| Large collections (list/set/map) | Collections are read entirely; keep small; avoid lists with positional ops |

**Other features:** TTL per cell/row (creates tombstones on expiry), static columns, user-defined types, counters, materialized views (experimental/discouraged in many versions), **SAI (Storage-Attached Index)** in 5.0, vector search in 5.0 (via SAI; verify availability for your version).

## 2.7 Tombstones and `gc_grace_seconds`

- A delete (or TTL expiry, or writing `null`!) creates a **tombstone** that must live for **`gc_grace_seconds`** (default 10 days) so all replicas learn of the delete.
- If a replica misses the delete and tombstones are purged before repair, **deleted data can reappear ("zombie data")**. Therefore: **run repair at least once within `gc_grace_seconds`**.
- Reading across many tombstones causes timeouts (`tombstone_warn_threshold` / `tombstone_failure_threshold`).
- Mitigations: model to avoid deletes (TTL with TWCS, partition-level deletes by time bucket), avoid inserting `null`s (use unset), tune compaction.

## 2.8 Lightweight Transactions and Consistency Features

- **LWT** (`IF NOT EXISTS`, `IF col = x`): Paxos-based compare-and-set per partition; linearizable for that partition; much slower (multiple round trips), contention-prone. Use sparingly (unique username claim, leader election).
- **Newer transaction work** (Accord, multi-partition ACID) is arriving in recent/upcoming versions; verify status in your target version before claiming production readiness.
- Counters: increment/decrement, not idempotent on retries.
- Idempotent writes (upserts by primary key) are the safe retry model.

## 2.9 Operations Cheat Sheet

| Task | Tool/Approach |
|---|---|
| Cluster status | `nodetool status`, `nodetool ring` |
| Latency/load stats | `nodetool tablestats`, `tpstats`, `proxyhistograms` |
| Repair | `nodetool repair` (use Reaper / incremental policies) |
| Add node | Bootstrap (streams token ranges); then `nodetool cleanup` on existing nodes |
| Replace dead node | `-Dcassandra.replace_address_first_boot`; avoid removing and re-adding with new tokens blindly |
| Backups | Snapshots (`nodetool snapshot`), incremental backups, commit-log archiving, Medusa |
| Monitoring | JMX → Prometheus/Grafana; watch pending compactions, dropped mutations, GC pauses, tombstones per read, partition sizes |
| JVM | GC tuning (G1/ZGC depending on version); large heaps cause pauses |
| Multi-DC | Keyspace RF per DC; `LOCAL_*` consistency; DC-aware driver policies |
| Capacity | Keep disks < ~50% full with STCS (compaction headroom); prefer many modest nodes |

## 2.10 Cassandra vs. Others

| | Cassandra | MongoDB | DynamoDB | Aurora/Postgres |
|---|---|---|---|---|
| Model | Wide-column, query-first tables | Documents | Key-value/wide-column | Relational |
| Topology | Masterless ring | Primary per replica set/shard | Fully managed, partitioned | Single writer + replicas |
| Write scale | Excellent, linear | Good via sharding | Excellent (managed) | Vertical |
| Consistency | Tunable (R+W>RF) | Tunable concerns, CP leaning | Eventual or strong read per request | Strong (ACID) |
| Joins / ad hoc | No | Limited (`$lookup`) | No | Yes |
| Multi-region active-active | Strong fit | Possible (zone sharding / global clusters) | Global tables | Global Database (single write region) |
| Ops burden | High (self-managed) unless using Astra / Keyspaces | Medium (Atlas reduces) | Low | Low–medium |

## 2.11 Cassandra Interview Questions

**Conceptual**
1. Explain Cassandra's architecture: ring, vnodes, partitioner, replication. *(Masterless; consistent hashing; any node coordinates; RF replicas via strategy/snitch.)*
2. What does RF=3 with `QUORUM` reads and writes guarantee? What if you use `ONE` for writes and `ONE` for reads? *(R+W>RF strong; ONE/ONE eventual, can read stale.)*
3. Walk through the write path. Why are Cassandra writes fast? *(Commit log append + memtable; sequential I/O; no read-before-write; async flush/compaction.)*
4. Walk through the read path. Why can reads be slower than writes? *(Memtable + multiple SSTables, bloom filters, merge; read amplification; tombstones.)*
5. What are tombstones? What is `gc_grace_seconds` and why must you repair within it? *(See §2.7; zombie data.)*
6. Compare STCS, LCS, TWCS. Which for time-series with TTL? *(TWCS; avoid updating/deleting old windows.)*
7. Partition key vs. clustering key vs. primary key. *(Placement vs. in-partition order vs. both.)*
8. Why does Cassandra require query-driven modeling? *(No joins, efficient access only via partition key; denormalize.)*
9. How does Cassandra handle node failure and recovery? *(Gossip detects; hinted handoff; read repair; anti-entropy repair; replace node + streaming.)*
10. Cassandra vs. DynamoDB vs. MongoDB: when do you pick each? *(Use §2.10 table: scale/always-on/known queries vs. flexible docs vs. managed serverless KV.)*
11. What is a lightweight transaction and when would you avoid it? *(Paxos CAS; slow, contention; avoid in hot paths.)*
12. What causes hot partitions and how do you fix them? *(Skewed keys, time-based keys; bucketing/salting; change key design.)*

**Data Modeling Scenarios**
13. Design tables for a **chat application** supporting: fetch recent messages in a conversation, list user's conversations by last activity, mark messages read. *(Messages by `(conversation_id, bucket)` clustered by time DESC; conversations by user clustered by last_activity; denormalize; careful with frequently-updated "last activity" (writes create new rows; consider delete+insert or separate table keyed by user with TTL/overwrites); read receipts as per-user partition or counters; bound partitions.)*
14. Design for **IoT telemetry**: 1M devices, 1 reading/10s, queries by device and time range, 90-day retention. *(Partition `(device_id, day)`, cluster by ts; TWCS with TTL=90d; limit partition size; downsampled rollups table; avoid queries across devices.)*
15. Model a **user activity feed** with "most recent 50 events" and per-day counts. *(Events by `(user_id, bucket)` DESC; counts via counter table or pre-aggregation pipeline; consider idempotency.)*
16. You need to query orders by `customer_id`, by `order_id`, and by `status` + date. How? *(Three query tables; status+date partitioned by `(status, day)` with bounded size; avoid secondary index on low-cardinality `status`; maintain via app writes or CDC.)*
17. Unique constraint on `email`. *(Table `users_by_email` with `INSERT ... IF NOT EXISTS` (LWT); handle failures/cleanup of partial states.)*

**Operations / Troubleshooting**
18. Read latency spikes and you see `TombstoneOverwhelmingException`. Diagnose and fix. *(Find tables via logs/`tablestats`; deletes/TTL/null writes; queue pattern; fix model, TWCS/time buckets, tune thresholds only as a stopgap, repair, compact.)*
19. A node was down 12 days (gc_grace=10d). What do you do when it returns? *(Don't just bring it back; it may resurrect deleted data. Remove/replace and rebootstrap, or repair carefully per guidance before it serves reads.)*
20. Cluster CPU fine but p99 read latency high. *(Large partitions, compaction backlog, GC pauses, too many SSTables per read, cross-DC consistency level, disk IO; check `tablehistograms`, pending compactions, driver token-awareness.)*
21. How do you add capacity safely? *(Add nodes one at a time (or per policy), watch streaming, throttle compaction, run `cleanup` afterwards, verify balance.)*
22. Multi-DC setup: reads in region B return stale data after writes in A. Why? *(Using `LOCAL_QUORUM` means cross-DC replication is async; use `EACH_QUORUM`/`QUORUM` for strong global consistency at latency cost, or accept eventual consistency / route by user region.)*
23. How would you migrate from a relational DB to Cassandra? *(List query patterns, redesign as query tables, dual-write/CDC, backfill via Spark/DSBulk, validate, cut over reads gradually.)*
24. Which metrics would you alert on? *(Dropped mutations, pending compactions, read/write latency percentiles, GC pause time, tombstones scanned, node down, disk usage, hints backlog, repair age.)*

---

# PART 3: OTHER SPECIALIZED DATABASES (Quick Interview Grid)

Interviewers often ask "which database would you use for X?" Know one-line strengths and weaknesses.

| Database | Type | Strengths | Watch-outs | Typical interview use case |
|---|---|---|---|---|
| **DynamoDB** | Managed KV/wide-column | Single-digit-ms at any scale, serverless, global tables, streams | Access-pattern-first design, hot partitions, limited querying (GSIs/LSIs), item size 400 KB | Shopping cart, session store, gaming leaderboards, high-scale serverless backends |
| **Redis** | In-memory KV/data structures | Microsecond latency, caching, pub/sub, sorted sets, rate limiting, locks | Memory cost, persistence trade-offs (RDB/AOF), clustering complexity, not a system of record by default | Cache, leaderboard, rate limiter, session store |
| **Elasticsearch / OpenSearch** | Search engine (inverted index) | Full-text search, relevance, log analytics, aggregations | Eventual consistency, not a primary store, reindexing and mapping changes, JVM tuning | Search bar, log analytics |
| **Neo4j / graph DBs** | Graph | Relationship traversal (friends-of-friends, fraud rings) | Poor for bulk analytics; scaling sharded graphs is hard | Recommendations, fraud detection, knowledge graphs |
| **ClickHouse / Redshift / BigQuery / Snowflake** | Columnar OLAP | Fast scans/aggregations over huge data | Poor for point updates/transactions; eventual loads | BI, analytics, event data |
| **Google Spanner / CockroachDB / YugabyteDB** | Distributed SQL (NewSQL) | Horizontal scale with ACID + SQL, global consistency | Latency of consensus, cost, complexity | Global financial/inventory systems needing strong consistency |
| **InfluxDB / TimescaleDB / Prometheus** | Time-series | Optimized ingest/downsampling/retention for metrics | Cardinality explosion, ad-hoc relational joins | Monitoring, IoT metrics |
| **Pinecone / pgvector / Atlas Vector Search / Milvus** | Vector | Similarity search for embeddings | Recall vs. latency trade-offs, index memory | RAG, semantic search, recommendations |
| **Kafka (not a DB, but asked about)** | Distributed log | Durable ordered event streams, replay | Not for random-access queries | Event sourcing, CDC pipelines |

**"Pick the database" framework (use this in interviews):**
1. **Access patterns:** point lookups, range scans, ad-hoc joins, full-text, graph traversals, aggregations?
2. **Consistency needs:** strict ACID, per-entity strong, eventual OK?
3. **Scale:** data size, QPS, read/write ratio, growth, geo-distribution?
4. **Latency and availability targets:** p99, RPO/RTO, multi-region active-active?
5. **Operational capacity:** managed vs. self-hosted, team skills, cost.
6. **Often the answer is polyglot persistence:** system of record + cache + search + analytics, with clear data-flow (CDC/events) between them.

**Example reasoning:** *"For an e-commerce platform: orders and payments in Aurora PostgreSQL (ACID, relational), product search in OpenSearch, sessions and cart cache in Redis, clickstream into Kafka → ClickHouse/Redshift for analytics. For a global high-write messaging feature with known query patterns, Cassandra or DynamoDB."*

---

# PART 4: MIXED SCENARIO QUESTIONS (System-Design Flavor)

1. **Ride-sharing location tracking** (drivers update location every 4s, millions of drivers): *Cassandra/DynamoDB for time-bucketed history, Redis (geo) for current positions; Aurora for trips/payments.*
2. **Banking ledger**: *Aurora/Postgres (ACID, constraints, audit); avoid eventually-consistent stores for balance mutation; use idempotency keys; replicate to analytics store.*
3. **Global social app with always-on writes in 3 regions**: *Cassandra multi-DC (`LOCAL_QUORUM`) or DynamoDB global tables; discuss conflict resolution (LWW), regional reads, and data residency.*
4. **Spiky B2B SaaS with small tenants**: *Aurora Serverless v2 or Postgres with tenant_id; RDS Proxy; discuss noisy neighbors.*
5. **Search-as-you-type + faceting on a catalog**: *OpenSearch as a read model fed by CDC from the primary store; avoid dual-writes without outbox/CDC.*
6. **Migration from a monolithic MySQL to Aurora, then selectively offloading hot tables to DynamoDB/Cassandra**: *Strangler pattern, CDC, dual reads/writes, validation, rollback strategy.*

---

# PART 5: INTERVIEW DAY TIPS

1. **Always anchor on access patterns and consistency requirements** before naming a database.
2. For Aurora, be able to **draw the storage architecture** (writer, readers, shared volume, 6 copies / 3 AZs, quorum) and explain failover and replica lag.
3. For Cassandra, be able to **trace a write and read** (commit log → memtable → SSTable; bloom filter → merge) and **model a table from queries**, including partition bucketing.
4. Quote **trade-offs and failure modes**, not just features (tombstones, hot partitions, replica lag, single-writer limits).
5. Say what you would **measure**: p99 latency, replica lag, pending compactions, partition size, connection counts.
6. If you haven't run it in production, say so, and describe how you'd validate (load test, game day, failover drill). Honesty plus a sound method beats bluffing.
7. Prepare 2–3 real stories: a scaling bottleneck, a failover/incident, a data-model redesign, each with measurable results.
