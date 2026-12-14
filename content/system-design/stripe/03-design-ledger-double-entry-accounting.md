---
title: Design a Ledger / Double-Entry Accounting System
summary: Record every money movement as immutable, balanced debits and credits across currencies, with balances that stay correct under high write volume and reconcile against banks.
level: Hard
topics: [Double-entry accounting, Event sourcing, Sharding, Immutability, Reconciliation, Multi-currency]
---

## Clarify requirements

**Interviewer:** Design the ledger for a payments company. Every movement of money, like a charge, fee, refund or payout, has to be recorded.

**You:** OK. Who writes to it, and who reads from it? I'm assuming the payment, refund and payout services write, and that the readers are merchant balance displays, the payout system and finance.

**Interviewer:** Right. And the payout system must not pay a merchant more than they have.

**You:** That's important: it means at least some balance reads must be strongly consistent, not a dashboard number that lags. Is that only for payouts, or for every balance read?

**Interviewer:** Payouts and anything that moves money out need exact balances. Dashboards can lag a few seconds.

**You:** Multi-currency? Does a merchant hold balances in several currencies, and do we convert?

**Interviewer:** Yes to both. A merchant can hold USD and EUR balances, and we do FX conversion when they're paid out in a different currency.

**You:** Scale?

**Interviewer:** Around 5,000 money-moving transactions a second at peak, each with a handful of entries.

**You:** And audit: how long do we keep records, and can anything be edited?

**Interviewer:** Keep them at least 7 years. Nothing is ever edited or deleted.

**You:** Last one: do we reconcile against external sources, like processor settlement reports and bank statements?

**Interviewer:** Yes, daily.

**You:** So here's the scope.

- **Functional:** post transactions made of debit and credit entries that must balance; query balances and entry history per account; reverse transactions; support many currencies and FX; reconcile against processors and banks daily.
- **Non-functional:** the invariant "every transaction sums to zero per currency" can never be violated; exactly-once posting; strongly consistent balances for money-out decisions; immutable history kept 7+ years; ~5k transactions/sec peak.

**Interviewer:** Correct.

> **Coach:** Separating "balances that gate money leaving" from "balances for display" early lets you use cheap, eventually consistent reads for 99% of traffic and pay for strong consistency only where it matters.

## Estimate scale

**You:** Numbers:

| Quantity | Working | Result |
|----------|---------|--------|
| Transactions | 5k / sec peak, ~2k / sec avg | ~170M / day |
| Entries | ~4 per transaction (charge, fee, tax, reserve) | ~20k / sec peak, ~700M / day |
| Storage | 700M × ~200 bytes with indexes | ~140 GB / day, ~50 TB / year |
| 7-year retention | 50 TB × 7 | ~350 TB |

**You:** Twenty thousand entry inserts a second won't fit one Postgres primary comfortably, so we shard. 350 TB over 7 years means old entries move to cheaper storage, but stay queryable for audits. The tricky part isn't volume but **contention**: some accounts, like our own fee revenue account, are touched by nearly every transaction.

## API design

**You:** The ledger is an internal service.

```text
POST /v1/ledger/transactions
  { "idempotency_key": "charge:ch_123:capture",
    "effective_at": "2026-12-13T10:00:00Z",
    "external_ref": "ch_123",
    "entries": [
      { "account": "merchant:m_9:pending:usd", "amount": -9700, "currency": "usd" },
      { "account": "platform:fees:usd",        "amount":   -300, "currency": "usd" },
      { "account": "platform:receivable:usd",  "amount": 10000, "currency": "usd" } ] }
  -> 201 { "txn_id": "lt_8f2", "seq": 99182733 }
  -> 422 if entries don't sum to zero per currency

GET /v1/ledger/accounts/{id}/balance?consistency=strong|eventual
GET /v1/ledger/accounts/{id}/entries?cursor=...&limit=100
POST /v1/ledger/transactions/{id}/reverse  { "idempotency_key": "...", "reason": "..." }
```

**You:** Amounts are signed 64-bit integers in minor units. I'm using the convention that debits are positive and credits negative, so "balanced" just means the sum per currency is zero. Each currency has an exponent: 2 for USD, 0 for JPY, 3 for KWD. The idempotency key is deterministic from the business event, so a retried capture can't post twice.

## Data model

**You:** Four tables.

```text
accounts      id, owner_id, type (asset|liability|revenue|expense|equity),
              currency, normal_side (debit|credit), created_at
transactions  id, idempotency_key UNIQUE, effective_at, recorded_at,
              external_ref, reverses_txn_id, prev_hash, hash
entries       id, txn_id, account_id, amount bigint, currency, seq
balances      account_id PK, amount bigint, last_seq, version
```

**You:** Entries are insert-only. `balances` is a projection of entries, maintained in the same transaction for normal accounts. The source of truth is the entries; the balance is a cache we can rebuild.

**You:** For storage I'd use a sharded relational database, such as Postgres with application-level sharding, or a distributed SQL database like CockroachDB or Spanner. We need multi-row ACID: a transaction's entries and balance updates commit together or not at all. The shard key is the **owner**, usually the merchant, so all of one merchant's accounts live together. I'll explain how transactions that span owners work in a moment.

## High-level design

**You:** Here's the overall shape.

```text
 payments / refunds / payouts services
          |  post(txn, idempotency_key)
          v
 +-------------------+       +--------------------------------+
 | Ledger API        |------>| Ledger shards (by owner)       |
 | validate sum = 0, |       |  transactions, entries (append)|
 | route by owner    |       |  balances (projection)         |
 +-------------------+       +---------------+----------------+
          ^                                  | CDC / outbox
          | strong balance                   v
 +-------------------+               +---------------+
 | Payout service    |               | Kafka         |
 +-------------------+               +-------+-------+
                                             |
              +------------------------------+-------------+
              v                              v             v
      +---------------+          +-----------------+  +-----------+
      | Read replicas |          | Reconciliation  |  | Warehouse |
      | (dashboards)  |          | vs bank / PSP   |  | + archive |
      +---------------+          +-----------------+  +-----------+
```

**You:** **Write path:** a service posts a transaction. The API validates that entries sum to zero per currency, that accounts exist and currencies match the accounts. It routes to the owner's shard. In one database transaction it inserts the transaction row (the unique idempotency key rejects duplicates), inserts entries, and updates each affected balance row with a version check. Then it commits and returns.

**You:** **Read path:** strong balance reads go to the shard primary and read the `balances` row. Dashboards read from replicas. History pages use the `(account_id, seq)` index with cursor pagination.

**Interviewer:** Why store a balance at all? You could sum the entries.

**You:** For an active merchant, that's millions of rows per read. Summing is the audit check, not the read path. But the stored balance must never be written independently; it only changes in the same transaction as entries. A nightly job recomputes sums per account and alerts on any difference, which would mean a bug.

> **Coach:** "The entries are the truth and the balance is a projection" is the sentence interviewers want to hear. It shows you know which data you can rebuild and which you can't.

## Deep dive: Consistency at scale

**Interviewer:** Two problems. A charge touches the merchant's account and your platform fee account, which is on a different shard. And that fee account gets hit by every transaction. How do you handle both?

**You:** They have the same fix. I'd **give each shard its own copy of every platform account**. So "platform fees USD" is really 256 sub-accounts, one per shard. A charge for merchant 9 posts to merchant 9's accounts and to shard 9's fee sub-account, all in one local ACID transaction. The global fee balance is the sum of the sub-accounts, which finance reads from the warehouse. That removes cross-shard transactions for the common case and removes the hot row, because each sub-account only sees its shard's traffic.

**Interviewer:** Some transactions really do cross owners, like a platform transferring money to another merchant.

**You:** Then I'd split it into two balanced transactions linked by a transfer ID, using a clearing account:

1. On shard A: debit merchant A (we now owe them less), credit `clearing:shard_A_to_B`. Balanced and committed locally, with an outbox row saying "post leg 2".
2. A relay posts leg 2 on shard B: debit `clearing:shard_A_to_B`, credit merchant B, with idempotency key `transfer:T:leg2`.

**You:** Each leg balances on its own, so the invariant holds at every instant. Between the two commits, the money sits visibly in a clearing account rather than vanishing. The relay retries until leg 2 succeeds, and the idempotency key makes retries safe. A monitor checks that clearing accounts net to zero after a few seconds; a nonzero clearing balance older than a minute pages someone. This is saga-style instead of two-phase commit, and it's how bank ledgers handle in-transit money anyway.

| Option | Atomic? | Cost |
|--------|---------|------|
| 2PC across shards | Yes | Blocking on coordinator failure; locks held across shards |
| Distributed SQL (Spanner-style) | Yes | Higher write latency, but simpler code |
| Two local legs plus clearing account | Each leg yes; whole transfer eventually | Needs relay and monitoring, but no distributed locks |

**Interviewer:** What about the payout check? Two payouts for the same merchant at the same time.

**You:** The payout service posts a transaction debiting the merchant's available balance. On the shard, that's an `UPDATE balances SET amount = amount + ? WHERE account_id = ? AND version = ?`, plus a check that the new balance doesn't overdraw an account that forbids it. Two concurrent payouts serialize on that row, and the second fails the check. Because the merchant's accounts are all on one shard, this is a cheap local row lock.

> **Coach:** The clearing-account trick is worth remembering. It keeps the double-entry invariant true at every instant without distributed transactions, and real accounting already works this way.

## Deep dive: Immutability, multi-currency and reconciliation

**Interviewer:** A fee was posted wrong. How do you fix it?

**You:** We never update or delete. We post a **reversal**: a new transaction with every entry negated, pointing at the original through `reverses_txn_id`, and then post the correct transaction. History shows the mistake and the fix. To enforce it, the ledger's database role has only `INSERT` on entries and transactions, and each transaction stores a hash of its contents and the previous transaction's hash on that shard. An auditor can verify the chain, so any tampering is evident.

**You:** I also keep two times: `effective_at`, when it happened economically, and `recorded_at`, when we wrote it. A settlement adjustment for last Tuesday gets last Tuesday's `effective_at`, so "balance as of Tuesday" can be computed both as we knew it then and as we know it now.

**Interviewer:** Multi-currency. A merchant has EUR and wants payout in USD.

**You:** Balances never mix currencies. Each account has one currency, and the invariant is checked per currency. A conversion is a transaction with legs in both currencies through FX accounts:

```text
EUR leg:  merchant:m_9:available:eur   +10000  (debit, EUR leaves merchant)
          platform:fx:eur              -10000
USD leg:  platform:fx:usd              +10850
          merchant:m_9:available:usd   -10850  (credit, at rate 1.0850)
```

**You:** EUR sums to zero, USD sums to zero. The rate and its source are stored on the transaction. Rounding happens once, at conversion, with a stated rule like banker's rounding to the minor unit, so we never accumulate fractions. The FX accounts' balances, valued at current rates, show our currency exposure and gains or losses.

**Interviewer:** And reconciliation?

**You:** Internally, two checks run continuously: the sum of all entries per currency across all shards is zero (the trial balance), and each stored balance equals the sum of its entries. Externally, every day we load processor settlement files and bank statements and match them to ledger entries by `external_ref`, amount and currency. Results fall into matched, missing on our side, missing on theirs, or amount mismatch. Unmatched items post into a suspense account so the books still balance, and they go to an operations queue with aging. A break older than a few days escalates. The goal is that every dollar in our bank account is explained by ledger entries, and vice versa.

## Bottlenecks and trade-offs

**You:** Where it strains:

- **Hot accounts:** handled by per-shard sub-accounts. If a single merchant is huge, their available balance account can also be split into N buckets, with payouts drawing from buckets in turn.
- **Write volume:** 20k entries/sec spread over 256 shards is under 100 per shard per second, which leaves lots of headroom for a 10× spike.
- **Storage growth:** entries older than 18 months move to partitioned cold tables or columnar files in object storage, with a compacted opening balance per account per period, so hot queries stay fast.
- **Relay lag:** cross-owner transfers sit in clearing longer, which is visible and alarmed, but never wrong.
- **Monitoring:** invariant violations (must be zero, and page on any), clearing-account age, balance-recompute mismatches, reconciliation break count and age, and posting p99.

**You:** Trade-offs I chose: owner-based sharding with per-shard platform sub-accounts, which complicates global reporting but avoids distributed transactions; sagas with clearing accounts instead of 2PC; and strict append-only, which costs storage but gives us a clean audit trail.

## Wrap-up

**Interviewer:** What would you add?

**You:** To recap: an append-only, double-entry ledger sharded by owner, where every transaction balances per currency and commits atomically with its balance projections. Platform accounts are split per shard to avoid cross-shard writes and hot rows, cross-owner transfers go through clearing accounts, and reversals replace edits. Continuous invariant checks and daily external reconciliation catch anything that slips through. Next I'd add holds and reservations as first-class objects for pending payouts, point-in-time balance snapshots for month-end close, and automatic matching rules learned from operations' manual reconciliations.

**Interviewer:** Good.

> **Coach:** Naming the invariant checks in the wrap-up is a good closer. Ledger interviewers care less about clever storage than about how you'd know the books are wrong.

## Cheat sheet

- **Core idea:** an append-only log of transactions, each a set of entries summing to zero per currency; balances are a rebuildable projection.
- **Money:** signed 64-bit integers in minor units, with per-currency exponents; never floats.
- **Numbers:** 5k txns/sec ≈ 20k entries/sec; ~50 TB/year; 7-year retention.
- **Sharding:** by owner, with platform accounts split into per-shard sub-accounts, so most transactions are single-shard and no row is globally hot.
- **Cross-shard:** two balanced legs through a clearing account plus an outbox relay, rather than 2PC.
- **Corrections:** reversal entries only; insert-only permissions and hash chaining for tamper evidence.
- **Reconciliation:** trial balance per currency, balance-versus-entries recompute, and daily matching against bank and processor files, with breaks posted to suspense.
- **Trap:** a mutable `balance` column updated on its own. Once it drifts from the entries, you can't prove which is right.
