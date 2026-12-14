# MongoDB Interview Practice Questions (Mid-Level, 3–8 Years)

How to use this file:
- Pair with `mongodb_refresher.md`.
- Attempt each question **before** reading the hint. Write the query/pipeline in `mongosh`, then test on a small seeded dataset, including edge cases (missing fields, empty arrays, ties, duplicates).
- Timebox: ~10 min for Section A, ~15 min for B, ~20 min for C/D.
- Difficulty: ⭐ warm-up · ⭐⭐ standard · ⭐⭐⭐ hard/senior-leaning.
- Hints describe **what a strong answer covers**, not the full answer.

---

## Practice Dataset (Collections)

```js
customers: { _id, name, email, country, signupDate, tier, address: { city, zip }, tags: [String] }
products:  { _id, name, category, price: Decimal128, attrs: { ... }, stock, ratings: [Number] }
orders:    { _id, customerId, status, createdAt, total,
             items: [ { sku, name, qty, price, category } ],
             shipping: { city, method } }
events:    { _id, userId, type, ts, meta: { ... } }          // high volume
reviews:   { _id, productId, userId, rating, text, createdAt }
employees: { _id, name, managerId, dept, salary, hireDate }
```

Seed with a few hundred documents using a script. Include orders with empty `items`, customers with no orders, and products with missing `category`.

---

## Section A: CRUD and Query Fundamentals

**A1 ⭐** Find customers from "India" who signed up in 2026, returning only `name` and `email` (no `_id`), sorted by newest signup, top 20.
> *Hint:* Date range with `$gte/$lt`, projection, sort + limit. Mention which compound index you'd create.

**A2 ⭐** Find orders where *at least one* item has `qty > 5` **and** `price > 100` **on the same item**.
> *Hint:* Why `{ "items.qty": {$gt:5}, "items.price": {$gt:100} }` is wrong; use `$elemMatch`.

**A3 ⭐** Find products whose `category` field is missing vs. is `null`. How do they differ?
> *Hint:* `{ category: null }` matches both; `$exists: false`; `$type: 10` (null).

**A4 ⭐** Increment a product's `stock` by -1 only if `stock > 0`; return whether it succeeded.
> *Hint:* Filter includes `stock: {$gt: 0}`; check `modifiedCount`/`findOneAndUpdate`. Explain why read-then-write is a race.

**A5 ⭐⭐** Add a tag to a customer's `tags` array only if not already present; remove another in the same update.
> *Hint:* `$addToSet` and `$pull` can't target the *same field* in a single update (conflict). Use two updates, or an aggregation-pipeline update, or `$set` with an expression.

**A6 ⭐⭐** Mark only the item with `sku: "A1"` as shipped inside an order's `items` array.
> *Hint:* Positional `$` (first match) vs filtered positional `$[el]` with `arrayFilters`.

**A7 ⭐⭐** Upsert a user by email: set `createdAt` only on first insert, update `lastSeen` always.
> *Hint:* `$setOnInsert` + `$set`, `upsert: true`, unique index on `email` to avoid duplicate-race.

**A8 ⭐** Delete all events older than 90 days. How would you automate this?
> *Hint:* `deleteMany` is OK once; for ongoing use a **TTL index** on `ts` (`expireAfterSeconds`). Mention batch deletion impact and TTL granularity (~60s).

**A9 ⭐⭐** Update a field using the value of another field in the same document (e.g., `total = subtotal + tax`).
> *Hint:* Update with an **aggregation pipeline** (`updateOne(filter, [ { $set: { total: { $add: [...] } } } ])`).

**A10 ⭐⭐** What happens with `insertMany` when one document fails? Compare `ordered: true` vs `false`.
> *Hint:* Ordered stops at first error; unordered continues. Partial inserts; handling `BulkWriteError`.

**A11 ⭐** Case-insensitive search by email. What's the right way (not `$regex` with `/i` on a huge collection)?
> *Hint:* Normalize to lowercase on write, or index with **collation** (strength 2) and query with the same collation. Explain why unanchored/case-insensitive regex can't use an index efficiently.

---

## Section B: Aggregation Pipelines

**B1 ⭐⭐** Total revenue and order count per customer for non-cancelled orders; return top 10 customers.
> *Hint:* `$match` first (use index), `$group`, `$sort`, `$limit`. Mention `$sort`+`$limit` optimization (top-k).

**B2 ⭐⭐** Revenue by product category per month for 2026, flattening order items.
> *Hint:* `$unwind: "$items"`, compute `qty * price` with `$multiply`, group by `{ category, month: { $dateToString / $dateTrunc } }`. Note `preserveNullAndEmptyArrays` for orders with empty items.

**B3 ⭐⭐** For each order, attach the customer's name and tier.
> *Hint:* `$lookup` + `$unwind` (or `$arrayElemAt`) + `$project`. Index `customers._id` (default). Discuss when you'd embed customer info instead (**extended reference** pattern).

**B4 ⭐⭐** Customers who have **never** placed an order.
> *Hint:* `$lookup` from `orders` then `$match: { orders: { $size: 0 } }`; or `$lookup` with pipeline + `$limit: 1` for efficiency; index `orders.customerId`.

**B5 ⭐⭐** Top 3 best-selling products per category (by quantity).
> *Hint:* Unwind → group by (category, sku) → sort → group by category with `$push` and `$slice` or use `$setWindowFields` + `$rank` then `$match rank <= 3`.

**B6 ⭐⭐** Running total of daily revenue and 7-day moving average.
> *Hint:* Group by day → `$setWindowFields` with `sortBy` and `window: { documents: [-6, 0] }`. Mention filling missing days.

**B7 ⭐⭐⭐** Funnel: users who did `view` → `add_to_cart` → `purchase` **in order**, with counts at each step.
> *Hint:* Group by `userId` with `$min` timestamp per event type (conditional via `$cond`/`$filter`), then compare timestamps; or `$facet`/multiple `$group`s. Discuss memory limits and `allowDiskUse`; index `(type, userId, ts)`.

**B8 ⭐⭐** Histogram of order totals in buckets (0–50, 50–100, 100–500, 500+).
> *Hint:* `$bucket` with `boundaries` and `default`, or `$bucketAuto`.

**B9 ⭐⭐** Return, in one query, both (a) paginated order list and (b) total count and status breakdown.
> *Hint:* `$facet`; limitations (no index use inside sub-pipelines, 16 MB output); alternatives: separate `countDocuments` query.

**B10 ⭐⭐⭐** Org chart: given `employees.managerId`, list all direct and indirect reports of one manager with depth.
> *Hint:* `$graphLookup` (`connectFromField`, `connectToField`, `depthField`, `maxDepth`). Compare to storing materialized paths for read-heavy trees.

**B11 ⭐⭐** Average rating per product, handling products with no ratings.
> *Hint:* `$avg` on an array field with `$ifNull`; `$avg: "$ratings"` in `$project` vs. in `$group`; empty array returns null.

**B12 ⭐⭐⭐** An aggregation on 50M documents is slow and hits memory limits. List your debugging and optimization steps.
> *Strong answer:* `explain` the pipeline; move `$match`/`$project` early; ensure index covers `$match` + `$sort`; reduce document size with early `$project`; avoid `$unwind` on huge arrays before filtering; `allowDiskUse`; pre-aggregate with `$merge` into a summary collection (**computed pattern**) on a schedule or via change streams; consider Atlas Search / analytics node for heavy reporting.

**B13 ⭐⭐** Write a pipeline that produces a **materialized daily summary** collection, updating incrementally.
> *Hint:* `$match` on last-processed window → `$group` → `$merge` with `whenMatched: "merge"/"replace"` or pipeline; idempotency; scheduling.

---

## Section C: Indexing and Performance

**C1 ⭐⭐** Query: `find({ status: "open", priority: { $gt: 3 } }).sort({ createdAt: -1 })`. Design the best compound index and justify the field order.
> *Strong answer:* ESR → `{ status: 1, createdAt: -1, priority: 1 }`. Verify `IXSCAN` and no `SORT` stage via `explain`. Explain tradeoff vs. `{status, priority, createdAt}` (needs in-memory sort).

**C2 ⭐⭐** `explain()` shows `totalDocsExamined: 500000`, `nReturned: 20`. What does it mean and what do you do?
> *Strong answer:* Poor selectivity or missing/incorrect index; check winning plan and index prefix; refine compound index; use projection for covered query; check data type mismatches (string vs number) and `$or`/`$regex` usage.

**C3 ⭐⭐** You have index `{ a: 1, b: 1, c: 1 }`. Which queries use it effectively: `{a}`, `{b}`, `{a, c}`, `{a, b>5, c}`?
> *Strong answer:* Prefix rule; `{a, c}` uses `a` for seek then filters `c`; range on `b` limits efficient use of `c` bounds.

**C4 ⭐⭐** Build a **covered query** for "list customer names by country".
> *Strong answer:* Index `{ country: 1, name: 1 }`, projection `{ _id: 0, name: 1 }` (or include `_id` in the index); verify `totalDocsExamined: 0`.

**C5 ⭐⭐** Why is `skip(1000000).limit(20)` slow and what's the alternative?
> *Strong answer:* Server scans and discards 1M entries. Use range-based pagination (`_id`/(createdAt,_id) cursor), with a deterministic sort and compound index.

**C6 ⭐⭐** Soft-deleted documents are 90% of a collection, and queries only need active ones. How do you keep queries and indexes small?
> *Strong answer:* **Partial index** with `partialFilterExpression: { deletedAt: null }` (queries must include the filter condition to use it) or archive to another collection / Online Archive.

**C7 ⭐⭐** Ensure only one *active* subscription per user.
> *Strong answer:* Unique **partial** index on `{ userId: 1 }` where `status: "active"`.

**C8 ⭐⭐** A multikey index on `tags` makes writes slow. Why?
> *Strong answer:* One index entry per array element; documents with large arrays amplify write cost and index size; consider limiting array size, restructuring, or a different pattern.

**C9 ⭐⭐⭐** You've added many indexes and write throughput dropped, plus RAM pressure. How do you audit and prune?
> *Strong answer:* `$indexStats` for usage, identify redundant prefixes (e.g., `{a}` covered by `{a,b}`), check index size vs. RAM/working set, hide index (`hideIndex`) before dropping, monitor.

**C10 ⭐⭐** Slow query appears only in production under load. How do you find it?
> *Strong answer:* Profiler/slow query log, `currentOp`, Atlas Performance Advisor, `mongostat`, check cache pressure, replica lag, lock/ticket queues, connection storms, then reproduce with `explain` on a representative dataset.

**C11 ⭐⭐** `$or` queries and index usage: how does MongoDB handle `{ $or: [{a:1},{b:2}] }`?
> *Strong answer:* Needs an index on each clause for index usage (union of index scans); otherwise COLLSCAN. Consider rewriting or merging via a compound design.

**C12 ⭐⭐** Why might the query planner choose a different index than you expect, and how do you influence it?
> *Strong answer:* Plan cache/trial runs of candidate plans; `hint()`, index filters; ensure statistics via representative data; avoid unnecessary overlapping indexes.

---

## Section D: Schema Design Scenarios

For each, state **access patterns first**, then the schema, indexes, and trade-offs.

**D1 ⭐⭐** Design the schema for a **blog platform**: posts, comments, authors, tags. Posts can have 100k+ comments.
> *Look for:* Embed author summary (extended reference); comments in separate collection (unbounded) with `postId` index, or **subset** pattern (latest N embedded); tags as array with multikey index; comment counts via **computed** pattern.

**D2 ⭐⭐** Design an **e-commerce order** model. Should order items be embedded? Should the product price be copied?
> *Look for:* Embed items (bounded, read together, atomic); **snapshot** price/name at purchase time (historical accuracy); reference `productId`; embed shipping address snapshot; discuss `$lookup` avoidance.

**D3 ⭐⭐⭐** Design storage for **IoT sensor readings** (10k sensors, 1 reading/sec).
> *Look for:* **Time Series collection** (`timeField`, `metaField`, granularity) or **bucket pattern** (hourly docs with arrays); TTL/retention; index strategy; avoid one-doc-per-reading overhead; sharding by `{ sensorId, time }`.

**D4 ⭐⭐** Design a **social feed** ("follow" graph + posts). Fan-out on write vs. read?
> *Look for:* Followers as reference collection (unbounded); push model precomputes feed docs (fast read, heavy write for celebrities); pull model aggregates at read; hybrid with **outlier** pattern for celebrities.

**D5 ⭐⭐** Model a **product catalog** with wildly different attributes per category.
> *Look for:* **Polymorphic** pattern; **attribute pattern** (`attrs: [{k, v}]` with compound index `attrs.k, attrs.v`) for sparse searchable specs; validation per type; wildcard index trade-offs.

**D6 ⭐⭐** Model **hierarchical categories** (up to 6 levels) with fast "all descendants" queries.
> *Look for:* Parent ref (simple, slow traversal), child refs, **materialized path** (`/electronics/phones/android` + prefix regex/index), ancestors array (multikey), `$graphLookup`. Choose by read/write ratio.

**D7 ⭐⭐⭐** A multi-tenant SaaS with 5,000 tenants of widely different sizes. Collection-per-tenant, database-per-tenant, or shared collection with `tenantId`?
> *Look for:* Trade-offs: too many collections/indexes strain WiredTiger file handles/memory; shared collection with `tenantId` as the prefix of indexes and shard key; noisy-neighbor and isolation for large tenants (dedicated cluster/zone); compliance/data residency via zoned sharding.

**D8 ⭐⭐** Handle **schema evolution**: add a field, rename a field, and change a type, with zero downtime.
> *Look for:* `schemaVersion` field; code handles both versions; lazy migration on read/write or background batched migration; validators in `moderate` mode first; avoid big-bang updates.

**D9 ⭐⭐** A document has grown to 14 MB because of a growing array. Diagnose and fix.
> *Look for:* Unbounded array anti-pattern; move array elements to a child collection; bucket pattern; limit with `$push` + `$slice`; migration plan.

**D10 ⭐⭐⭐** Design an **audit/history** system for changes to documents.
> *Look for:* Change streams → append-only `history` collection; versioning (store full snapshot vs diff); TTL/archival; ordering via oplog timestamps; alternatives (application-level events).

**D11 ⭐⭐** Inventory system with flash-sale concurrency: prevent overselling.
> *Look for:* Atomic conditional `$inc` with `stock: {$gte: qty}`; reservation docs with TTL; avoid multi-doc transactions where an atomic single-doc op suffices; hot document contention and sharded counters if extreme.

**D12 ⭐⭐** Implement **soft delete + data retention** policy (GDPR delete within 30 days).
> *Look for:* `deletedAt` + partial indexes; scheduled hard delete job; TTL for expiring flagged docs; propagating deletes to backups/derived collections.

---

## Section E: Transactions, Consistency, and Replication

**E1 ⭐⭐** When do you need a multi-document transaction in MongoDB, and when is it a sign of poor schema design?
> *Strong answer:* Needed for cross-document invariants (transfers, multi-collection updates). Often avoidable via embedding, single-document atomicity, or idempotent operations. Costs: latency, locks/write conflicts, size/time limits.

**E2 ⭐⭐** Explain `w: 1` vs `w: "majority"` and `readConcern: "local"` vs `"majority"`. Give a failure scenario where it matters.
> *Strong answer:* Primary acks with `w:1`, crashes before replicating → new primary lacks the write → rollback; with majority, acknowledged writes survive failover. `local` reads may see data later rolled back.

**E3 ⭐⭐** A user updates their profile and immediately reloads, but sees old data. Root cause and fix?
> *Strong answer:* Reading from a lagging secondary (`secondaryPreferred`). Fix: read from primary for that flow, or use **causally consistent sessions**, or `readConcern majority` with `afterClusterTime`.

**E4 ⭐⭐** Describe what happens during a primary failure in a 3-node replica set.
> *Strong answer:* Heartbeats miss → election → majority vote → new primary; retryable writes retry once; clients rediscover topology; old primary rolls back un-replicated writes upon rejoin; unavailable for writes during election (seconds).

**E5 ⭐⭐** Why is a 2-data-node replica set (no arbiter/third voter) a poor design?
> *Strong answer:* Majority of 2 is 2; losing one node means no primary elected (read-only). Use 3 voting members or 2 + arbiter (with caveats: majority write concern issues when a data member is down).

**E6 ⭐⭐** Implement **optimistic locking** for editing a document concurrently from two clients.
> *Strong answer:* Version field in filter; `$inc` version; if `matchedCount == 0`, return conflict and retry/merge. Alternative: `findOneAndUpdate`.

**E7 ⭐⭐⭐** Design an **idempotent** payment-processing flow using MongoDB.
> *Strong answer:* Unique index on `idempotencyKey`; insert-then-process with state machine; transactions only if needed; handle duplicate key errors as "already processed"; retryable writes.

**E8 ⭐⭐** Use **change streams** for cache invalidation or event propagation. What can go wrong?
> *Strong answer:* Requires replica set; resume tokens persisted for restarts; oplog window exceeded → can't resume; ordering guarantees per shard; duplicates → consumers must be idempotent; pre/post images need to be enabled.

**E9 ⭐⭐⭐** CAP/PACELC: where does MongoDB sit, and how can you tune it?
> *Strong answer:* CP by default: minority partitions lose write availability; tunable via read preference/concerns to favor availability or latency at the cost of consistency.

---

## Section F: Sharding and Scale

**F1 ⭐⭐** You're sharding `orders` (500M docs). Evaluate shard keys: `{ createdAt: 1 }`, `{ customerId: 1 }`, `{ _id: "hashed" }`, `{ customerId: 1, createdAt: 1 }`.
> *Strong answer:* `createdAt` → monotonic hot shard. `customerId` → good targeting, risk of huge customers (jumbo/low frequency). Hashed `_id` → even writes but all queries scatter. Compound `{customerId, createdAt}` → targeted + range per customer + better cardinality. Choose based on top queries.

**F2 ⭐⭐** What is scatter-gather, why is it a problem, and how do you avoid it?
> *Strong answer:* Query without shard key goes to every shard; latency = slowest shard, load scales with shard count. Include the shard key (or prefix) in common queries; choose key aligned with access patterns.

**F3 ⭐⭐⭐** Your cluster shows one hot shard with 80% of writes. Diagnose and remediate.
> *Strong answer:* Check key distribution (`sh.status()`, `getShardDistribution`), monotonic key, low-cardinality/skew, hot tenant; remedies: reshard (5.0+) to hashed/compound key, add hashed suffix, zone sharding, pre-splitting; balancer settings.

**F4 ⭐⭐** What are jumbo chunks and how do they arise?
> *Strong answer:* Chunk exceeding size that can't split because all docs share the same shard key value (low cardinality); can't migrate; fix with refine/reshard to higher-cardinality key.

**F5 ⭐⭐** When should you NOT shard?
> *Strong answer:* If data fits on a replica set with headroom, indexes/schema aren't optimized yet, or no good shard key exists. Sharding adds operational complexity and constraints (unique indexes, transactions cost, `$lookup` limitations).

**F6 ⭐⭐⭐** Plan a zero-downtime migration of a 2 TB collection to a new shard key.
> *Strong answer:* Use **resharding** (5.0+) with monitoring; preconditions (storage headroom, oplog size, index builds); or manual dual-write + backfill + cutover with validation; rollback plan; test in staging.

**F7 ⭐⭐** Read scaling: replicas vs. sharding. Which solves what?
> *Strong answer:* Secondaries scale reads (with staleness) and give HA, not write capacity; sharding scales writes and storage; analytics nodes isolate heavy queries.

---

## Section G: Rapid-Fire Concepts

Answer each in 30–60 seconds.

1. What is BSON and why not plain JSON? *(Binary JSON: adds types JSON lacks (ObjectId, Date, Decimal128, int32/int64, binary) and length prefixes for fast traversal. That gives precise numbers and dates and efficient storage and scanning.)*
2. Atomicity guarantee in MongoDB for single vs. multiple documents? *(Writes to a single document are always atomic, including nested fields and arrays. Multi-document atomicity needs a transaction (4.0+ on replica sets, 4.2+ on sharded clusters).)*
3. Embedded vs. referenced documents: decision criteria? *(Embed when the data is read together, owned by the parent, and bounded in size (one-to-few). Reference when it is unbounded, shared by many parents, updated independently, or accessed on its own.)*
4. What's the 16 MB limit and what design problems cause it? *(A single BSON document can be at most 16 MB. Unbounded arrays cause it: comments, log entries or followers pushed into one document. Fix with the bucket or subset pattern or a separate collection.)*
5. What is a multikey index and its limitations (parallel arrays)? *(An index on an array field gets one entry per element. Limits: a compound index may contain at most one array field per document (no parallel arrays), and it can't be a shard key.)*
6. TTL index: how it works, precision, and replica-set behavior? *(A background thread (about every 60 seconds) deletes documents whose date field is older than expireAfterSeconds, so expiry is not exact. Deletes run on the primary and replicate to secondaries via the oplog.)*
7. Partial vs. sparse index? *(A partial index includes only documents matching a filter expression; a sparse index skips documents missing the field. Partial is more flexible and the preferred option.)*
8. What is the ESR rule? *(Order compound index fields as Equality, then Sort, then Range. That lets the index filter exactly, return rows already sorted (no in-memory sort), and then scan a narrow range.)*
9. `$match` placement: why first? *(An early $match can use indexes and shrinks the data every later stage processes. After $group or $project it can't use an index.)*
10. `$lookup` vs. embedding: performance implications? *($lookup is a join executed on every read: extra index lookups and worse on sharded collections. Embedding gives one-read access but duplicates data and grows documents. Embed for read-together data, $lookup for occasional joins.)*
11. Difference between `$push`, `$addToSet`, `$each`, `$slice`? *($push appends (duplicates allowed); $addToSet appends only if the value isn't already present; $each adds several values with either; $slice (with $push) caps the array length, for example keeping the last 100.)*
12. What does `explain("executionStats")` tell you? *(The winning plan and stage (IXSCAN vs COLLSCAN), nReturned, totalKeysExamined, totalDocsExamined and executionTimeMillis. Healthy: keys and docs examined close to nReturned, and no in-memory SORT stage.)*
13. What is the oplog? What if its window is too small? *(The oplog is a capped collection recording every write on the primary, which secondaries replay. If its window is too small, a secondary that falls behind longer than the window must do a full initial sync.)*
14. Primary vs. secondary vs. arbiter vs. hidden vs. delayed member? *(Primary takes writes; secondaries replicate and can serve reads; an arbiter only votes and holds no data; hidden members aren't visible to clients (good for backups or analytics); delayed members lag on purpose to recover from mistakes.)*
15. Read preference modes and their consistency trade-offs? *(primary (strongest, the default), primaryPreferred, secondary, secondaryPreferred, nearest. Anything other than primary can return stale data; combine with read concern and causal sessions for consistency guarantees.)*
16. What's a hashed index/hashed shard key? *(An index on the hash of a field's value. As a shard key it spreads monotonically increasing values like ObjectId evenly across shards, but range queries scatter to all shards.)*
17. Capped collection vs. TTL index? *(A capped collection has a fixed size and overwrites the oldest documents in insertion order, like a ring buffer (the oplog is one). A TTL index deletes documents by age. Use TTL for time-based expiry, capped for bounded logs.)*
18. What's a covered query? *(A query answered entirely from the index: all filter and projected fields are in the index and _id is excluded. explain shows no FETCH stage and totalDocsExamined is 0.)*
19. WiredTiger cache and checkpoint basics? *(WiredTiger keeps a cache in memory (by default about 50% of RAM minus 1 GB) with document-level concurrency and compression. Every 60 seconds it writes a consistent checkpoint to disk; the journal covers writes between checkpoints.)*
20. `countDocuments` vs. `estimatedDocumentCount`? *(countDocuments runs an aggregation with your filter and is accurate. estimatedDocumentCount reads collection metadata: very fast, no filter, and can be off after unclean shutdowns or with orphaned documents on sharded clusters.)*
21. How does MongoDB handle backups and point-in-time recovery? *(Options: mongodump (small data), filesystem or cloud snapshots, Atlas cloud backups, or Ops Manager. Point-in-time recovery restores a snapshot and then replays the oplog up to the target time.)*
22. What's `$expr` and why can it hurt index usage? *($expr lets a query use aggregation expressions, such as comparing two fields of the same document. Its operators often can't use indexes (equality on a field can, comparisons between fields can't), so it may cause a collection scan.)*
23. Time Series collection vs. bucket pattern? *(A time series collection (5.0+) buckets measurements by metaField and time automatically, with compression and optimized queries. The bucket pattern does the same manually in a normal collection. Prefer the native collection.)*
24. What is Atlas Search vs. `$text` index? *(Atlas Search is Lucene-based full-text search ($search) with relevance scoring, fuzzy matching, autocomplete and facets, running in Atlas. $text uses the basic built-in text index: one per collection and limited ranking.)*
25. How do you secure a MongoDB deployment (checklist)? *(Enable authentication with SCRAM or x.509 and use role-based access with least privilege; enable TLS; bind to private IPs and use firewalls or IP allow-lists; encrypt at rest; enable auditing; keep versions patched; never expose port 27017 to the internet.)*

---

## Section H: Coding/Driver-Level and Operations

**H1 ⭐⭐** Your Node/Java/Python service opens a new `MongoClient` per request and the DB hits connection limits. Why and what's the fix?
> *Strong answer:* Create one client (pool) per process and reuse; tune `maxPoolSize`, timeouts; connection storms during failover/serverless; monitor `connections` metrics.

**H2 ⭐⭐** How do you implement safe retries for writes?
> *Strong answer:* Retryable writes (drivers default on, replica sets); idempotent operations or idempotency keys; handle transient transaction errors with retry; backoff and jitter.

**H3 ⭐⭐** Bulk-load 100M records efficiently.
> *Strong answer:* `insertMany`/`bulkWrite` in batches (e.g., 1k–10k), `ordered: false`, defer secondary index builds until after load, parallel workers, disable unnecessary validation temporarily, tune write concern, monitor oplog and replica lag.

**H4 ⭐⭐** Streaming large result sets without blowing memory.
> *Strong answer:* Use cursors with `batchSize`, async iteration, projection, avoid `toArray()` on huge sets; use `noCursorTimeout` carefully; resume strategies.

**H5 ⭐⭐** Production incident: CPU spikes and latency up after a deploy. Walk through triage.
> *Strong answer:* Check recent index/query changes, profiler for new slow queries (COLLSCAN), `currentOp`, cache eviction, connection counts, replication lag; roll back or add index; communicate and add regression test (explain-in-CI).

**H6 ⭐⭐** Describe a safe approach to **index builds** on a large production collection.
> *Strong answer:* Test in staging; build with minimal impact (modern optimized builds), rolling index builds on replica set members for older versions, monitor `currentOp`, ensure disk headroom; use `hideIndex` to test removal impact.

---

## Section I: Behavioral / Experience Stories (MongoDB-Flavored)

Prepare STAR-format stories with numbers:
1. A schema you redesigned (what problem, what pattern, what measurable gain).
2. The slowest query you fixed with an index or pipeline change.
3. A time you chose **not** to use MongoDB (or chose it over SQL) and why.
4. A sharding/scale decision (shard key choice, mistakes, lessons).
5. A production incident (failover, replication lag, oplog, hot document).
6. A data migration/schema change with zero downtime.

---

## Section J: Mini Mock Rounds

**Mock 1: 45-minute screen**
- A2 (6 min) → A6 (6 min) → B1 (8 min) → C1 (8 min) → D2 (10 min) → G rapid-fire x4 (7 min)

**Mock 2: 60-minute technical round**
- B2 (10 min) → B5 (12 min) → C2 (8 min) → D3 (12 min) → E2 (8 min) → F1 (10 min)

**Mock 3: Senior-leaning design deep dive**
- D7 (15 min) → F3 (12 min) → E9 (8 min) → B12 (10 min) → D10 (10 min)

**Self-scoring rubric**
| Criterion | Ask yourself |
|---|---|
| Access-pattern first | Did I clarify reads/writes/growth before designing? |
| Correctness | Edge cases: missing fields, empty arrays, ties, type mismatches? |
| Index awareness | ESR, covered queries, verified with `explain`? |
| Consistency clarity | Stated read/write concerns and read preference explicitly? |
| Scale thinking | Bounded arrays, shard-key trade-offs, hot spots? |
| Trade-offs | Mentioned alternatives and why I chose mine? |

---

## Suggested 10-Day Study Plan

| Day | Focus |
|---|---|
| 1 | Section A (CRUD, array operators, upserts, atomic updates) |
| 2–3 | Section B (aggregation, `$lookup`, `$setWindowFields`, `$facet`) |
| 4 | Section C (ESR, `explain`, covered queries, partial/TTL) |
| 5–6 | Section D (schema design: do 5 scenarios on paper out loud) |
| 7 | Section E (concerns, failover, transactions, change streams) |
| 8 | Section F (shard keys, hot shards, resharding) |
| 9 | Sections G, H, I (rapid-fire, ops, stories) |
| 10 | Timed mocks (Section J) |

**Practice resources:** MongoDB University (free courses incl. data modeling and performance), Atlas free tier (M0) for hands-on, `mongosh` + `explain()` on generated data, the MongoDB "Building with Patterns" blog series, and the official docs on aggregation and sharding.
