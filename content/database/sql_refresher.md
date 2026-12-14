# SQL Quick Refresher for Mid-Level Developer Interviews

Target: 3–8 years of experience. At this level, interviewers assume you know `SELECT` and `JOIN`. They probe **correctness on edge cases (NULLs, duplicates), window functions, performance reasoning, and transactions**. Examples use standard SQL; dialect notes are flagged (PostgreSQL / MySQL / SQL Server / Oracle).

---

## 1. Logical Query Execution Order

Written order is not execution order. This explains most "why can't I use this alias here?" questions.

```
1. FROM / JOIN      -- build the row source
2. WHERE            -- filter rows (no aggregates, usually no SELECT aliases)
3. GROUP BY         -- form groups
4. HAVING           -- filter groups (aggregates allowed)
5. SELECT           -- compute expressions, window functions, aliases
6. DISTINCT
7. ORDER BY         -- can use SELECT aliases
8. LIMIT / OFFSET / TOP / FETCH
```

**Interview takeaways**
- `WHERE` filters rows before grouping; `HAVING` filters after.
- Window functions run in step 5, so you can't filter on them in `WHERE`. Wrap in a CTE/subquery.
- `ORDER BY` can use aliases; `WHERE` generally can't (MySQL allows some exceptions in `HAVING`).

---

## 2. Joins

| Join | Returns |
|---|---|
| `INNER JOIN` | Only matching rows from both |
| `LEFT [OUTER] JOIN` | All left rows + matches (NULLs where no match) |
| `RIGHT [OUTER] JOIN` | Mirror of left |
| `FULL [OUTER] JOIN` | All rows from both (MySQL lacks it; emulate with `UNION`) |
| `CROSS JOIN` | Cartesian product (m × n rows) |
| Self join | Table joined to itself (hierarchies, comparing rows) |

**Common traps**
- **Filter in `ON` vs `WHERE` for outer joins.** A `WHERE right.col = 'x'` on a `LEFT JOIN` silently turns it into an inner join. Put right-table conditions in `ON` to keep unmatched left rows.
- **Fan-out:** Joining a one-to-many then aggregating inflates sums. Aggregate first in a subquery/CTE, then join.
- **Anti-join** (rows in A with no match in B): prefer `NOT EXISTS` or `LEFT JOIN ... WHERE b.id IS NULL`. Avoid `NOT IN` if the subquery can return NULL (see §4).
- **Semi-join** (rows in A that have a match, no duplication): `EXISTS`.

```sql
-- Customers with no orders
SELECT c.customer_id
FROM customers c
WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.customer_id);
```

---

## 3. Aggregation and Grouping

- Aggregates: `COUNT, SUM, AVG, MIN, MAX` (+ `STRING_AGG`/`GROUP_CONCAT`/`LISTAGG`).
- Every non-aggregated column in `SELECT` must be in `GROUP BY` (MySQL with `ONLY_FULL_GROUP_BY` off is lenient and returns arbitrary values, a classic gotcha).
- `COUNT(*)` counts rows; `COUNT(col)` skips NULLs; `COUNT(DISTINCT col)` counts unique non-NULLs.
- `AVG(col)` ignores NULLs, which may differ from what the business wants.
- Conditional aggregation (pivot-like, very common in interviews):

```sql
SELECT
  department_id,
  COUNT(*)                                          AS headcount,
  SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active_count,
  AVG(salary) FILTER (WHERE status = 'active')       AS avg_active_salary  -- PostgreSQL
FROM employees
GROUP BY department_id
HAVING COUNT(*) > 5;
```

- Advanced grouping: `ROLLUP`, `CUBE`, `GROUPING SETS` for subtotals.

---

## 4. NULL Semantics (Three-Valued Logic)

- NULL means *unknown*. `NULL = NULL` → UNKNOWN (not true). Use `IS NULL` / `IS NOT NULL`.
- `WHERE` keeps only rows where the condition is TRUE (UNKNOWN is dropped).
- `NULL + 5` → NULL. `'abc' || NULL` → NULL (except Oracle treating `''` as NULL).
- `NOT IN (1, 2, NULL)` → never TRUE → returns **zero rows**. Use `NOT EXISTS`.
- `COALESCE(a, b, c)` returns first non-NULL; `NULLIF(a, b)` returns NULL if equal (handy to avoid divide-by-zero: `x / NULLIF(y, 0)`).
- `ORDER BY` NULL placement differs: PostgreSQL/Oracle NULLs sort *last* ascending; MySQL/SQL Server sort them *first*. Use `NULLS FIRST/LAST` where supported.
- `UNIQUE` constraints: most DBs allow multiple NULLs; SQL Server allows only one.
- `DISTINCT`/`GROUP BY` treat NULLs as equal to each other.

---

## 5. Subqueries, CTEs, and Set Operations

**Subquery types**
- Scalar (one value), row, table (derived table in `FROM`), correlated (references outer query, conceptually runs per outer row, though optimizers often rewrite it).
- `IN` vs `EXISTS`: usually equivalent in modern optimizers; `EXISTS` is NULL-safe and short-circuits.

**CTEs (`WITH`)**
- Improve readability, allow reuse within a statement.
- PostgreSQL 12+ inlines non-recursive CTEs by default (use `MATERIALIZED` to force). Older versions and some engines treat them as optimization fences.
- **Recursive CTE** for hierarchies and graphs:

```sql
WITH RECURSIVE org AS (
  SELECT employee_id, manager_id, name, 1 AS depth
  FROM employees WHERE manager_id IS NULL
  UNION ALL
  SELECT e.employee_id, e.manager_id, e.name, o.depth + 1
  FROM employees e
  JOIN org o ON e.manager_id = o.employee_id
)
SELECT * FROM org;
```
(SQL Server/Oracle omit the `RECURSIVE` keyword.)

**Set operations**
- `UNION` (dedupes, sorts/hashes, slower) vs `UNION ALL` (keeps duplicates, faster). Default to `UNION ALL` unless you need dedupe.
- `INTERSECT`, `EXCEPT` (`MINUS` in Oracle). Column count and compatible types must match.

---

## 6. Window Functions (Highest-Value Topic)

Syntax:
```sql
function() OVER (
  PARTITION BY ...      -- reset per group (optional)
  ORDER BY ...          -- ordering within partition
  ROWS|RANGE BETWEEN ...-- frame (optional)
)
```
Unlike `GROUP BY`, window functions **do not collapse rows**.

| Category | Functions |
|---|---|
| Ranking | `ROW_NUMBER()`, `RANK()`, `DENSE_RANK()`, `NTILE(n)` |
| Offset | `LAG(col, n, default)`, `LEAD(...)`, `FIRST_VALUE`, `LAST_VALUE`, `NTH_VALUE` |
| Aggregate | `SUM/AVG/COUNT/MIN/MAX() OVER (...)` |
| Distribution | `PERCENT_RANK`, `CUME_DIST` |

**Ranking differences** (values 100, 100, 90):
- `ROW_NUMBER` → 1, 2, 3 (unique, arbitrary tie-break)
- `RANK` → 1, 1, 3 (gaps)
- `DENSE_RANK` → 1, 1, 2 (no gaps)

**Frames**
- Default frame with `ORDER BY` is `RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW`, so ties are treated as peers. `LAST_VALUE` with the default frame often "doesn't work" for this reason; specify `ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING`.
- `ROWS` = physical row offsets; `RANGE` = value-based peers.

**Canonical patterns**
```sql
-- Top-N per group
SELECT * FROM (
  SELECT e.*, ROW_NUMBER() OVER (PARTITION BY dept_id ORDER BY salary DESC) AS rn
  FROM employees e
) t WHERE rn <= 3;

-- Running total
SUM(amount) OVER (PARTITION BY customer_id ORDER BY order_date
                  ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)

-- 7-day moving average
AVG(amount) OVER (ORDER BY day ROWS BETWEEN 6 PRECEDING AND CURRENT ROW)

-- Month-over-month change
amount - LAG(amount) OVER (ORDER BY month)

-- Deduplicate keeping latest
ROW_NUMBER() OVER (PARTITION BY email ORDER BY updated_at DESC) = 1
```

---

## 7. Data Types, Dates, and Strings (Practical Bits)

- Money: use `DECIMAL/NUMERIC`, never `FLOAT`.
- Dates: know `DATE_TRUNC` (PG), `DATEADD/DATEDIFF` (SQL Server), `DATE_ADD/DATEDIFF` (MySQL), `TRUNC` (Oracle), `EXTRACT(part FROM ts)`.
- Beware time zones: store UTC (`TIMESTAMPTZ` in PG).
- Range queries on timestamps: prefer `>= '2026-01-01' AND < '2026-02-01'` over `BETWEEN` with end-of-day hacks. It's index-friendly and avoids the boundary bug.
- Don't wrap indexed columns in functions in `WHERE` (`WHERE YEAR(created_at) = 2026` kills index use); rewrite as a range.
- `LIKE 'abc%'` can use a B-tree index; `LIKE '%abc'` generally cannot.
- `CASE` expression: evaluates top to bottom, first match wins; works in `SELECT`, `ORDER BY`, `GROUP BY`, and inside aggregates.

---

## 8. DDL, Constraints, and Keys

- **Constraints:** `PRIMARY KEY`, `FOREIGN KEY` (with `ON DELETE CASCADE | SET NULL | RESTRICT`), `UNIQUE`, `NOT NULL`, `CHECK`, `DEFAULT`.
- **Surrogate vs natural key:** surrogate (identity/UUID) is stable and compact; natural key carries business meaning but may change. UUIDv4 as clustered PK causes random inserts and page splits (consider UUIDv7/ULID or sequential IDs).
- `DELETE` (row-by-row, logged, `WHERE`-able, fires triggers) vs `TRUNCATE` (fast, resets identity, minimal logging; transactional in PG/SQL Server but not in MySQL/Oracle) vs `DROP` (removes object).
- **Upsert:** PG `INSERT ... ON CONFLICT DO UPDATE`; MySQL `ON DUPLICATE KEY UPDATE`; SQL Server/Oracle/PG15+ `MERGE`.
- Views vs materialized views: a view is a stored query; a materialized view stores results and needs refresh.
- Safe schema change in production: add nullable column → backfill in batches → add constraint (`NOT VALID` then `VALIDATE` in PG) → enforce. Avoid long table locks.

---

## 9. Normalization and Modeling

| Form | Rule (informal) |
|---|---|
| 1NF | Atomic values, no repeating groups |
| 2NF | 1NF + no partial dependency on part of a composite key |
| 3NF | 2NF + no transitive dependency (non-key depends only on the key) |
| BCNF | Every determinant is a candidate key |

- Mnemonic: "every non-key attribute depends on the key, the whole key, and nothing but the key."
- **Denormalize deliberately** for read-heavy/analytics (fewer joins) at the cost of update anomalies.
- Relationships: 1:1, 1:N (FK on the many side), M:N (junction table with composite key).
- **OLTP vs OLAP:** OLTP = normalized, many small transactions, row-store. OLAP = star/snowflake schema (fact + dimension tables), large scans, columnar storage.
- **SCD (Slowly Changing Dimensions):** Type 1 overwrite, Type 2 new row with `valid_from/valid_to/is_current`, Type 3 previous-value column.

---

## 10. Indexes

**How a B-tree index helps:** turns a full scan (O(n)) into a lookup (O(log n)), at the cost of slower writes and extra storage.

| Concept | Notes |
|---|---|
| Clustered | Defines physical row order (SQL Server, InnoDB PK). One per table. |
| Non-clustered / secondary | Separate structure pointing to rows (or to PK in InnoDB, causing a second lookup). |
| Composite | Order matters: **leftmost prefix rule**. Index `(a, b, c)` serves `a`, `a,b`, `a,b,c`, not `b` alone. |
| Covering | Index contains all columns the query needs, so no table lookup (`INCLUDE` in PG/SQL Server). |
| Partial/filtered | Index only a subset of rows (`WHERE status = 'open'`). |
| Unique | Enforces uniqueness. |
| Other types | Hash (equality only), GIN/GiST (full-text, JSON, arrays), BRIN (huge naturally-ordered tables), bitmap (Oracle, low-cardinality), full-text. |

**Composite index design:** equality columns first, then range column, then sort columns (the "ESR" idea: Equality, Sort, Range, roughly).

**When an index is NOT used**
- Function/expression on the column (`WHERE LOWER(email) = ...`; fix with an expression index).
- Implicit type conversion (comparing string column to number).
- Leading wildcard `LIKE '%x'`.
- Low selectivity (optimizer prefers a scan, e.g., boolean column).
- Stale statistics.
- `OR` across different columns (may need a union rewrite).

**Trade-off:** each extra index slows `INSERT/UPDATE/DELETE` and uses space. Index based on real query patterns, and drop unused ones.

---

## 11. Query Execution and Performance Tuning

**Workflow:** measure → read the plan → find the cost driver → fix → re-measure.

- `EXPLAIN` (estimated) vs `EXPLAIN ANALYZE` (actually runs; real timings and row counts). PG: `EXPLAIN (ANALYZE, BUFFERS)`.
- **Plan red flags:**
  - Seq/Full table scan on a large table with a selective filter.
  - Estimated rows vs actual rows wildly different → stale stats (`ANALYZE`/`UPDATE STATISTICS`).
  - Nested loop with a huge outer set; sort spilling to disk; hash join spilling.
  - Key/RID lookups repeated millions of times.
- **Join algorithms:** Nested Loop (small outer + indexed inner), Hash Join (large unsorted equality joins), Merge Join (pre-sorted inputs).
- **Practical tuning checklist**
  1. Select only needed columns (avoid `SELECT *`; it blocks covering indexes).
  2. Filter early; make predicates **sargable** (search-argument-able).
  3. Replace correlated subqueries with joins/window functions where it helps.
  4. Avoid `DISTINCT` as a band-aid for bad joins.
  5. Prefer `UNION ALL` to `UNION`.
  6. Batch large writes; avoid row-by-row loops (N+1 in app code).
  7. **Keyset (seek) pagination** instead of large `OFFSET`:
     `WHERE (created_at, id) < (:last_created, :last_id) ORDER BY created_at DESC, id DESC LIMIT 50`
  8. Partition very large tables (range/hash/list) for pruning and maintenance.
  9. Use connection pooling; avoid long-held transactions.
  10. Consider caching/read replicas/materialized views for hot reads.
- **Parameter sniffing** (SQL Server) and **generic vs custom plans** (PG prepared statements): a plan cached for one parameter can be bad for another.

---

## 12. Transactions, ACID, Isolation, and Locking

**ACID:** Atomicity (all or nothing), Consistency (constraints hold), Isolation (concurrent txns don't interfere), Durability (committed data survives crashes, via WAL/redo log).

**Anomalies**
- *Dirty read*: reading uncommitted data.
- *Non-repeatable read*: same row read twice gives different values.
- *Phantom read*: same query returns a different set of rows.
- *Lost update*: two txns overwrite each other's change.
- *Write skew*: two txns read overlapping data, write disjoint rows, violating an invariant (e.g., two on-call doctors both go off-call).

| Isolation level | Dirty | Non-repeatable | Phantom |
|---|---|---|---|
| Read Uncommitted | possible | possible | possible |
| Read Committed (PG/Oracle/SQL Server default) | no | possible | possible |
| Repeatable Read (MySQL InnoDB default) | no | no | possible* |
| Serializable | no | no | no |

*PG's Repeatable Read (snapshot isolation) prevents phantoms but still allows write skew; InnoDB uses gap/next-key locks.

**Concurrency control**
- **MVCC** (PG, InnoDB, Oracle): readers don't block writers; each txn sees a snapshot. Cost: dead tuples and vacuuming (PG).
- **Pessimistic locking:** `SELECT ... FOR UPDATE` (`SKIP LOCKED` is great for job queues; `NOWAIT` fails fast).
- **Optimistic locking:** version column; `UPDATE ... WHERE id = ? AND version = ?`; check rows affected.
- **Deadlock:** circular lock wait. DB detects and kills one victim. Prevent by consistent lock ordering, short transactions, proper indexes (fewer rows locked).
- Idempotency and retries: wrap in retry logic for serialization failures/deadlocks.

---

## 13. Stored Procedures, Functions, Triggers, Views

- **Function** returns a value and can be used in queries; **procedure** performs actions and is invoked with `CALL/EXEC` and can manage transactions (in many engines).
- **Triggers:** run on `INSERT/UPDATE/DELETE`; useful for audit but hidden logic, harder to debug, can hurt bulk performance.
- **Pros of procs:** fewer round trips, centralized logic, permission control. **Cons:** harder to version/test, vendor lock-in, logic split from application.
- **SQL injection prevention:** parameterized queries/prepared statements, least-privilege DB accounts, never concatenate user input into SQL.

---

## 14. Scaling and Architecture Concepts

- **Replication:** primary/replica (async → replica lag, stale reads; sync → latency cost). Read-your-writes problem.
- **Sharding:** split data across nodes by key. Trade-offs: cross-shard joins/transactions, hot shards, resharding pain.
- **Partitioning** (within one DB) vs **sharding** (across DBs).
- **CAP/PACELC:** distributed systems trade consistency vs availability under partition (and latency vs consistency otherwise).
- **SQL vs NoSQL:** choose by access patterns, consistency needs, schema flexibility, scale. Modern PG handles JSONB well, so "SQL vs NoSQL" is rarely binary.
- **OLAP engines:** columnar (Redshift, BigQuery, Snowflake, ClickHouse): great at scans/aggregates, poor at point updates.
- **Backup/recovery:** full + incremental + WAL/binlog for point-in-time recovery; know RPO/RTO.

---

## 15. High-Frequency Pattern Cheat Sheet

| Problem | Go-to technique |
|---|---|
| Nth highest value | `DENSE_RANK() OVER (ORDER BY x DESC) = N` (or `LIMIT 1 OFFSET N-1` with `DISTINCT`) |
| Top-N per group | `ROW_NUMBER()` + `PARTITION BY` |
| Find duplicates | `GROUP BY cols HAVING COUNT(*) > 1` |
| Delete duplicates (keep one) | CTE with `ROW_NUMBER()`, delete `rn > 1` |
| Rows with no match | `NOT EXISTS` / `LEFT JOIN ... IS NULL` |
| Running total / moving avg | `SUM/AVG OVER (ORDER BY ... ROWS ...)` |
| Previous/next row compare | `LAG` / `LEAD` |
| Consecutive streaks (gaps & islands) | `date - ROW_NUMBER()` grouping key, or `LAG` flag + running sum |
| Pivot rows → columns | Conditional aggregation (`SUM(CASE WHEN ...)`) |
| Hierarchy traversal | Recursive CTE |
| Cumulative % / share of total | `x / SUM(x) OVER ()` |
| Median | `PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY x)` |
| Compare to group average | `AVG(x) OVER (PARTITION BY g)` |
| Retention / cohort | Self-join or `MIN(date) OVER (PARTITION BY user)` as cohort key |
| Sessionization | `LAG` time gap > threshold → flag → running sum = session id |

**Gaps and islands template**
```sql
SELECT user_id, MIN(login_date) AS streak_start, MAX(login_date) AS streak_end, COUNT(*) AS days
FROM (
  SELECT user_id, login_date,
         login_date - (ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY login_date)) * INTERVAL '1 day' AS grp
  FROM (SELECT DISTINCT user_id, login_date FROM logins) d
) t
GROUP BY user_id, grp;
```

---

## 16. Interview Day Tips

1. **Clarify first:** duplicates? NULLs? ties? date boundaries? expected scale?
2. **State assumptions aloud** and write a small sample dataset to test edge cases.
3. **Build incrementally:** get the core join right, then add aggregation/windowing.
4. **Name your approach and trade-offs** ("`NOT EXISTS` over `NOT IN` because of NULLs").
5. **Mention performance** unprompted: indexes you'd add, how you'd verify with `EXPLAIN`.
6. **Know your dialect** and say which you're using; mention differences when relevant.
7. **Discuss real experience:** a slow query you fixed, a deadlock you debugged, a migration you ran safely. Mid-level interviews reward war stories with measurable outcomes.
8. If stuck, talk through the brute-force version, then optimize.
