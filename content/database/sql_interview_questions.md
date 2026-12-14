# SQL Interview Practice Questions (Mid-Level, 3–8 Years)

How to use this file:
- Pair with `sql_refresher.md`.
- Attempt each question **before** reading the hint. Write the query, then test it on a tiny dataset with edge cases (NULLs, ties, duplicates, empty groups).
- Timebox: ~10 min for Section A, ~15 min for B, ~20 min for C. Practice saying your reasoning out loud.
- Difficulty: ⭐ warm-up · ⭐⭐ standard · ⭐⭐⭐ hard/senior-leaning.
- Hints describe **what a strong answer covers**, not the full query, so you still do the work. Dialect is PostgreSQL-flavored unless noted.

---

## Practice Schema

```sql
customers (customer_id PK, name, email, country, signup_date)
products  (product_id PK, name, category, price)
orders    (order_id PK, customer_id FK, order_date, status)        -- status: 'placed','shipped','cancelled','returned'
order_items (order_id FK, product_id FK, quantity, unit_price)     -- PK (order_id, product_id)
employees (employee_id PK, name, department_id FK, manager_id FK -> employees, salary, hire_date)
departments (department_id PK, name)
logins    (user_id, login_date)                                    -- may contain duplicates per day
events    (event_id PK, user_id, event_type, event_ts)
payments  (payment_id PK, order_id FK, amount, paid_at, method)
```

Load this into PostgreSQL/SQLite/MySQL locally (or use a free sandbox) and generate small seed data with deliberate edge cases.

---

## Section A: Core Fluency (Expect These in Every Screen)

**A1 ⭐** Return the second-highest salary in the company. Return NULL if it doesn't exist.
> *Hint:* Handle ties and the "only one distinct salary" case. Compare `DENSE_RANK`, `LIMIT/OFFSET` on `DISTINCT`, and a scalar subquery wrapped so empty → NULL.

**A2 ⭐** Find the Nth highest salary per department (N is a parameter).
> *Hint:* `DENSE_RANK() OVER (PARTITION BY ...)`. Discuss why `ROW_NUMBER` would be wrong with ties.

**A3 ⭐** List customers who have never placed an order.
> *Hint:* Solve with `NOT EXISTS` and with `LEFT JOIN ... IS NULL`. Explain why `NOT IN` is risky.

**A4 ⭐** Find duplicate emails in `customers` and how many times each appears.
> *Hint:* `GROUP BY ... HAVING COUNT(*) > 1`. Follow-up: case-insensitive duplicates (`LOWER(TRIM(email))`).

**A5 ⭐⭐** Delete duplicate customers by email, keeping the one with the earliest `signup_date` (lowest `customer_id` as tiebreaker).
> *Hint:* CTE with `ROW_NUMBER()`; delete `rn > 1`. Mention FK implications, running in a transaction, and taking a backup/`SELECT` preview first.

**A6 ⭐** Employees who earn more than their manager.
> *Hint:* Self join. Mention employees with NULL `manager_id`.

**A7 ⭐** Department name, headcount, and average salary, only for departments with more than 5 employees. Include departments with zero employees (show 0).
> *Hint:* `LEFT JOIN`, `COUNT(e.employee_id)` (not `COUNT(*)`), and `HAVING` vs. including empty departments: note the conflict between "more than 5" and "include zero" and ask the interviewer to clarify.

**A8 ⭐⭐** Total revenue per product category per month for 2026, excluding cancelled and returned orders.
> *Hint:* Multi-table join, `DATE_TRUNC`, sargable date range (`>= '2026-01-01' AND < '2027-01-01'`), status filter placement.

**A9 ⭐⭐** For each customer, show their first order date and most recent order date and the days between them.
> *Hint:* `MIN/MAX` aggregation; customers with one order; customers with zero orders (left join).

**A10 ⭐** What's the difference between `WHERE` and `HAVING`? Write a query that needs both.
> *Hint:* Execution order; filter rows first, then groups.

**A11 ⭐⭐** Using a `LEFT JOIN`, list all customers and their count of *shipped* orders (0 if none). A candidate wrote `WHERE o.status = 'shipped'` and lost customers. Explain and fix.
> *Hint:* Move the condition into `ON`, or use conditional aggregation.

**A12 ⭐** What's the difference between `COUNT(*)`, `COUNT(col)`, and `COUNT(DISTINCT col)`? Give an example where they differ.
> *Hint:* NULL handling.

---

## Section B: Window Functions and Analytical Queries

**B1 ⭐⭐** Top 3 highest-paid employees in each department (include ties for 3rd place).
> *Hint:* `DENSE_RANK() <= 3` vs `ROW_NUMBER() <= 3`; discuss the difference in output.

**B2 ⭐⭐** Show each order with a running total of the customer's lifetime spend, ordered by date.
> *Hint:* `SUM() OVER (PARTITION BY customer ORDER BY order_date, order_id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)`. Why add `order_id` as a tiebreaker? Why prefer `ROWS` over default `RANGE`?

**B3 ⭐⭐** Month-over-month revenue growth percentage.
> *Hint:* Aggregate by month in a CTE, then `LAG`. Guard divide-by-zero with `NULLIF`. First month → NULL.

**B4 ⭐⭐** 7-day moving average of daily revenue, including days with no sales.
> *Hint:* Missing days break the window. Generate a calendar (`generate_series`) and left join, then `ROWS BETWEEN 6 PRECEDING AND CURRENT ROW`. Discuss `ROWS` vs `RANGE INTERVAL`.

**B5 ⭐⭐** For each product, show its price, its category average price, and how far it deviates from that average.
> *Hint:* `AVG() OVER (PARTITION BY category)`; no `GROUP BY` needed.

**B6 ⭐⭐⭐** Find users with **at least 3 consecutive days of logins** (longest streak per user).
> *Hint:* Dedupe dates first; gaps-and-islands via `date - ROW_NUMBER()` grouping. Alternative with `LAG`. Discuss duplicates in `logins`.

**B7 ⭐⭐⭐** Sessionize events: a new session starts when the gap between a user's consecutive events exceeds 30 minutes. Output session id, start, end, event count.
> *Hint:* `LAG(event_ts)` → flag gap > 30 min → running `SUM` of flags = session number → aggregate.

**B8 ⭐⭐⭐** Cohort retention: for each signup month, what % of customers placed an order in month 0, 1, 2, 3 after signup?
> *Hint:* Cohort month via `DATE_TRUNC`; months-since via date arithmetic; denominator is cohort size (count customers, not orders). Watch for double counting multiple orders per customer.

**B9 ⭐⭐** Median order value (and 90th percentile).
> *Hint:* `PERCENTILE_CONT(0.5) WITHIN GROUP`. If unavailable (e.g., MySQL), use `ROW_NUMBER` + count approach. Explain why `AVG` is misleading for skewed data.

**B10 ⭐⭐** For each customer, find the product they bought most often (ties → most recent purchase).
> *Hint:* Aggregate to customer-product counts, then rank with a composite `ORDER BY`.

**B11 ⭐⭐⭐** Funnel analysis: from `events`, compute users who did `view` → `add_to_cart` → `purchase` **in that order**, with conversion rate at each step.
> *Hint:* Per-user `MIN(event_ts)` per event type, then compare timestamps (ordering matters), count with conditional aggregation. Ask whether time-window limits apply.

**B12 ⭐⭐** Find the difference between `ROW_NUMBER`, `RANK`, and `DENSE_RANK` using the set {100, 100, 90, 80}. Then say when you'd pick each.
> *Hint:* Outputs: 1,2,3,4 / 1,1,3,4 / 1,1,2,3. Dedupe → `ROW_NUMBER`; leaderboards with gaps → `RANK`; "Nth distinct value" → `DENSE_RANK`.

**B13 ⭐⭐** Explain why `LAST_VALUE(x) OVER (PARTITION BY g ORDER BY d)` often returns the current row's value, and how to fix it.
> *Hint:* Default frame ends at `CURRENT ROW` (and peers). Specify an explicit full frame.

---

## Section C: Advanced Querying, Data Quality, and Tricky Logic

**C1 ⭐⭐⭐** Given `employees(employee_id, manager_id)`, list every employee with their full management chain depth and path (`CEO > VP > Director > ...`). Guard against cycles.
> *Hint:* Recursive CTE; accumulate a path array/string; add cycle protection (path contains check or depth limit); mention `CYCLE` clause in PG14+.

**C2 ⭐⭐** Pivot monthly revenue so each month is a column (Jan…Dec) per category.
> *Hint:* Conditional aggregation. Explain why native `PIVOT` isn't portable and why columns must be known in advance (dynamic SQL if not).

**C3 ⭐⭐** Reverse of C2: unpivot columns into rows.
> *Hint:* `CROSS JOIN LATERAL (VALUES ...)` (PG), `UNPIVOT` (SQL Server/Oracle), or `UNION ALL`.

**C4 ⭐⭐⭐** Find pairs of products that are **frequently bought together** (appear in the same order), top 10 pairs by count.
> *Hint:* Self-join `order_items` with `a.product_id < b.product_id` to avoid mirrored/self pairs. Discuss the quadratic blow-up on large orders and mitigations (min support filter, sampling).

**C5 ⭐⭐** Orders where the sum of `payments` doesn't equal the sum of `order_items`.
> *Hint:* **Aggregate each side separately** in subqueries before joining (fan-out trap). Handle orders with no payments (full/left join + `COALESCE`). Decimal comparison.

**C6 ⭐⭐⭐** Identify overlapping date ranges: given `bookings(room_id, start_date, end_date)`, find all conflicting bookings.
> *Hint:* Overlap condition `a.start < b.end AND b.start < a.end`; `a.id < b.id` to dedupe; discuss `[start, end)` half-open intervals; PG `daterange` + exclusion constraint to *prevent* overlaps.

**C7 ⭐⭐⭐** Merge overlapping intervals into continuous ranges.
> *Hint:* Order by start, running `MAX(end)` over preceding rows via window, flag new group when `start > previous max end`, running sum for group id.

**C8 ⭐⭐** For each day in the last 30 days, show the number of new customers, including days with zero.
> *Hint:* Calendar table + left join; avoid timezone/`CURRENT_DATE` pitfalls.

**C9 ⭐⭐** Return the latest status per order from an `order_status_history(order_id, status, changed_at)` table.
> *Hint:* `ROW_NUMBER() ... = 1`, or `DISTINCT ON` (PG), or correlated subquery with `MAX`; compare performance and ties on identical timestamps.

**C10 ⭐⭐⭐** Implement **SCD Type 2** update logic for a customer dimension in a single `MERGE`/upsert flow (close the old row, insert the new row when attributes change).
> *Hint:* Compare incoming vs current (`is_current = true`) rows with NULL-safe comparison (`IS DISTINCT FROM`); set `valid_to`; insert new version; atomicity in one transaction.

**C11 ⭐⭐** Why does `SELECT * FROM t WHERE col NOT IN (SELECT x FROM u)` return nothing when `u.x` contains a NULL? Fix it.
> *Hint:* Three-valued logic; `NOT EXISTS`; or filter `WHERE x IS NOT NULL`.

**C12 ⭐⭐** Find customers whose **every** order was above $100 (not just one).
> *Hint:* Relational division thinking: `NOT EXISTS` order ≤ 100, or `HAVING MIN(total) > 100`. Exclude customers with no orders.

**C13 ⭐⭐** Return customers who bought **all** products in category 'Books'.
> *Hint:* Relational division: count distinct purchased books = total books in category.

**C14 ⭐⭐** Randomly sample 1,000 rows from a 100M-row table efficiently.
> *Hint:* `ORDER BY RANDOM()` is O(n log n). Use `TABLESAMPLE`, indexed random key ranges, or hash-mod sampling. Mention bias trade-offs.

**C15 ⭐⭐** Write a query that returns each customer's orders as a single JSON array (or comma-separated list).
> *Hint:* `JSON_AGG`/`JSON_ARRAYAGG`, `STRING_AGG`/`GROUP_CONCAT`/`LISTAGG`; ordering inside the aggregate; size limits.

---

## Section D: Performance and Query Tuning (Scenario-Based)

**D1 ⭐⭐** A query `SELECT * FROM orders WHERE customer_id = 42 ORDER BY order_date DESC LIMIT 20` takes 3 seconds on 200M rows. Walk through your diagnosis and fix.
> *Strong answer:* `EXPLAIN ANALYZE`, see seq scan + sort. Composite index `(customer_id, order_date DESC)` serves both filter and ordering (no sort). Verify with the plan; discuss write overhead, `SELECT *` vs covering index.

**D2 ⭐⭐** `WHERE YEAR(order_date) = 2026` is slow despite an index on `order_date`. Why? Fix it.
> *Strong answer:* Non-sargable function on the column. Rewrite as a range. Alternative: expression/functional index.

**D3 ⭐⭐** You have index `(a, b, c)`. Which of these use it effectively: `WHERE a=1`, `WHERE b=2`, `WHERE a=1 AND c=3`, `WHERE a=1 AND b>5 AND c=3`?
> *Strong answer:* Leftmost-prefix rule. `a`: yes. `b` alone: no (possibly skip-scan in Oracle/newer engines). `a, c`: uses `a` only for seeking, `c` as filter. Range on `b` stops seek usage for `c`.

**D4 ⭐⭐** Pagination with `OFFSET 1000000 LIMIT 20` is very slow. Why, and what's the alternative?
> *Strong answer:* DB must read and discard 1M rows. Keyset pagination with a deterministic unique ordering; trade-off: no random page jump.

**D5 ⭐⭐⭐** A report query joins five tables and was fast last month but is slow now with no code change. What do you check?
> *Strong answer:* Data growth, stale statistics, plan change (regression), parameter sniffing/generic plan, missing/bloated indexes, lock contention, memory/spill to disk, concurrent workload. Compare old vs new plans; use `pg_stat_statements`/Query Store/AWR.

**D6 ⭐⭐** `EXISTS` vs `IN` vs `JOIN` for filtering: when do they differ in performance and in results?
> *Strong answer:* Modern optimizers often produce the same plan. Results differ with duplicates (join multiplies rows) and NULLs (`NOT IN`). Prefer the one that expresses intent.

**D7 ⭐⭐⭐** Your table has 500M rows and queries mostly filter by date range. Describe a partitioning strategy and its pitfalls.
> *Strong answer:* Range partition by date; partition pruning needs the partition key in `WHERE`; easy archival (`DROP PARTITION`); pitfalls: unique constraints must include the partition key, too many partitions, cross-partition queries, skew.

**D8 ⭐⭐** When would you NOT add an index?
> *Strong answer:* Small tables, low-selectivity columns, write-heavy tables, columns rarely queried, already covered by a composite index prefix.

**D9 ⭐⭐⭐** Explain a covering index and show a case where it cuts latency drastically.
> *Strong answer:* Index-only scan avoids heap lookups; `INCLUDE` columns; visibility map caveat in PG; trade-off of larger index.

**D10 ⭐⭐** A nightly job updates 50M rows in one statement and locks the table for an hour. How do you redesign it?
> *Strong answer:* Batch in chunks (10k–100k) with commits, indexed batch key, throttling, off-peak, avoid long transactions (bloat/replication lag), or create-new-table-and-swap.

---

## Section E: Transactions, Concurrency, and Reliability

**E1 ⭐⭐** Explain the four isolation levels using a concrete bank-transfer or inventory example.
> *Strong answer:* Dirty/non-repeatable/phantom anomalies per level; default levels in your DB; MVCC vs lock-based.

**E2 ⭐⭐⭐** Two concurrent requests both read `stock = 1` and both decrement, leaving `-1`. How do you prevent overselling?
> *Strong answer:* Atomic conditional update (`UPDATE ... SET stock = stock - 1 WHERE id = ? AND stock > 0`, check rows affected), `SELECT ... FOR UPDATE`, optimistic version column, or serializable + retry. Compare throughput trade-offs.

**E3 ⭐⭐** What is a deadlock? Reproduce one with two transactions and describe how to prevent it.
> *Strong answer:* Tx1 locks A then B; Tx2 locks B then A. Fix: consistent lock order, shorter transactions, proper indexes, retry on deadlock error.

**E4 ⭐⭐⭐** Build a job queue table that multiple workers poll without processing the same job twice.
> *Strong answer:* `SELECT ... FOR UPDATE SKIP LOCKED LIMIT n` inside a transaction, status transitions, visibility timeouts/heartbeats for crashed workers, idempotent processing.

**E5 ⭐⭐** What is write skew? Give an example and a fix.
> *Strong answer:* On-call doctors example; snapshot isolation allows it; fix with serializable isolation, explicit locks, or a constraint/materialized invariant row.

**E6 ⭐⭐** Optimistic vs pessimistic locking: when do you choose each?
> *Strong answer:* Low contention → optimistic (version column, retries); high contention/critical sections → pessimistic. Discuss user-facing edit conflicts.

**E7 ⭐⭐** A long-running transaction is blocking others and causing bloat. How do you find and handle it?
> *Strong answer:* `pg_stat_activity`/`pg_locks`, `SHOW ENGINE INNODB STATUS`, `sys.dm_tran_locks`; identify blocker; terminate cautiously; fix app (idle-in-transaction timeouts, smaller transactions).

**E8 ⭐⭐** How do you make a multi-step data migration safe and reversible in production?
> *Strong answer:* Expand/contract pattern, backfill in batches, feature flags, dual writes then cutover, verify counts/checksums, rollback plan, avoid exclusive locks (`CREATE INDEX CONCURRENTLY`).

---

## Section F: Schema Design and Modeling

**F1 ⭐⭐** Design the schema for a ride-sharing app (riders, drivers, trips, payments, ratings). Identify keys, relationships, and key indexes.
> *Look for:* Clear entities, FK integrity, status enums/state machine, timestamp/time-zone handling, soft deletes, audit fields, indexes driven by access patterns (e.g., nearby drivers, trips by rider).

**F2 ⭐⭐** Model a many-to-many relationship between students and courses with enrollment date and grade.
> *Look for:* Junction table with composite PK (or surrogate + unique constraint); attributes on the relationship.

**F3 ⭐⭐** Normalize this table to 3NF: `(order_id, customer_id, customer_name, customer_city, product_id, product_name, qty)`.
> *Look for:* Identify partial and transitive dependencies; split into customers, products, orders, order_items.

**F4 ⭐⭐** When would you intentionally denormalize? Give two examples and the risks.
> *Look for:* Read-heavy dashboards, precomputed counters/aggregates; update anomalies; mitigation via triggers/jobs/materialized views.

**F5 ⭐⭐** Design a schema to store a product catalog with varying attributes per category (phones vs shoes).
> *Compare:* EAV (flexible but awkward/slow), JSONB column + GIN index, table-per-type, wide sparse table. Discuss querying, constraints, and validation.

**F6 ⭐⭐** How would you implement soft deletes, and what problems do they introduce?
> *Look for:* `deleted_at` column; unique constraints (use partial unique index where `deleted_at IS NULL`); every query must filter; FK/cascade implications; GDPR hard-delete needs.

**F7 ⭐⭐** UUID vs auto-increment BIGINT as primary key: trade-offs?
> *Look for:* Index locality/page splits (random UUIDv4), size, guessability, distributed generation, sortable alternatives (UUIDv7/ULID), exposing internal IDs.

**F8 ⭐⭐⭐** Design an audit log / history tracking for changes to critical tables.
> *Look for:* Trigger-based vs application-level vs CDC; storing before/after JSON; immutability; retention/partitioning; query patterns.

**F9 ⭐⭐⭐** Design a star schema for e-commerce analytics (fact_sales, dim_customer, dim_product, dim_date).
> *Look for:* Grain definition, surrogate keys, additive measures, SCD Type 2 on dimensions, conformed dimensions, why date dimension helps.

---

## Section G: Conceptual and Rapid-Fire Questions

Answer each in 30–60 seconds. Practice crisp definitions with one example.

1. `DELETE` vs `TRUNCATE` vs `DROP`: differences in logging, rollback, triggers, identity reset? *(DELETE removes chosen rows one by one, fires triggers, is fully logged and can be rolled back. TRUNCATE empties the whole table at once (deallocates pages), skips row triggers, usually resets identity; it is transactional in PostgreSQL and SQL Server but auto-commits in MySQL/Oracle. DROP removes the table and its definition.)*
2. `UNION` vs `UNION ALL`: when does using `UNION` accidentally hurt performance or correctness? *(UNION removes duplicates, which adds a sort or hash over the whole result: wasted work when the inputs can't overlap, and wrong when duplicates are meaningful (e.g. adding up amounts). Default to UNION ALL.)*
3. Clustered vs non-clustered index. What happens to secondary indexes in InnoDB? *(A clustered index stores the rows themselves in key order (one per table); a non-clustered index stores key plus a pointer to the row. In InnoDB the table is clustered on the primary key, and secondary indexes store the PK value, so lookups do two B-tree descents and a wide PK bloats every index.)*
4. What is a view? A materialized view? When use each? *(A view is a saved query, run each time it is read. A materialized view stores the result and must be refreshed. Use a view for reuse and access control, a materialized view for expensive aggregates that can be slightly stale.)*
5. Primary key vs unique key vs foreign key. *(Primary key: unique, not null, one per table, the row's identity. Unique key: unique, may allow NULLs, several allowed. Foreign key: references another table's key to enforce referential integrity.)*
6. What's a correlated subquery? How might you rewrite it? *(A subquery that references the outer row, so it logically runs once per outer row. Rewrite it as a JOIN plus GROUP BY, a window function, or EXISTS; modern optimizers often decorrelate it for you.)*
7. What is a CTE? Is it always materialized? (Depends on engine/version.) *(A named, temporary result defined with WITH for readability and recursion. Not always materialized: PostgreSQL 12+ inlines it unless you write MATERIALIZED or it is referenced several times; MySQL 8 and SQL Server usually inline it.)*
8. `CHAR` vs `VARCHAR` vs `TEXT`; `FLOAT` vs `DECIMAL` for money. *(CHAR is fixed-length and padded; VARCHAR is variable with a limit; TEXT is for long strings (in PostgreSQL VARCHAR and TEXT perform the same). Use DECIMAL/NUMERIC for money: FLOAT is binary and can't represent 0.10 exactly.)*
9. What does `SELECT DISTINCT` cost, and why is it often a code smell? *(It needs a sort or hash over the whole result. It is often a smell because duplicates usually come from a join that fans out, and DISTINCT hides that bug instead of fixing the join (use EXISTS or aggregate first).)*
10. What is SQL injection and how do you prevent it? *(Attacker-controlled input is concatenated into SQL and changes the query. Prevent it with parameterized queries or prepared statements, allow-lists for identifiers like ORDER BY columns, least-privilege DB users, and ORMs used correctly.)*
11. What's the difference between `RANK()` and `DENSE_RANK()`? *(Both give ties the same rank. RANK skips numbers after a tie (1, 1, 3); DENSE_RANK doesn't (1, 1, 2). ROW_NUMBER never ties.)*
12. What is cardinality/selectivity and why does it matter to the optimizer? *(Cardinality is the number of distinct values; selectivity is the fraction of rows a predicate matches. The optimizer uses them to estimate row counts and choose between index or seq scans and join algorithms; bad estimates mean bad plans.)*
13. What are table statistics and what happens if they're stale? *(Sampled distributions (row counts, distinct values, most-common values, histograms) the optimizer uses for estimates. When stale, estimates are off and it picks bad plans, such as nested loops over millions of rows. Fix with ANALYZE or autovacuum.)*
14. Explain `EXPLAIN` vs `EXPLAIN ANALYZE`. Why is the latter risky on `UPDATE`/`DELETE`? *(EXPLAIN shows the estimated plan without running it. EXPLAIN ANALYZE runs the query and shows actual rows and timings. On UPDATE or DELETE it really modifies data, so wrap it in BEGIN … ROLLBACK.)*
15. What is a stored procedure and when would you avoid one? *(Precompiled logic stored in the database. Avoid it when business logic belongs in versioned, testable application code, when portability matters, or when it hides heavy work; use it for set-based data-heavy operations or strict security boundaries.)*
16. What is a trigger? Name two legit uses and two dangers. *(Code that runs automatically on INSERT, UPDATE or DELETE. Legit uses: audit logging, maintaining updated_at or derived columns. Dangers: hidden side effects and surprises, slower writes, cascading triggers that are hard to debug.)*
17. Explain ACID and how a database achieves durability (WAL). *(Atomicity, Consistency, Isolation, Durability. Durability comes from the write-ahead log: changes are written and fsynced to the log before commit returns, and pages are flushed later; after a crash the log is replayed.)*
18. What is MVCC? What is the cost of it (vacuum/purge)? *(Multi-version concurrency control keeps old row versions so readers see a consistent snapshot without blocking writers. The cost is dead versions that must be cleaned up (VACUUM in PostgreSQL, purge in InnoDB), which causes bloat if it falls behind.)*
19. Replication lag: how does it cause bugs, and how do you mitigate (read-your-writes)? *(A read from a lagging replica returns stale data, for example a user not seeing their own update. Mitigate with read-your-writes routing to the primary after a write, waiting for the replica to catch up to the commit position, sticky sessions, or sync replication for critical paths.)*
20. Sharding vs partitioning vs replication. *(Partitioning splits a table into pieces on one server; sharding spreads data across servers to scale writes and storage; replication copies the same data to several servers for availability and read scale. They are often combined.)*
21. How do you handle time zones and daylight saving in stored timestamps? *(Store instants in UTC (timestamptz). Convert to local time only for display, using IANA zone names like Asia/Kolkata, not fixed offsets. For future local events like a 9 am meeting, store the local time plus the zone, because DST rules can change.)*
22. What is a surrogate key? When is a natural key better? *(A system-generated key with no business meaning (identity, UUID). A natural key is better when it is truly stable, unique and compact, such as an ISO country code or currency code.)*
23. How do you enforce "at most one active subscription per user" at the DB level? (Partial unique index.) *(A partial unique index: CREATE UNIQUE INDEX ON subscriptions (user_id) WHERE status = 'active'. MySQL has no partial indexes, so use a generated column that is NULL when inactive and put a unique index on it.)*
24. What is a self-join? Give two use cases. *(Joining a table to itself with aliases. Uses: employee-to-manager hierarchies, comparing rows within a table (consecutive days, pairs of customers in the same city).)*
25. What is the difference between a `CROSS JOIN` and an `INNER JOIN` without a condition? *(None in practice: an INNER JOIN with an always-true condition (ON 1=1) is a cartesian product, just like CROSS JOIN. CROSS JOIN states the intent; a missing join condition is usually a bug.)*

---

## Section H: Behavioral and Experience-Based (SQL-Flavored)

Mid-level interviews weigh real-world judgment. Prepare a **STAR-format** story (Situation, Task, Action, Result, with numbers) for each:

1. The slowest query you ever optimized: what was the diagnosis, the change, the before/after metrics?
2. A production incident involving locking, deadlocks, or a runaway query.
3. A schema migration that was risky: how did you reduce downtime and risk?
4. A time you pushed back on a schema or data model decision. What was the outcome?
5. Data quality issue (duplicates, orphaned rows, inconsistent data): how did you find root cause and prevent recurrence?
6. How you decided between an ORM-generated query and hand-written SQL.
7. A time you scaled a database (indexing → caching → read replicas → partitioning/sharding) and what you learned.

---

## Section I: Mini Mock Rounds (Timed)

**Mock 1: 45-minute screen**
- A3 (5 min) → A7 (8 min) → B1 (8 min) → B3 (10 min) → D2 (5 min) → G rapid-fire x4 (9 min)

**Mock 2: 60-minute technical round**
- A11 (8 min) → B2 (8 min) → B6 (15 min) → C5 (12 min) → D1 (10 min) → E2 (7 min)

**Mock 3: Senior-leaning deep dive**
- B7 (15 min) → C7 (15 min) → D5 (10 min) → E4 (10 min) → F9 (10 min)

**Self-scoring rubric (per question)**
| Criterion | Questions to ask yourself |
|---|---|
| Correctness | Does it handle NULLs, ties, duplicates, empty groups? |
| Clarity | Readable aliases, CTEs, consistent formatting? |
| Efficiency | Sargable predicates? Avoided fan-out? Indexes named? |
| Communication | Stated assumptions and trade-offs aloud? |
| Alternatives | Mentioned at least one other approach and why you chose yours? |

---

## Suggested 2-Week Study Plan

| Days | Focus |
|---|---|
| 1–2 | Section A + refresher §1–5 (joins, aggregation, NULLs) |
| 3–5 | Section B + refresher §6 (window functions, the highest-yield area) |
| 6–7 | Section C (tricky patterns, recursive CTEs, relational division) |
| 8–9 | Section D + refresher §10–11 (indexes, plans, tuning) on a real dataset with `EXPLAIN ANALYZE` |
| 10–11 | Section E + refresher §12 (transactions and concurrency); reproduce a deadlock yourself |
| 12 | Section F (design 2 schemas on paper) |
| 13 | Sections G + H (rapid-fire and stories out loud) |
| 14 | Timed mock rounds (Section I) |

**Practice platforms** (for extra reps): LeetCode Database, StrataScratch, DataLemur, HackerRank SQL, SQLZoo, Mode SQL tutorial, pgexercises.com.
