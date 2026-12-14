# MongoDB Quick Refresher for Mid-Level Developer Interviews

Target: 3–8 years of experience. Interviewers at this level care less about syntax and more about: **schema design trade-offs, index strategy (ESR), aggregation pipelines, consistency guarantees (read/write concerns), replication and sharding behavior, and diagnosing performance**. Examples use `mongosh`.

---

## 1. Core Model

| Relational | MongoDB |
|---|---|
| Database | Database |
| Table | Collection |
| Row | Document (BSON) |
| Column | Field |
| Join | Embedding, `$lookup`, or application-side reference |
| Primary key | `_id` (auto `ObjectId` unless supplied; always unique and indexed) |
| Schema | Flexible by default; enforce with **JSON Schema validation** |

- **BSON** = binary JSON with extra types (`ObjectId`, `Date`, `Decimal128`, `NumberLong`, `BinData`).
- Max document size: **16 MB**. Max nesting depth: 100 levels.
- `ObjectId` = 12 bytes (timestamp + random + counter). Roughly time-ordered, so it works well as an insert-friendly key.
- Use `Decimal128` for money, never `Double`.
- "Schemaless" is a myth in practice: the schema lives in application code. Use validators to enforce critical rules:

```js
db.createCollection("orders", {
  validator: { $jsonSchema: {
    bsonType: "object",
    required: ["customerId", "items", "status"],
    properties: {
      status: { enum: ["placed", "shipped", "cancelled"] },
      items: { bsonType: "array", minItems: 1 }
    }
  }},
  validationLevel: "strict", validationAction: "error"
});
```

---

## 2. CRUD Essentials

```js
// Create
db.users.insertOne({ name: "Asha", email: "a@x.com", tags: ["admin"] })
db.users.insertMany([...], { ordered: false })   // unordered continues past errors

// Read
db.users.find({ age: { $gte: 18 } }, { name: 1, _id: 0 }).sort({ age: -1 }).limit(10)
db.users.findOne({ email: "a@x.com" })

// Update
db.users.updateOne({ _id: id }, { $set: { status: "active" }, $inc: { logins: 1 } })
db.users.updateMany({ status: "trial" }, { $set: { status: "expired" } })
db.users.updateOne({ email }, { $setOnInsert: { createdAt: new Date() }, $set: { seen: new Date() } }, { upsert: true })
db.users.findOneAndUpdate(filter, update, { returnDocument: "after" })   // atomic read-modify-write

// Delete
db.users.deleteOne({ _id: id })
db.users.deleteMany({ lastLogin: { $lt: cutoff } })

// Bulk (efficient, mixes operations)
db.users.bulkWrite([{ insertOne: {...} }, { updateOne: {...} }, { deleteOne: {...} }])
```

**Key points**
- Single-document operations are **atomic**, even when modifying embedded arrays and sub-documents. This is the main reason to embed.
- `replaceOne` replaces the whole document; `updateOne` with operators modifies fields.
- Prefer `findOneAndUpdate` / atomic operators (`$inc`) over read-modify-write in app code (lost update risk).

### Query operators

| Category | Operators |
|---|---|
| Comparison | `$eq $ne $gt $gte $lt $lte $in $nin` |
| Logical | `$and $or $nor $not` |
| Element | `$exists $type` |
| Array | `$all $elemMatch $size` |
| Evaluation | `$regex $expr $mod $text` |
| Geo | `$near $geoWithin $geoIntersects` |

### Update operators

`$set $unset $inc $mul $min $max $rename $currentDate`, and for arrays: `$push $addToSet $pull $pop $pullAll`, modifiers `$each $sort $slice $position`, and positional `$` / `$[]` / `$[<identifier>]` with `arrayFilters`.

```js
// Update only matching array elements
db.orders.updateOne(
  { _id: 1 },
  { $set: { "items.$[it].shipped": true } },
  { arrayFilters: [{ "it.sku": "A1" }] }
)
```

### Classic gotchas
- **Array matching:** `{ "items.qty": { $gt: 5 }, "items.sku": "A1" }` can match different array elements. Use `$elemMatch` to require *the same element* to satisfy all conditions.
- Missing field vs `null`: `{ f: null }` matches both null and missing; use `$exists` to distinguish.
- Type mismatch: `"5"` ≠ `5`. Queries are type-sensitive.
- Sort order across types follows BSON comparison order.
- Without `sort()`, natural order is not guaranteed.

---

## 3. Indexes

MongoDB uses **B-tree** indexes. Without an index, a query does a **COLLSCAN**.

| Type | Use |
|---|---|
| Single field | Basic lookup/sort |
| **Compound** | Multi-field queries; field order matters |
| **Multikey** | Auto-created when indexing an array field (one entry per element) |
| Text | Basic full-text search (one per collection; Atlas Search is the modern alternative) |
| **TTL** | Auto-delete documents after a duration (background thread, ~60s granularity) |
| **Partial** | Index only docs matching a filter (smaller, faster) |
| Sparse | Skip docs missing the field (partial indexes largely supersede it) |
| Unique | Enforce uniqueness (also on compound) |
| Hashed | Even distribution (hashed shard keys); equality only |
| Geospatial | `2dsphere`, `2d` |
| Wildcard | Index unknown/dynamic field names |
| Columnstore / Atlas Vector Search | Analytics / vector similarity (Atlas-specific; know they exist) |

### The ESR rule for compound indexes
Order fields as: **E**quality → **S**ort → **R**ange.

```js
// Query: status == "open", sort by createdAt desc, priority > 3
db.tickets.createIndex({ status: 1, createdAt: -1, priority: 1 })
```
- Equality fields narrow to an exact B-tree region.
- Sort fields next, so the index provides order (no in-memory sort).
- Range fields last, because a range breaks the ordered-ness for fields after it.

### More index rules
- **Prefix rule:** index `{a:1, b:1, c:1}` supports queries on `a`, `a,b`, `a,b,c`, not `b` alone.
- Sort direction matters only for multi-field sorts that mix directions (index can be traversed forward or backward).
- **Covered query:** all queried and returned fields are in the index and `_id` is excluded or indexed → `totalDocsExamined: 0`.
- A compound index can include **at most one array field** (otherwise "parallel arrays" error).
- In-memory sort limit: 100 MB (use `allowDiskUse` or an index). Sorting without an index is costly.
- Each index slows writes and consumes RAM. Aim to keep the **working set and hot indexes in memory**.
- Build indexes on production with minimal impact (modern versions use an optimized build with brief locks at start/end). Always test on a replica or staging first.
- Collation, case-insensitive index: define collation on the index and use the same in the query.

### Reading `explain()`
```js
db.orders.find({...}).explain("executionStats")
```
Check:
- `winningPlan.stage`: `COLLSCAN` (bad on large data) vs `IXSCAN` → `FETCH`.
- `nReturned` vs `totalKeysExamined` vs `totalDocsExamined`: the ideal ratio is close to 1:1:1. Large `docsExamined` for few returned = poor selectivity/index.
- `SORT` stage in plan = in-memory sort (index not providing order).
- `executionTimeMillis`.
- `rejectedPlans`, and use `hint()` to test alternatives.

---

## 4. Aggregation Framework

A **pipeline** of stages; each stage transforms the stream of documents.

| Stage | Purpose |
|---|---|
| `$match` | Filter (**put early; can use indexes**) |
| `$project` / `$addFields` / `$set` | Reshape fields |
| `$group` | Group and accumulate (`$sum $avg $min $max $push $addToSet $first $last`) |
| `$sort` / `$limit` / `$skip` | Order and paginate |
| `$unwind` | Flatten array into one doc per element |
| `$lookup` | Left outer join to another collection |
| `$facet` | Multiple sub-pipelines on the same input (multi-faceted results) |
| `$bucket` / `$bucketAuto` | Histogram-style grouping |
| `$setWindowFields` | Window functions (running totals, rank, moving avg) |
| `$merge` / `$out` | Write results to a collection (materialized views, ETL) |
| `$count`, `$sortByCount`, `$replaceRoot`, `$graphLookup`, `$unionWith`, `$sample` | Misc. |

```js
// Revenue per category for 2026, top 5
db.orders.aggregate([
  { $match: { status: { $ne: "cancelled" }, createdAt: { $gte: ISODate("2026-01-01"), $lt: ISODate("2027-01-01") } } },
  { $unwind: "$items" },
  { $group: { _id: "$items.category", revenue: { $sum: { $multiply: ["$items.qty", "$items.price"] } }, orders: { $addToSet: "$_id" } } },
  { $project: { revenue: 1, orderCount: { $size: "$orders" } } },
  { $sort: { revenue: -1 } },
  { $limit: 5 }
])
```

```js
// $lookup with pipeline (join with filter)
{ $lookup: {
    from: "customers",
    localField: "customerId", foreignField: "_id",
    as: "customer"
}}
```

**Performance notes**
- `$match` and `$sort` at the start can use indexes; after `$group`/`$project` they cannot.
- The optimizer reorders some stages (e.g., pushes `$match` before `$project`), but write it efficiently yourself.
- `$group` has a 100 MB memory limit per stage unless `allowDiskUse: true`.
- `$lookup` is not a free join: it's O(n × lookup cost). Index `foreignField`. If you `$lookup` constantly, reconsider the schema (embed or denormalize).
- `$unwind` on large arrays multiplies documents; filter first.
- `$facet` stages can't use indexes inside sub-pipelines and the output is limited by the 16 MB doc limit.
- Prefer `$set`/`$unset` accumulators and `$expr` carefully: `$expr` comparisons can bypass some index usage.

---

## 5. Schema Design (The Heart of MongoDB Interviews)

**Principle:** *Data that is accessed together should be stored together.* Design for **access patterns**, not entity-relationship purity.

### Embed vs. Reference

| Embed when | Reference when |
|---|---|
| 1:1 or 1:few | 1:many with large/unbounded "many" |
| Data read together | Data accessed independently |
| Child has no independent life | Child shared across many parents (many-to-many) |
| Need atomic updates of parent + child | Child updates frequently/independently (avoids rewriting big parent) |
| Array bounded and small | Risk of exceeding 16 MB or unbounded growth |

**One-to-squillions (e.g., logs):** reference from the child side (child stores parent id).

### Anti-patterns
- **Unbounded arrays** (comments forever in a post): doc growth, 16 MB cap, index bloat.
- **Massive arrays with multikey indexes** (index entry explosion).
- **Too many collections/indexes**, or overly deep nesting.
- **Relational thinking everywhere:** normalizing everything and relying on `$lookup`.
- Mutable-field-heavy documents that move/grow often (document relocation costs). Pre-size or restructure.
- Using `_id` or field names inefficiently: long field names repeat in every document (storage cost at scale; WiredTiger compression helps).

### Schema design patterns (know 4–5 by name)

| Pattern | Idea | Example |
|---|---|---|
| **Subset** | Embed only the hot subset; rest in another collection | Last 10 reviews on product doc |
| **Extended reference** | Copy a few frequently needed fields of referenced doc | Order stores customer name + city |
| **Bucket** | Group many small items into time-bucketed docs | IoT readings per hour per sensor (see Time Series collections too) |
| **Computed** | Precompute aggregates on write or on schedule | Running view counts, totals |
| **Outlier** | Handle rare huge documents separately | Viral item with huge follower list → overflow doc |
| **Polymorphic** | Different shapes in one collection with a `type` field | Catalog of varied products |
| **Schema versioning** | `schemaVersion` field, migrate lazily | Safe evolution without downtime |
| **Attribute** | Key/value pairs array for sparse attributes + index on `(k, v)` | Product specs |
| **Approximation** | Update counters probabilistically | Page views |
| **Tree/graph** | Parent refs, child refs, materialized path, nested sets | Categories, org charts |

---

## 6. Transactions, Consistency, and Concurrency

- Single-document ops are atomic. **Multi-document ACID transactions** exist (4.0+ on replica sets, 4.2+ on sharded clusters) but cost performance: use them sparingly. A well-designed schema usually avoids them.
- Transaction limits: default 60s lifetime (`transactionLifetimeLimitSeconds`), oplog entry size limits, keep them short.
- Handle `TransientTransactionError` and `UnknownTransactionCommitResult` with retry (drivers' `withTransaction` helper does this).

```js
const session = client.startSession();
await session.withTransaction(async () => {
  await accounts.updateOne({ _id: a }, { $inc: { bal: -100 } }, { session });
  await accounts.updateOne({ _id: b }, { $inc: { bal:  100 } }, { session });
}, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
```

### Write concern (durability/acknowledgement)
| Setting | Meaning |
|---|---|
| `w: 1` | Acknowledged by primary only |
| `w: "majority"` | Acknowledged by a majority of voting members (survives failover; default in modern versions in most cases) |
| `j: true` | Wait for on-disk journal |
| `wtimeout` | Max wait |

### Read concern (what data you see)
| Level | Meaning |
|---|---|
| `local` | Latest on that node; may be rolled back |
| `available` | Fastest; on sharded clusters may return orphaned docs |
| `majority` | Data acknowledged by majority; won't be rolled back |
| `linearizable` | Reflects all majority-acked writes before the read (primary only, slow) |
| `snapshot` | Used in transactions |

### Read preference
`primary` (default), `primaryPreferred`, `secondary`, `secondaryPreferred`, `nearest`. Reading from secondaries can return **stale data** (replication lag). Don't use it where read-your-writes matters, unless you use **causal consistency** sessions.

### Optimistic concurrency
Use a `version` field: `updateOne({ _id, version: v }, { $set: {...}, $inc: { version: 1 } })`; check `modifiedCount`.

---

## 7. Replication

- **Replica set** = one **primary** + secondaries (+ optional arbiter, hidden, delayed members). Typical: 3 members across failure domains.
- Writes go to the primary and are recorded in the **oplog** (capped, idempotent log); secondaries tail and apply it.
- **Election:** if the primary is unreachable (heartbeat ~2s; election timeout ~10s), eligible secondaries elect a new primary by **majority vote** (Raft-like protocol). Need majority of voting members, so use an odd number of voters; 2-node sets can't survive a failure.
- Failover typically takes seconds; drivers use **retryable writes/reads** to ride through it.
- **Rollback:** if a primary accepted writes that didn't replicate before failover, they're rolled back when it rejoins. Use `w: "majority"` to avoid losing acknowledged writes.
- **Replication lag** causes stale secondary reads. Monitor `rs.printSecondaryReplicationInfo()`, oplog window size.
- Member types: priority 0 (can't become primary), hidden (reporting/backups), delayed (protection against bad deploys; needs priority 0 and hidden), arbiter (votes only, no data; discouraged).
- **Change streams:** real-time event feed built on the oplog (needs replica set). Use for CDC, cache invalidation, event-driven flows; resume with `resumeToken`.

---

## 8. Sharding

Horizontal scaling by partitioning a collection across shards.

**Components**
- **Shards** (each a replica set), **mongos** (query routers), **config servers** (replica set holding metadata/chunk ranges).

**Shard key**: the most important decision, hard to change (can *reshard* in 5.0+, and refine by adding suffix fields in 4.4+, but costly).

A good shard key has:
1. **High cardinality** (many distinct values).
2. **Low frequency** (no hot values).
3. **Non-monotonic** (avoid monotonically increasing keys like timestamp/`ObjectId` with ranged sharding, which sends all inserts to one shard: a "hot shard").
4. **Query isolation:** commonly used in filters so queries **target** one shard instead of **scatter-gather** to all.

| Strategy | Pros | Cons |
|---|---|---|
| **Ranged** | Efficient range queries, good locality | Hot spots with monotonic keys |
| **Hashed** | Even distribution, great write scaling | Range queries scatter across shards |
| **Zoned (tag-aware)** | Pin data to regions/tiers (data residency) | Operational complexity |

- Data lives in **chunks** (ranges of shard-key values); the **balancer** migrates chunks to even out shards.
- **Jumbo chunks:** can't split (all docs same shard key value), can't migrate: symptom of low cardinality.
- Compound shard keys (e.g., `{ tenantId: 1, _id: "hashed" }` style, or `{ customerId: 1, createdAt: 1 }`) balance isolation and distribution.
- Queries without the shard key → scatter-gather (slower at scale). Unique indexes must include the shard key.
- Don't shard until needed: scale up, add indexes, tune schema, add replicas (read scaling is limited by lag) first.

---

## 9. Storage Engine, Performance, and Operations

- **WiredTiger** (default): document-level concurrency control (MVCC), compression (snappy default, zstd option), checkpoints every ~60s + journal for durability.
- **Cache:** by default ~50% of (RAM − 1 GB). Performance degrades when the working set exceeds RAM, causing heavy disk IO.
- **Common performance fixes:** right index (ESR), covered queries, projection (return only needed fields), avoid large `skip()` (use range-based pagination on an indexed field), batch writes (`bulkWrite`), connection pooling, avoid unbounded arrays, avoid `$where`/JS, fix schema, archive old data (TTL / online archive).
- **Profiler / slow log:** `db.setProfilingLevel(1, { slowms: 100 })`, `db.system.profile`, `currentOp()`, `serverStatus()`, `mongostat`, `mongotop`. Atlas Performance Advisor suggests indexes.
- **Pagination:** prefer `find({ _id: { $gt: lastId } }).sort({ _id: 1 }).limit(n)`.
- **Time Series collections** (5.0+): optimized storage for measurements with `timeField`/`metaField`.
- **Capped collections:** fixed size, FIFO, insertion-order (logs, oplog).
- **Backup:** `mongodump/mongorestore` (logical, slow at scale), filesystem snapshots, Atlas continuous backup / PITR via oplog.
- **Security:** enable auth (SCRAM/x.509/LDAP), RBAC with least privilege, TLS in transit, encryption at rest, field-level / queryable encryption, network restrictions, audit. Never expose `mongod` publicly without auth (a classic breach cause).

---

## 10. MongoDB vs. Relational: When to Choose What

| Choose MongoDB when | Prefer relational when |
|---|---|
| Hierarchical/variable data, rapid iteration | Complex multi-table joins and ad-hoc reporting |
| High write throughput, horizontal scale | Strong cross-entity ACID is the norm |
| Documents map naturally to app objects | Strict, stable schema with heavy referential integrity |
| Content mgmt, catalogs, event/IoT data, profiles | Financial ledgers, ERP-style data |

Modern nuance: MongoDB supports transactions and joins, and PostgreSQL supports JSONB. "SQL vs NoSQL" is about **access patterns and trade-offs**, not dogma.

**CAP framing:** MongoDB is **CP** by default (prioritizes consistency; during a partition, the minority side can't elect a primary or accept writes). With `readPreference: secondary` and `w: 1`, you trade consistency for availability and latency.

---

## 11. Rapid-Fire Cheat Sheet

| Question | Short answer |
|---|---|
| `_id` default type? | `ObjectId` |
| Atomic scope? | Single document |
| Max doc size? | 16 MB |
| Join equivalent? | `$lookup` (or embed) |
| Index rule for compound? | ESR; prefix rule |
| Find unused indexes? | `$indexStats` |
| Remove docs automatically? | TTL index |
| Avoid scatter-gather? | Include shard key in queries |
| Hot shard cause? | Monotonic shard key with ranged sharding |
| Survive primary failover without losing writes? | `w: "majority"` + retryable writes |
| Stream DB changes? | Change streams |
| Same-element array match? | `$elemMatch` |
| Pagination for deep pages? | Range-based on indexed field, not `skip` |
| Slow aggregation? | `$match` early, index, `allowDiskUse`, reduce `$lookup`/`$unwind` |

---

## 12. Interview Day Tips

1. **Start with access patterns:** "What are the top queries, read/write ratio, growth, and consistency needs?" Then design the schema.
2. **State embed/reference reasoning** with size bounds and update frequency.
3. **Justify indexes using ESR** and mention verifying with `explain("executionStats")`.
4. **Call out the shard key trade-offs** (cardinality, frequency, monotonicity, targeting).
5. **Be precise on consistency:** specify read/write concerns and read preference rather than saying "it's eventually consistent."
6. **Share real stories:** a schema redesign, an index that cut latency, a hot-shard fix, an unbounded-array incident, with metrics.
7. Know when **not** to use MongoDB; it shows maturity.

---

## 13. SQL ↔ MongoDB Translation Cheat Sheet ➕ Added

A side-by-side map for when an interviewer says "write that in Mongo". It assumes an `orders` collection shaped like `{ _id, customerId, status, total, items: [{ sku, qty }], createdAt }`.

| Concept | SQL | MongoDB |
|---|---|---|
| Database / table / row / column | database / table / row / column | database / collection / document / field |
| Primary key | `id INT PRIMARY KEY` | `_id` (ObjectId by default) |
| Join | `JOIN` | embed the data, or `$lookup` |
| Schema | enforced by DDL | flexible; optional `$jsonSchema` validator |
| Transaction | `BEGIN … COMMIT` | `session.withTransaction()` (replica set or sharded cluster only) |

| Task | SQL | MongoDB |
|---|---|---|
| Select all | `SELECT * FROM orders;` | `db.orders.find()` |
| Filter + projection | `SELECT status, total FROM orders WHERE total > 100;` | `db.orders.find({ total: { $gt: 100 } }, { status: 1, total: 1, _id: 0 })` |
| AND / OR | `WHERE status = 'paid' AND (total > 100 OR vip)` | `{ status: 'paid', $or: [{ total: { $gt: 100 } }, { vip: true }] }` |
| IN | `WHERE status IN ('paid','shipped')` | `{ status: { $in: ['paid', 'shipped'] } }` |
| LIKE 'ab%' | `WHERE name LIKE 'ab%'` | `{ name: /^ab/ }` (anchored prefix can use an index) |
| IS NULL | `WHERE email IS NULL` | `{ email: null }` (also matches a missing field; `{ email: { $exists: false } }` for missing only) |
| Sort + paginate | `ORDER BY createdAt DESC LIMIT 10 OFFSET 20` | `.find().sort({ createdAt: -1 }).skip(20).limit(10)` (prefer range or keyset pagination) |
| Count | `SELECT COUNT(*) FROM orders WHERE status='paid'` | `db.orders.countDocuments({ status: 'paid' })` |
| DISTINCT | `SELECT DISTINCT status FROM orders` | `db.orders.distinct('status')` |
| GROUP BY + SUM | `SELECT customerId, SUM(total) FROM orders GROUP BY customerId` | `aggregate([{ $group: { _id: '$customerId', spent: { $sum: '$total' } } }])` |
| HAVING | `… HAVING SUM(total) > 1000` | add `{ $match: { spent: { $gt: 1000 } } }` **after** `$group` |
| WHERE before GROUP BY | `WHERE status='paid' GROUP BY …` | `{ $match: { status: 'paid' } }` **before** `$group` (can use an index) |
| LEFT JOIN | `FROM orders o LEFT JOIN customers c ON c.id = o.customerId` | `{ $lookup: { from: 'customers', localField: 'customerId', foreignField: '_id', as: 'customer' } }` |
| Unnest child rows | `JOIN order_items i ON i.order_id = o.id` | `{ $unwind: '$items' }` |
| Window: rank in group | `RANK() OVER (PARTITION BY c ORDER BY total DESC)` | `{ $setWindowFields: { partitionBy: '$customerId', sortBy: { total: -1 }, output: { r: { $rank: {} } } } }` |
| Top-N per group | `ROW_NUMBER() … WHERE rn <= 3` | `$group` with `$topN: { n: 3, sortBy: { total: -1 }, output: '$$ROOT' }` |
| INSERT | `INSERT INTO orders VALUES (…)` | `db.orders.insertOne({ … })` / `insertMany([…])` |
| UPDATE | `UPDATE orders SET status='shipped' WHERE _id=1` | `db.orders.updateOne({ _id: 1 }, { $set: { status: 'shipped' } })` |
| Increment | `SET qty = qty + 1` | `{ $inc: { qty: 1 } }` |
| UPSERT | `INSERT … ON CONFLICT DO UPDATE` | `updateOne(filter, update, { upsert: true })` |
| DELETE | `DELETE FROM orders WHERE status='cancelled'` | `db.orders.deleteMany({ status: 'cancelled' })` |
| Index | `CREATE INDEX ON orders (customerId, createdAt DESC)` | `db.orders.createIndex({ customerId: 1, createdAt: -1 })` |
| Unique | `UNIQUE (email)` | `createIndex({ email: 1 }, { unique: true })` |
| Explain | `EXPLAIN ANALYZE …` | `.explain('executionStats')` |
| Conditional claim (double-booking) | `UPDATE seats SET booked=1 WHERE id=21 AND booked=0` | `updateOne({ _id: 21, booked: false }, { $set: { booked: true } })`, then check `modifiedCount` |

**Gotchas to mention in interviews:**
- `$match` and `$sort` early in a pipeline can use indexes; after `$group` or `$unwind` they can't.
- `$lookup` is fine for occasional joins. If you need it on every read, embed the data or rethink the model.
- `skip()` gets slower as the page number grows, like `OFFSET`. Use keyset pagination: `{ createdAt: { $lt: lastSeen } }`.
- The ESR rule (Equality, Sort, Range) for compound indexes is MongoDB's version of "equality columns first, range column last".
