# Advanced Database Engineering

Built from your **DB Engineering** notes: storage, indexes, query plans, partitioning, concurrency, pooling, replication and security, rewritten as key notes plus interview questions. Where the original notes were wrong or out of date, the fix is marked **✏️ Correction**. Sections the notes left empty (sharding, Bloom filters, homomorphic encryption) are filled in and marked **➕ Added**. Examples are PostgreSQL unless stated otherwise.

## 1. Storage Fundamentals: Rows, Pages and the Heap

- Every row has an internal, system-maintained identifier. In **PostgreSQL** it's the **tuple ID (`ctid`)**: `(page number, slot in page)`. In **MySQL InnoDB**, rows live inside the primary key's B-tree, so the primary key *is* the row's identity.
- Databases never read a single row. They read **pages** (blocks): **8 KB in PostgreSQL, 16 KB in InnoDB**. If a page holds 3 rows, 1,001 rows need about 334 pages, and a full read costs about 334 page reads.
- The goal of most tuning is to **read fewer pages**. Reading a page is the expensive I/O; deserializing and filtering rows inside it is a smaller, but real, CPU cost.
- PostgreSQL's table storage is called the **heap**: an unordered collection of pages. Scanning it is expensive because it means visiting every page, which is why we build indexes.
- PostgreSQL relies on **both** its own buffer cache (`shared_buffers`) and the OS page cache, so a "disk read" is often served from memory.

**Q1 ⭐** Why does a database read whole pages instead of single rows?
> *Answer:* Storage is block-addressed, and a random I/O costs about the same whether you want 100 bytes or 8 KB. Reading whole pages amortizes that cost and enables caching. So the unit of cost is the **page**: the planner estimates and minimizes page reads, not row reads.

**Q2 ⭐⭐** What is a `ctid` in PostgreSQL, and why shouldn't an application store it?
> *Answer:* It's the tuple's physical location `(block, offset)`. It changes whenever the row is updated (MVCC writes a new tuple version) or the table is rewritten by `VACUUM FULL`/`CLUSTER`. It's useful for debugging and one-off dedup queries, but never as a stable key.

**Q3 ⭐⭐** A table has 10M rows of 200 bytes each. Roughly how many 8 KB pages is a full scan?
> *Answer:* About 40 rows fit in a page (8,192 / ~200, minus header overhead), so about 250k pages, or roughly 2 GB of reading. Saying this out loud shows you think in I/O, which is what makes index arguments convincing.

## 2. Indexes: Structure and Types

- An index is a **separate data structure** from the heap. It maps column values to row locations so the database can jump to the right pages instead of scanning everything.
- Most indexes are **B-trees** (balanced, sorted, good for `=`, ranges, `ORDER BY`). Others: **Hash** (equality only), **GIN** (arrays, JSONB, full-text), **GiST/SP-GiST** (geometric, ranges), **BRIN** (block-range summaries for huge, naturally ordered tables like time-series), and **LSM-trees** in write-optimized engines (RocksDB, Cassandra).
- Indexes live on disk too, so reading an index costs I/O. **Smaller indexes fit in memory** and are faster.
- **Clustered index / index-organized table:** the table *is* the index, with rows stored in key order (InnoDB primary key, SQL Server clustered index, Oracle IOT).
- **PostgreSQL has no clustered indexes**: every index, including the primary key, is a secondary index pointing to heap `ctid`s. (`CLUSTER` reorders the heap once but doesn't maintain it.)
- In **InnoDB**, secondary indexes store the **primary key value**, not a physical pointer. So a secondary lookup is index → PK → clustered index, and a wide PK makes every secondary index bigger.

> **✏️ Correction:** the notes listed "BrainIndexes". The type is **BRIN** (Block Range INdex). The notes also said Postgres indexes point to a "row_id". They point to the tuple's physical location (`ctid`). And "primary key is usually a clustered index" is true for InnoDB and SQL Server, but **never** for PostgreSQL.

**Q4 ⭐⭐** Clustered vs. non-clustered (secondary) index: what's the difference, and what does it mean for InnoDB secondary indexes?
> *Answer:* A clustered index stores the rows themselves in key order (one per table). A secondary index stores key → row reference. In InnoDB that reference is the primary key, so secondary lookups do a second B-tree descent, and a large primary key (like a UUID string) bloats every secondary index. Prefer compact, ideally increasing, primary keys in InnoDB.

**Q5 ⭐⭐** When would you choose BRIN over B-tree?
> *Answer:* For very large tables where the column correlates with physical order, like `created_at` on an append-only events table. A BRIN index stores min/max per block range, so it's tiny (kilobytes instead of gigabytes) and great for range scans. It's useless when the values are randomly scattered across pages.

**Q6 ⭐⭐** Why is a random UUIDv4 primary key a performance problem in InnoDB, and less so in PostgreSQL?
> *Answer:* InnoDB keeps rows ordered by primary key, so random keys cause inserts all over the B-tree: page splits, fragmentation and poor cache locality. PostgreSQL appends to the heap regardless, so only the PK index suffers from random inserts. UUIDv7 or other time-ordered IDs fix this in both.

## 3. How the Planner Chooses a Scan

Example table `grades(id PK, name, g)` with an index on `g`.

| Scan | What it does | Typical trigger |
|---|---|---|
| **Index Scan** | Walk the index, then fetch each matching heap tuple | Few matching rows: `WHERE id = 10` with other columns selected |
| **Index Only Scan** | Answer entirely from the index, no heap visit (if the visibility map says pages are all-visible) | All selected columns are in the index: `SELECT id FROM grades WHERE id = 10` |
| **Seq Scan** | Read every heap page (possibly with parallel workers) | No usable index, or a large fraction of rows match (`WHERE id > 100` on 5M rows) |
| **Bitmap Index Scan → Bitmap Heap Scan** | Build an in-memory bitmap of matching pages from the index, then read those pages **in physical order**, with a "recheck" | Medium selectivity: `WHERE g > 95` |
| **BitmapAnd / BitmapOr** | Combine bitmaps from two indexes | `WHERE g > 95 AND id < 100` (And) or `... OR ...` (Or) |

- The planner is **cost-based**: it estimates how many rows match (selectivity) from **table statistics**, and picks the cheapest plan. Even with a primary key, `WHERE id > 100` on 5M rows will choose a Seq Scan, because random index lookups for most of the table cost more than reading it sequentially.
- A bitmap scan sits between the two: it avoids revisiting the same page twice and turns random I/O into ordered I/O.
- `LIMIT` changes the math. `WHERE a = 71 LIMIT 20` often flips from a bitmap scan to a plain index scan, because the planner can stop after 20 rows.

> **✏️ Correction:** the notes said `... WHERE a > 71 OR b < 101` does a "Bitmap AND Scan". With an **OR** it's a **BitmapOr**: union the bitmaps, then do a single Bitmap Heap Scan.

**Statistics matter.** If you load 3M rows after the planner last saw 3 rows, it may still believe the table is tiny and choose terribly. Run `ANALYZE table` after bulk loads (Oracle: `DBMS_STATS.GATHER_SCHEMA_STATS`); autovacuum normally does this eventually.

**Q7 ⭐⭐** Why might PostgreSQL ignore an index on the primary key and do a sequential scan?
> *Answer:* Because the predicate matches a large share of the table (low selectivity), so many random index-plus-heap lookups would cost more than one sequential pass. Other causes: stale statistics, a function applied to the column (`WHERE lower(email) = ...`), a type mismatch, or a tiny table.

**Q8 ⭐⭐** Explain a Bitmap Heap Scan and why its plan shows a "Recheck Cond".
> *Answer:* The bitmap index scan marks which pages (and, if memory allows, which tuples) match. The heap scan then visits those pages in physical order. If the bitmap grew too big for `work_mem`, it becomes **lossy**, tracking pages but not tuples, so every row on those pages must be rechecked against the condition.

**Q9 ⭐⭐⭐** A query was fast yesterday and slow today after a nightly bulk load. Nothing changed in the code. What happened, and how do you fix it?
> *Answer:* Most likely stale statistics leading to a plan change: estimates are off, so the planner picks a nested loop or a seq scan. Compare `EXPLAIN (ANALYZE, BUFFERS)` estimated vs. actual rows. Fix with `ANALYZE` after loads, raise the column's statistics target if the data is skewed, and consider extended statistics for correlated columns.

**Q10 ⭐⭐** Index Scan vs. Index Only Scan: what does the second need to be possible?
> *Answer:* Every column the query needs must be in the index (as a key or `INCLUDE` column). In PostgreSQL the heap pages must also be marked all-visible in the visibility map, which `VACUUM` maintains. Otherwise it still visits the heap to check row visibility.

## 4. Covering Indexes and `INCLUDE`

Query on 5M rows: `SELECT id, g FROM grades WHERE g > 80 AND g < 95 ORDER BY g DESC;`

With an index only on `g`, every match still needs a heap visit to get `id`, which is slow. Fix:

```sql
CREATE INDEX g_idx ON grades (g) INCLUDE (id);
```

- `INCLUDE` columns are stored **only in the leaf pages**, not in the tree's internal nodes, and are **not sorted**. They make the index *covering* (Index Only Scan) without making the tree bigger to navigate.
- Use `INCLUDE` for columns that are only **selected**. Columns used in `WHERE`, `JOIN`, `GROUP BY` or `ORDER BY` belong in the **key**.
- PostgreSQL 11+, SQL Server and others support it. MySQL doesn't, so there you get the same effect by appending columns to the key.

**Q11 ⭐⭐** `INCLUDE (id)` vs. a composite key `(g, id)`: what's the difference?
> *Answer:* `(g, id)` sorts by `g`, then `id`, and can serve predicates and ordering on both. `(g) INCLUDE (id)` only sorts by `g`; `id` is carried in the leaves for covering. The INCLUDE version keeps internal pages smaller and can be used with `UNIQUE (g)` without making `id` part of the uniqueness rule.

**Q12 ⭐** What's `VACUUM VERBOSE grades;` for?
> *Answer:* `VACUUM` reclaims space from dead tuples left by updates and deletes (MVCC), updates the visibility map (which enables Index Only Scans) and prevents transaction-ID wraparound. `VERBOSE` prints what it did per table and index. `VACUUM ANALYZE` also refreshes statistics.

## 5. Composite Indexes and the Leftmost-Prefix Rule

Table `test(a, b, c)`, 1M rows. Results from the notes' experiments:

| Indexes | Query | Plan |
|---|---|---|
| none | `SELECT c FROM test WHERE a = 71` | Parallel Seq Scan |
| `(a)`, `(b)` | `... WHERE a = 71` | Bitmap Index Scan on `a`, then Bitmap Heap Scan |
| `(a)`, `(b)` | `... WHERE a = 71 LIMIT 20` | Index Scan (no bitmap overhead for 20 rows) |
| `(a)`, `(b)` | `... WHERE a > 71 AND b < 101` | BitmapAnd of both, then Bitmap Heap Scan |
| `(a)`, `(b)` | `... WHERE a > 71 OR b < 101` | **BitmapOr** of both, then Bitmap Heap Scan |
| `(a, b)` | `... WHERE a = 71` | Uses `(a, b)`, because `a` is the leftmost column |
| `(a, b)` | `... WHERE b = 71` | Seq Scan: `b` alone isn't a leftmost prefix |
| `(a, b)` | `... WHERE a = 55 AND b = 75` | Index Scan on `(a, b)` |
| `(a, b)` | `... WHERE a = 55 OR b = 75` | Seq Scan, until you add an index on `(b)`: then BitmapOr of `(a, b)` and `(b)` |

- **Leftmost prefix:** a B-tree on `(a, b, c)` can seek on `a`, on `a + b`, or on `a + b + c`. It can't seek on `b` or `c` alone. (PostgreSQL 18 and Oracle can sometimes *skip-scan*, but don't rely on it in interviews.)
- **Equality columns first, range column last.** With `(a, b)`, `WHERE a = 1 AND b > 5` seeks perfectly, but `WHERE a > 1 AND b = 5` can only seek on `a`.
- **Database hints:** PostgreSQL has no built-in hints (the `pg_hint_plan` extension adds comment-based hints). Oracle, MySQL and SQL Server support them. Prefer fixing statistics and indexes over forcing plans.

**Q13 ⭐⭐** You have an index on `(a, b, c)`. Which of these can seek with it: `a = 1`; `b = 2`; `a = 1 AND c = 3`; `a = 1 AND b > 5 AND c = 3`?
> *Answer:* `a = 1`: yes. `b = 2`: no (leftmost column missing). `a = 1 AND c = 3`: seeks on `a`, then filters `c` within that range. `a = 1 AND b > 5 AND c = 3`: seeks on `a` and the range of `b`; `c` is a filter, because a range stops further seeking.

**Q14 ⭐⭐** Why might `WHERE a = 55 OR b = 75` ignore a composite index on `(a, b)`, and how do you fix it?
> *Answer:* The OR's right side (`b = 75`) can't use `(a, b)`, so finding all matches would need a full scan anyway. Add an index on `(b)` so the planner can BitmapOr two index scans, or rewrite it as `UNION` of two indexed queries.

**Q15 ⭐⭐⭐** How do you decide column order in a composite index?
> *Answer:* Start from the queries. Put equality-filtered columns first, then the range or sort column, and add selected columns as `INCLUDE` for covering. Among equality columns, the most selective one first is a common tiebreaker, but matching the most important query shapes matters more. Confirm with `EXPLAIN`, and remember each index costs writes and memory.

## 6. Creating Indexes in Production

```sql
CREATE INDEX CONCURRENTLY g_idx ON grades (g);
```

- A normal `CREATE INDEX` takes a lock that **blocks writes** (`INSERT`/`UPDATE`/`DELETE`) for the whole build. `CONCURRENTLY` allows writes during the build.
- Costs: it scans the table **twice** and waits for existing transactions to finish, so it's slower and uses more CPU, I/O and memory. It **can't run inside a transaction block**.
- It **can fail**, for example when a unique index hits a duplicate inserted mid-build. It then leaves an **INVALID** index behind that still slows writes. Find it in `pg_index` (`indisvalid = false`), drop it and retry.
- MySQL InnoDB has online DDL (`ALGORITHM=INPLACE, LOCK=NONE`), and tools like gh-ost or pt-online-schema-change for the hard cases.

**Q16 ⭐⭐** What happens if `CREATE INDEX CONCURRENTLY` fails halfway?
> *Answer:* It leaves an invalid index. Queries don't use it, but every write still maintains it. Detect it with `SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid`, drop it (`DROP INDEX CONCURRENTLY`) and rebuild. For uniqueness failures, clean up the duplicates first.

## 7. Row-Oriented vs. Column-Oriented Storage

| | Row store | Column store |
|---|---|---|
| Layout | All columns of a row together | All values of a column together (plus a row position) |
| Best for | **OLTP**: point reads and writes of whole rows | **OLAP**: scans and aggregations over few columns |
| `SELECT *` / multi-column reads | Efficient | Expensive (reassembling many columns) |
| `SUM(salary)` over 100M rows | Reads every page | Reads one column, often compressed 5–10× |
| Writes and updates | Cheap | Expensive (often batched or append-only) |
| Compression | Modest | Excellent (similar values sit together) |
| Examples | PostgreSQL, MySQL, Oracle | ClickHouse, Redshift, BigQuery, Snowflake, Parquet files |

Many systems are hybrid. SQL Server has columnstore indexes, Oracle has an in-memory column store, and the PostgreSQL ecosystem has Citus columnar and Hydra.

> **✏️ Correction:** the notes said column stores "don't perform well with WHERE clauses". In fact they filter very well, using min/max zone maps per block, sorting keys and vectorized execution. What they're bad at is fetching **many columns of a few specific rows**, and frequent single-row updates.

**Q17 ⭐⭐** Your analytics queries are slowing down the OLTP database. What do you do?
> *Answer:* Move analytics off the primary. Short term, use a read replica. Properly, stream changes (CDC, e.g. Debezium → Kafka) into a columnar warehouse (ClickHouse, Redshift, BigQuery), or use a managed zero-ETL feature. That separates workloads, and the column store makes the aggregations 10–100× cheaper.

## 8. Working With a Billion-Row Table

Options, roughly in order:

1. **Index well.** Even on 1B rows, a B-tree is only about 4–5 levels deep, so point lookups stay fast.
2. **Partition** the table so queries touch one slice (same server). See §9.
3. **Shard** it across servers when one machine can't hold the data or the write rate. See §10.
4. **Process it in parallel** (parallel query, or MapReduce/Spark-style batch jobs) for full-table analytics.
5. **Reduce the data:** archive old rows, pre-aggregate rollups, or model to avoid row explosion (sometimes a JSON or array column instead of N child rows, at the cost of harder querying).

**Q18 ⭐⭐⭐** A table will reach 1B rows. Walk through how you'd keep queries fast.
> *Answer:* First, list the access patterns. Make sure the hot queries are index-driven and covered. Partition by the dominant filter (usually time), so queries prune to recent partitions and old data can be archived or detached cheaply. Add read replicas for read scale. Shard only when a single node's storage, write throughput or failure domain becomes the limit, and pick the shard key from the access pattern. Move analytics to a column store.

## 9. Partitioning

Partitioning splits one logical table into smaller physical tables **on the same server**.

- **Horizontal partitioning** splits rows, e.g. by date or region. This is what `PARTITION BY` does.
- **Vertical partitioning** splits columns: rarely used or large columns (blobs, long text) move to a separate table, and possibly slower storage, joined 1:1 by key. Hot rows get narrower, so more fit per page.

Partition types: **Range** (dates, ID ranges), **List** (discrete values: state, country), **Hash** (spread evenly by `hash(key) % N`).

```sql
CREATE TABLE grade_parts (
  id SERIAL NOT NULL,
  g  INT    NOT NULL
) PARTITION BY RANGE (g);

CREATE TABLE g0035  (LIKE grade_parts INCLUDING INDEXES);
CREATE TABLE g3560  (LIKE grade_parts INCLUDING INDEXES);
CREATE TABLE g6080  (LIKE grade_parts INCLUDING INDEXES);
CREATE TABLE g80100 (LIKE grade_parts INCLUDING INDEXES);

ALTER TABLE grade_parts ATTACH PARTITION g0035  FOR VALUES FROM (0)  TO (35);
ALTER TABLE grade_parts ATTACH PARTITION g3560  FOR VALUES FROM (35) TO (60);
ALTER TABLE grade_parts ATTACH PARTITION g6080  FOR VALUES FROM (60) TO (80);
ALTER TABLE grade_parts ATTACH PARTITION g80100 FOR VALUES FROM (80) TO (101);

CREATE INDEX ON grade_parts (g);   -- creates a matching index on every partition
SELECT * FROM grade_parts WHERE g = 45;   -- touches only g3560
```

> **✏️ Correction:** (1) The setting is **`enable_partition_pruning`** (on by default): `SHOW enable_partition_pruning;`. There is no `set_enable_pruning`. (2) Ranges are **inclusive at the lower bound and exclusive at the upper bound**, so `FROM (0) TO (35)` holds 0–34, and the last range needs `TO (101)` to include 100. (3) The notes created `g6080` twice; the 80–100 partition needs its own name. (4) Attaching doesn't "copy" rows. The partition table already holds its rows, which Postgres validates against the range. New inserts into the parent are routed automatically. (5) Pruning works on the **partition key** (`g`), not `id`.

**Vertical partitioning example:**

```sql
-- Before: users(id, name, email, last_login, bio TEXT, avatar BYTEA)
CREATE TABLE users         (id BIGINT PRIMARY KEY, name TEXT, email TEXT, last_login TIMESTAMPTZ);
CREATE TABLE user_profiles (user_id BIGINT PRIMARY KEY REFERENCES users(id), bio TEXT, avatar BYTEA);
```

Login checks now read narrow `users` rows. The profile page joins `user_profiles` only when it needs it.

**Pros:** queries touch one partition (pruning); bulk loads into one partition; archiving with `DETACH PARTITION` + drop instead of a giant `DELETE`.
**Cons:** updates that change the partition key move rows (slower, and can conflict); queries without the partition key scan **all** partitions; unique constraints must include the partition key; too many partitions slow down planning; schema changes must apply everywhere (Postgres propagates most DDL from the parent).

**Q19 ⭐⭐** Partitioning vs. sharding vs. replication: explain the difference in one breath each.
> *Answer:* **Partitioning** splits a table into pieces on one server, for manageability and pruning. **Sharding** spreads pieces across servers, to scale storage and writes horizontally. **Replication** copies the same data to several servers, for availability and read scaling. They're often combined: each shard is replicated, and each shard's tables are partitioned.

**Q20 ⭐⭐** Why must a unique constraint on a partitioned table include the partition key?
> *Answer:* Each partition has its own index, so the database can only enforce uniqueness within a partition. If the key includes the partition column, any two equal keys are guaranteed to be in the same partition, so local checks are enough. Otherwise you'd need a global index (not supported in Postgres) or an application-level check.

**Q21 ⭐⭐⭐** Design partitioning for a 500M-row `events` table queried mostly by recent date ranges, with 13-month retention.
> *Answer:* Range-partition by month on `created_at`, and create future partitions ahead of time (pg_partman or a cron job). Index `(user_id, created_at)` per partition. Retention becomes `DETACH` + `DROP` of the oldest month, which is instant compared with a huge `DELETE` that bloats the table. Make sure queries always filter on `created_at` so pruning applies. Watch for a default partition catching bad data, and keep the partition count reasonable (dozens, not thousands).

## 10. Sharding ➕ Added

Your notes had this heading but no content.

- **What:** split data across multiple database servers by a **shard key**. Each shard is a full database (usually replicated) holding a subset of rows.
- **Routing:** the application, a proxy (Vitess, Citus coordinator, ProxySQL) or a lookup service maps key → shard.
- **Strategies:** **range** (simple, but hot spots on the newest range), **hash / consistent hashing** (even spread, adding nodes moves only ~1/N of the keys, but range queries scatter) and **directory/lookup** (flexible, but the directory is an extra dependency).
- **Choosing the key:** high cardinality, even distribution, and present in almost every query. Tenant ID for SaaS, user ID for social apps.
- **Costs:** cross-shard joins and transactions (sagas or two-phase commit), global unique IDs (Snowflake IDs, UUIDv7), rebalancing, hot shards (celebrity accounts), and harder backups and schema changes.
- **Before sharding:** vertical scaling, read replicas, caching, partitioning, archiving. Shard last.

**Q22 ⭐⭐⭐** How do you pick a shard key, and what goes wrong with a bad one?
> *Answer:* Pick one that is in nearly every query, spreads data and traffic evenly, and keeps related data together (e.g. `tenant_id`). Bad keys cause hot shards (a timestamp key sends all writes to the newest shard; a low-cardinality key like `country` gives a few huge shards) or scatter-gather queries that hit every shard. Changing a shard key later means a painful data migration, so this decision deserves time up front.

**Q23 ⭐⭐** How do you generate unique IDs across shards?
> *Answer:* Avoid per-shard auto-increment. Options: UUIDv7 (time-ordered, no coordination), Snowflake-style 64-bit IDs (timestamp + machine ID + sequence), or ID ranges handed out by a central service. Time-ordered IDs keep B-tree inserts local and roughly sortable.

## 11. Bloom Filters ➕ Added

Your notes had this heading but no content.

- A **Bloom filter** is a compact bit array plus *k* hash functions that answers "is X in the set?" with **"definitely not"** or **"probably yes"**. False positives are possible; false negatives are not.
- Insert: set the *k* hashed bit positions to 1. Query: if any of the *k* bits is 0, X was never added.
- Size: about **10 bits per element gives about 1% false positives**. You can't delete from a standard Bloom filter; counting Bloom filters allow it.
- **Where databases use them:** LSM-tree stores (Cassandra, RocksDB, HBase) keep one per SSTable to skip files that can't contain a key, which saves disk reads on lookups. PostgreSQL has a `bloom` index extension for equality on many columns. Other uses: caches (avoid lookups for keys that don't exist), "username taken?" checks, and web crawlers (already visited?).

**Q24 ⭐⭐** Why does Cassandra keep a Bloom filter per SSTable?
> *Answer:* A read might have to check many SSTables. The Bloom filter lets it skip, in memory, every SSTable that definitely doesn't contain the partition key, so disk reads go only to likely candidates. Lowering `bloom_filter_fp_chance` trades memory for fewer wasted reads.

## 12. Concurrency Control: Locks and Deadlocks

- **Shared (S) lock:** many transactions can hold it at the same time to **read**. It blocks others from taking an exclusive lock, so the row can't be modified while it's held. (SQL: `SELECT ... FOR SHARE`.)
- **Exclusive (X) lock:** one holder only, for **writes**. It blocks other shared and exclusive locks on that row. `UPDATE`/`DELETE` take it implicitly; `SELECT ... FOR UPDATE` takes it explicitly.
- **MVCC (PostgreSQL, Oracle, InnoDB):** plain `SELECT`s read a snapshot and **don't take row locks**, so readers don't block writers and writers don't block readers. Locks only conflict between writers and locking reads.

> **✏️ Correction:** the notes said a shared lock means the row "cannot be read or written". A shared lock **allows** reads and only blocks writes. The notes also said an exclusive lock blocks reads. Under MVCC, an exclusive row lock blocks other **writers and locking reads** (`FOR UPDATE`/`FOR SHARE`), but plain `SELECT`s still read the last committed version.

**Deadlock walkthrough** (table `test(id PRIMARY KEY)`):

| Step | Transaction 1 | Transaction 2 |
|---|---|---|
| 1 | `BEGIN;` | |
| 2 | | `BEGIN;` |
| 3 | | `INSERT INTO test VALUES (20);` |
| 4 | `INSERT INTO test VALUES (21);` | |
| 5 | `INSERT INTO test VALUES (20);` **waits** (T2 may still roll back, so 20 isn't a duplicate yet) | |
| 6 | | `INSERT INTO test VALUES (21);` **deadlock**: T2 waits on T1, and T1 waits on T2 |

The database detects the cycle (Postgres checks after `deadlock_timeout`, 1 s by default) and aborts **one** transaction, usually the one that closed the cycle, with `ERROR: deadlock detected`. The other proceeds.

**Q25 ⭐⭐** How do you prevent deadlocks in application code?
> *Answer:* Acquire locks in a **consistent order** (e.g. always lock rows by ascending ID), keep transactions short, avoid user interaction or network calls inside a transaction, lock what you need up front (`SELECT ... FOR UPDATE ORDER BY id`), and **retry** on deadlock errors, since some deadlocks can't be avoided.

**Q26 ⭐⭐** Why did step 5 wait instead of failing immediately with a duplicate-key error?
> *Answer:* Because T2's insert of 20 isn't committed. If T2 rolls back, T1's insert is valid. So T1 waits on T2's lock on that key to learn the outcome: a duplicate error if T2 commits, success if it rolls back.

## 13. The Double-Booking Problem

Two instances of a booking service run this at the same time for seat 21:

```sql
SELECT * FROM booking WHERE seat = 21;               -- both see is_booked = false
UPDATE booking SET is_booked = true, user_id = ? WHERE seat = 21;   -- both succeed
```

Both users get a confirmation. This is a classic **race condition** (a lost update / write skew).

**Fix 1: pessimistic lock.** Lock the row while deciding:

```sql
BEGIN;
SELECT * FROM booking WHERE seat = 21 FOR UPDATE;    -- second caller waits here
-- check is_booked in the application
UPDATE booking SET is_booked = true, user_id = ? WHERE seat = 21;
COMMIT;
```

The lock is released at **COMMIT or ROLLBACK**. If the application crashes or its connection drops, the transaction aborts and the lock is freed. The real danger is a transaction left open (e.g. "idle in transaction"), which holds the lock indefinitely.

> **✏️ Correction:** the notes said Postgres has no lock timeout. PostgreSQL offers `FOR UPDATE NOWAIT` (fail immediately), `FOR UPDATE SKIP LOCKED` (skip locked rows, great for "give me *any* free seat" and job queues), `SET lock_timeout = '2s'` (give up waiting) and `idle_in_transaction_session_timeout` (kill abandoned transactions). Oracle's equivalent is `FOR UPDATE WAIT n`.

**Fix 2: conditional (atomic) update.** No separate read:

```sql
UPDATE booking SET is_booked = true, user_id = ?
WHERE seat = 21 AND is_booked = false;
-- 1 row affected → you got the seat; 0 rows → someone else did
```

This is usually the **best** answer: one statement, atomic, no explicit lock held across round trips. The second updater blocks on the row lock, then **re-checks the condition against the committed row** and updates 0 rows. This works in PostgreSQL and MySQL InnoDB under their default isolation levels, because `UPDATE`s read the latest committed row version. Always check the affected row count.

> **✏️ Correction:** the notes said this doesn't work in InnoDB because it "reads a cached value". InnoDB `UPDATE`s use **locking (current) reads**, not the transaction's snapshot, so the conditional update is safe there too. What *can* go wrong in any engine is doing a plain `SELECT`, deciding in the application, and then updating **without** the condition. That's the original bug.

**Other fixes:** a unique constraint (e.g. on `(show_id, seat)` in a `bookings` table, so the second insert fails), **optimistic locking** with a `version` column (`UPDATE ... WHERE id = ? AND version = ?`), or `SERIALIZABLE` isolation with retries.

**Q27 ⭐⭐⭐** Compare pessimistic locking, optimistic locking and conditional updates for seat booking.
> *Answer:* **Pessimistic** (`FOR UPDATE`) is simple and correct, but holds locks across round trips and can queue users under contention. **Optimistic** (version column) takes no locks while reading, detects conflicts at write time and retries; it's best when conflicts are rare. A **conditional update** (`WHERE is_booked = false`) is a single atomic statement and ideal for "claim if free". For high contention, such as a hot concert, add `SKIP LOCKED` to hand out *any* free seat, or a unique constraint as the final safety net.

**Q28 ⭐⭐** What does `SKIP LOCKED` do, and where is it useful?
> *Answer:* It makes `SELECT ... FOR UPDATE` skip rows that other transactions have locked instead of waiting. It's ideal for **job queues** (each worker grabs a different pending job) and "assign any available seat or driver" problems, with no contention or deadlocks between workers.

## 14. Connection Pooling

Opening a database connection is expensive: a TCP (and TLS) handshake, authentication, and in PostgreSQL **a whole new backend process** using several MB of memory. Opening and closing one per request wastes time and can exhaust `max_connections`.

```text
config = {
  host, port: 5432, user, password,
  max: 20,                 // pool size
  idleTimeoutMillis: 0,    // 0 = never close idle connections
  connectionTimeoutMillis: 2000
}
conn = pool.acquire()  ->  run query  ->  pool.release(conn)   // not close()
```

- Pool size: more isn't better. A common starting point is about **(CPU cores × 2) + effective disk spindles** per database, then measure. Too many connections cause contention, context switching and memory pressure.
- Many app instances × pool size can exceed `max_connections`. A server-side pooler (**PgBouncer** in transaction mode, RDS Proxy) multiplexes thousands of client connections onto a few server connections.
- Serverless (Lambda) is the classic case where you need RDS Proxy or PgBouncer.

**Q29 ⭐⭐** Your service scales to 50 pods with a pool of 20 each, and Postgres starts rejecting connections. Why, and what's the fix?
> *Answer:* 50 × 20 = 1,000 connections, above `max_connections` (often 100–500), and each Postgres connection is a process. Fixes: smaller per-pod pools, and a central **PgBouncer** in transaction-pooling mode, which maps many client connections to a small server pool. Also look for leaked connections and long transactions.

**Q30 ⭐⭐** What breaks when you put PgBouncer in transaction-pooling mode?
> *Answer:* Anything that relies on session state across transactions: session-level prepared statements (older drivers), `SET` without `LOCAL`, advisory session locks, `LISTEN/NOTIFY` and temporary tables. Use transaction-scoped equivalents, or a session-mode pool for those clients. (PgBouncer 1.21+ supports protocol-level prepared statements.)

## 15. Replication

- **Leader–follower (primary–standby):** one node accepts writes and DDL; followers apply its change stream (Postgres WAL streaming, MySQL binlog). It's simple, with no write conflicts. Followers serve reads and are promoted on failover.
- **Multi-leader:** several nodes accept writes (e.g. one per region), so **conflicts must be resolved** (last-writer-wins, CRDTs, application logic). It's complex; use it only when you need local writes in many regions.
- **Leaderless** (Dynamo-style: Cassandra, DynamoDB): clients write to and read from N replicas with quorums (`R + W > N` for read-your-writes).
- **Synchronous vs. asynchronous:** sync means the commit waits for a replica (no data loss on failover, higher latency). Async means fast commits, but **replication lag** and possible loss of the last few transactions on failover. A common compromise is one sync standby plus the rest async.

> **✏️ Correction:** the notes listed "one or more backup nodes" under multi-master too. In multi-leader setups the *leaders* replicate to each other, with optional extra read replicas. The Docker command in the notes also maps port 5433:5433, but Postgres listens on 5432 inside the container, so use `-p 5433:5432`. Replication also needs `wal_level`, a replication user, `primary_conninfo` and a base backup (`pg_basebackup`), not just a second container.

**Q31 ⭐⭐** A user updates their profile, refreshes, and sees old data. Why, and how do you fix it?
> *Answer:* The write went to the primary and the read hit a lagging replica. Fixes: read-your-writes routing (send a user's reads to the primary for a few seconds after they write, or track the commit LSN and wait for the replica to catch up), sticky sessions, or synchronous replication for the critical path.

**Q32 ⭐⭐⭐** Sync vs. async replication: what are you trading?
> *Answer:* Durability and consistency vs. latency and availability. Sync replication adds a network round trip to every commit, and can stall writes if the standby is down (unless you have several standbys, with "any 1 of N"). Async replication is fast, but failover can lose recently committed transactions (a non-zero RPO). Many systems run quorum-sync within a region and async across regions.

## 16. Database Security

**TLS (encryption in transit).** In `postgresql.conf` set `ssl = on`, `ssl_cert_file` and `ssl_key_file`. For a test certificate:

```bash
openssl req -x509 -newkey rsa:4096 -nodes -keyout server.key -out server.crt -days 365 -subj "/CN=localhost"
chmod 600 server.key    # Postgres refuses a world-readable key
```

Enforce TLS with `hostssl` lines in `pg_hba.conf`, and have clients use `sslmode=verify-full` so they also verify the server's identity (`require` encrypts but doesn't protect against a man-in-the-middle).

**Authentication flow (PostgreSQL):** the client connects and sends a startup message (user, database, encoding). The server replies with an authentication request. The client proves it knows the password **without sending it in plain text**, and then the server sends `AuthenticationOk` and the session starts. You can inspect this with Wireshark.

> **✏️ Correction:** the notes describe **MD5**. Since PostgreSQL 14 the default is **SCRAM-SHA-256** (`password_encryption = scram-sha-256`), a salted challenge–response that also lets the client verify the server. MD5 is deprecated. MongoDB also defaults to **SCRAM-SHA-256** (SCRAM-SHA-1 is legacy).

**Authorization:** least privilege. Use separate roles for the app, migrations and read-only analytics, `GRANT` only what's needed, consider row-level security for multi-tenant tables, and never let the application connect as a superuser.

**Homomorphic encryption ➕ Added.** Your notes had this heading but no content.

Homomorphic encryption lets you **compute on encrypted data without decrypting it**: the server adds or multiplies ciphertexts, and only the key holder can decrypt the result. *Partially* homomorphic schemes support one operation (Paillier: addition). *Fully* homomorphic encryption (FHE) supports arbitrary computation, but is still 1,000×+ slower, so it's used for niche privacy-preserving analytics, not general databases. Practical alternatives in databases: encryption at rest (TDE / disk encryption), column-level encryption, and client-side "Always Encrypted" / Queryable Encryption, which allows equality or range queries on encrypted fields.

**Q33 ⭐⭐** How does SCRAM authentication avoid sending the password over the network?
> *Answer:* The server stores a salted, iterated hash. During login, the client and server exchange nonces, and the client sends a proof derived from the password, the salt and both nonces. The server verifies it with its stored key, and also proves its own identity back. A sniffer sees no reusable password or hash, and the nonces prevent replay.

**Q34 ⭐⭐⭐** What is homomorphic encryption, and why isn't every database using it?
> *Answer:* It's encryption that supports computation on ciphertexts, so an untrusted server can aggregate data it can't read. Fully homomorphic schemes are orders of magnitude slower and produce huge ciphertexts, and indexing or comparison on encrypted data is very limited. Production databases instead combine TLS, encryption at rest, key management (KMS) and, where needed, client-side field encryption with limited queryability.

## 17. Hands-On Lab: PostgreSQL + pgAdmin With Docker

```bash
docker network create pgnet

docker run -d --name pg --network pgnet -p 5432:5432 \
  -e POSTGRES_PASSWORD=postgres postgres

docker run -d --name pgadmin --network pgnet -p 5555:80 \
  -e PGADMIN_DEFAULT_EMAIL=you@example.com \
  -e PGADMIN_DEFAULT_PASSWORD=password dpage/pgadmin4
```

Open <http://localhost:5555>, log in, and register a server with host **`pg`** (the container name on the shared network), port 5432, user `postgres`.

> **✏️ Correction:** the notes' `docker run --name pg -p 5432:5432 postgres` won't start: the official image **requires `POSTGRES_PASSWORD`** (or `POSTGRES_HOST_AUTH_METHOD`). pgAdmin also needs a **valid email** for `PGADMIN_DEFAULT_EMAIL`. Postgres and pgAdmin are separate things: Postgres is the database server, pgAdmin a web UI that connects to it. Inside the pgAdmin container, `localhost` means pgAdmin itself, hence the shared network.

**Lab ideas from the notes:**

1. Create `grades` with 5M rows, and run `EXPLAIN (ANALYZE, BUFFERS)` on the §3 queries to watch Index, Bitmap and Seq Scans appear.
2. Recreate the §5 composite-index experiments on `test(a, b, c)`.
3. Build `grade_parts` (§9), insert data, then try `ALTER TABLE grade_parts ADD COLUMN ...` and see it apply to every partition.
4. Reproduce the §12 deadlock in two `psql` sessions.
5. Reproduce double-booking (§13) with two sessions, then fix it with a conditional update.
