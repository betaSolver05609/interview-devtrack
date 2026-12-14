---
title: Design Merchant Payment / Settlement System
summary: Pay restaurants and drivers their earnings net of commission, on schedules from weekly to instant, without ever losing, double-paying or failing to explain a cent.
level: Hard
topics: [Double-entry ledger, Idempotency, Reconciliation, Batch processing, State machines]
---

## Clarify requirements

**Interviewer:** Let's design the system that pays restaurants and drivers. Customers pay us for trips and orders; we need to pay out what each merchant and driver earned, minus our commission.

**You:** OK. Who's being paid, and on what schedule? Are restaurants and drivers on the same payout cycle, and do drivers get any kind of instant cash-out?

**Interviewer:** Restaurants get paid daily or weekly depending on their contract. Drivers get a weekly payout by default, and can cash out their available balance instantly up to a few times a day.

**You:** So we need both a batch path and a real-time path. How is the split computed? Is commission a flat percentage, or does it vary by merchant, city and promotion?

**Interviewer:** It varies. Restaurants negotiate rates, there are marketing programs that change the commission, and drivers have per-trip earnings plus incentives and tips.

**You:** What happens when money moves backwards: a customer gets refunded after we've already paid the restaurant?

**Interviewer:** You tell me.

**You:** I'd say we never claw back from a bank account directly. We post a negative adjustment to the merchant's balance and net it against future earnings. If the balance stays negative for weeks, it becomes a collections case. That means balances can go negative, and the payout logic has to handle that.

**Interviewer:** Fine. What else?

**You:** Scale and geography. How many earners, how many countries and currencies?

**Interviewer:** About 1 million merchants and 5 million drivers and couriers across 50 countries. Around 30 million completed trips and orders a day.

**You:** And compliance: do we own KYC, sanctions screening and tax reporting, or does another team?

**Interviewer:** You need to block payouts to anyone who fails KYC or sanctions, and produce the data for tax forms. Assume a separate identity team runs the actual checks.

**You:** Last one: when a merchant says "you underpaid me," what do they need?

**Interviewer:** An itemized statement, and a way to raise a dispute that support can resolve.

**You:** Here's what I have.

- **Functional:** compute each earner's share of every trip or order using versioned commission rules; record everything in a double-entry ledger; pay out on daily or weekly batches plus driver instant cash-out; handle refunds and adjustments, including negative balances; reconcile against processor and bank reports; produce statements, invoices and tax data; support disputes; block payouts for failed compliance checks.
- **Non-functional:** no money created or lost, so every ledger transaction balances; exactly-once effect for payouts; full audit trail retained for about 7 years; batch payouts finish within their window; instant cash-out in seconds; strong consistency on balances, while statements can lag by minutes.

**Interviewer:** Good.

> **Coach:** The refund-after-payout question is the one that shapes this design. It forces negative balances and netting, which a naive "compute and send" design gets wrong.

## Estimate scale

**You:** Let me size the ledger, since that's the core store.

| Quantity | Working | Result |
|----------|---------|--------|
| Settlement events | 30M / day ÷ 86,400 s | ~350 / sec avg, ~1,500 / sec peak |
| Ledger postings | ~8 postings per order (customer, merchant, driver, fees, tax) | ~240M / day, ~3k / sec avg |
| Ledger storage | 240M × ~250 bytes × 365 | ~22 TB / year, ~150 TB over 7 years |
| Weekly driver payouts | 5M earners | 5M payouts in one batch window |
| Instant cash-outs | assume 1M / day | ~12 / sec avg, ~100 / sec peak |

**You:** A few thousand ledger writes a second is comfortable for a sharded relational database, so raw throughput isn't the hard part. What matters is correctness: every posting must balance, be idempotent and be explainable years later. The other pressure point is the weekly batch: 5 million payouts in a few hours means about 500 a second to payment providers, which hit their own rate limits.

## API design

**You:** These are mostly internal APIs. The important property is that every write carries an idempotency key derived from its source.

```text
POST /ledger/transactions
  { "idempotencyKey": "order:o_812:settle:v1",
    "postings": [ { "account": "merchant:m_7:available", "amount": 1850,
                    "currency": "USD" },
                  { "account": "platform:clearing:USD", "amount": -1850,
                    "currency": "USD" } ] }
  -> 201 { "txnId": "t_..." }   | 200 same txnId on replay

POST /payouts/instant      (driver app)
  headers: Idempotency-Key
  { "accountId": "driver:d_42", "amount": 12000, "currency": "USD",
    "destination": "card_tok_..." }
  -> 202 { "payoutId": "p_...", "status": "PENDING" }

GET  /accounts/{id}/statement?from=...&to=...&cursor=...
POST /disputes   { "accountId": ..., "referenceId": "o_812", "reason": ... }
```

**You:** Amounts are integers in minor units, cents here, never floats. A replayed ledger request returns the original transaction instead of creating a second one.

## Data model

**You:** The ledger is four tables, with payouts and disputes alongside.

```text
accounts      (account_id, owner_id, type, currency, status)
transactions  (txn_id, idempotency_key UNIQUE, source_type, source_id,
               rule_version, created_at)
postings      (txn_id, account_id, amount_minor BIGINT, currency)
balances      (account_id, available, pending, version)
payouts       (payout_id, account_id, amount, currency, rail, status,
               provider_ref, batch_id, created_at, updated_at)
disputes      (dispute_id, account_id, reference_id, status, resolution_txn_id)
```

**You:** Postgres, sharded by `account_id`. The access patterns are "append a balanced transaction", "read an account's balance" and "list an account's history", which all key on the account. I want ACID transactions so the postings and the balance update commit together. Postings are append-only: corrections are new reversing transactions, never updates. Old partitions move to cheaper storage after a year but stay queryable for audit.

## High-level design

**You:** Here's the overall shape.

```text
 trip / order completed, refunds, tips (Kafka)
          |
          v
 +-------------------+   rules   +------------------+
 | Settlement engine |<----------| Commission rules |
 | (compute splits)  |           | (versioned)      |
 +---------+---------+           +------------------+
           | balanced txns
           v
 +-------------------+          +----------------------+
 | Ledger service    |<---------| Reconciliation       |
 | (Postgres shards) |  breaks  | engine               |
 +----+---------+----+          +----------+-----------+
      |         |                          ^ settlement files
      |         v                          |
      |  +----------------+   +------------+---------+
      |  | Payout service |-->| Provider adapters    |--> banks, card
      |  | (state machine)|   | (ACH, SEPA, push-to- |    networks
      |  +-------+--------+   |  card, local rails)  |
      |          ^            +----------------------+
      |          | allow / block
      v          |
 +-----------+  +------------------+
 | Statements|  | Compliance gate  |
 | invoices  |  | (KYC, sanctions) |
 +-----------+  +------------------+
```

**You:** **Settlement path:** when an order completes, the order service emits an event. The settlement engine looks up the commission rule version that was in effect at order time, computes the splits, and writes one balanced ledger transaction keyed by `order_id` plus event type. For a $30 order with a 25% commission and a $5 delivery fee, that's roughly: debit the customer-funds clearing account $35, credit the restaurant $22.50, credit platform revenue $7.50, credit the courier their delivery earning, and so on until it sums to zero.

**You:** **Payout path:** a scheduler wakes at each cut-off, selects accounts due for payout with a positive available balance and a passing compliance status, and creates payout records. The payout service moves each amount from `available` to an `in_transit` account in the ledger, then submits it through the right rail. When the provider confirms settlement, the in-transit amount moves to the bank clearing account. If the bank returns it, the amount goes back to available.

**Interviewer:** Why move it to an in-transit account at all? Why not just debit the balance when the bank confirms?

**You:** Because between submitting and confirming, which can be one to three days on ACH, the driver could cash out the same money instantly. Reserving it in the ledger before we submit is what prevents double payment. It also means that at any moment, the ledger can tell us exactly how much money is in flight per rail, which reconciliation needs.

> **Coach:** Modeling "money in flight" as its own ledger account is the senior move. It turns an asynchronous, multi-day process into balances you can check at any instant.

## Deep dive: Ledger and settlement correctness

**Interviewer:** Let's go deeper on the ledger. How do you guarantee you never double-settle an order?

**You:** Three layers.

1. **Idempotency at the source.** The settlement transaction's key is deterministic: `order:{id}:settle:v{n}`. Kafka delivers at least once, so the engine will see duplicates, but the unique constraint on `idempotency_key` turns the second insert into a no-op that returns the original transaction.
2. **Balanced or rejected.** The ledger service checks that the postings sum to zero per currency before committing. A bug in the commission code can produce a wrong split, but it can't create money.
3. **Immutable history.** If an order is later refunded or the commission was wrong, we post a new transaction, such as `order:{id}:refund:1`, that reverses or adjusts. Nothing is ever updated in place, so the history explains every balance.

**Interviewer:** Postings for one order touch the merchant, the driver and the platform. Those live on different shards. How is that one ACID transaction?

**You:** That's the real problem with sharding a ledger. The options:

| Option | How | Cost |
|--------|-----|------|
| Distributed transaction (2PC) | Coordinate commits across shards | Slow, and a stuck coordinator blocks balances |
| One global database | Everything on one primary | Simple, but the platform revenue account becomes a hot row |
| Per-shard clearing accounts | Each shard balances locally against its own clearing account; a sweeper nets clearing accounts | Local ACID, global balance is eventual |

**You:** I'd use per-shard clearing accounts. The settlement engine splits one logical transaction into per-shard legs, each of which balances against that shard's `platform:clearing` account, all sharing the same logical transaction ID and idempotency prefix. Each leg commits atomically on its own shard. A job then sums clearing accounts across shards every few minutes. They should total zero, and an outstanding leg shows up as a nonzero sum, which we retry or alert on.

**Interviewer:** What about the platform revenue account itself? Every order credits it.

**You:** That's a hot row: 1,500 updates a second on one balance would serialize on a row lock. I'd split it into, say, 64 sub-accounts, pick one by hashing the transaction ID, and sum them when reporting. Merchant and driver accounts don't have this problem, since even a busy restaurant does a few orders a minute.

**Interviewer:** And commission rules changing mid-week?

**You:** Rules are versioned with effective-from timestamps and never edited in place. The engine selects the version in force at order completion and writes `rule_version` on the transaction. So a statement can always show which rate applied, and recalculating an old order gives the same answer.

> **Coach:** Interviewers often push on "a ledger across shards." Naming the hot platform account and the clearing-account pattern shows you've actually thought about where the contention is.

## Deep dive: Payouts and reconciliation

**Interviewer:** Now the payouts. Batch versus instant, and what if a provider call times out?

**You:** Each payout is a small state machine:

```text
CREATED -> RESERVED -> SUBMITTED -> SETTLED
                           |   \--> RETURNED   (bank bounced it later)
                           \------> FAILED     (rejected up front)
```

**You:** **Batch:** at cut-off, a job enumerates due accounts shard by shard, creates payouts with key `payout:{account}:{cycle}`, reserves funds, and submits them through each rail's bulk interface, such as an ACH file or a SEPA batch, respecting the provider's rate limits. It's cheap per payout and easy to reconcile, because each batch has a control total.

**You:** **Instant:** the driver taps "cash out". We check the available balance, apply a daily limit and a fraud check, reserve funds, and call a push-to-card or real-time rail. It costs more per transfer, so we usually charge a small fee, which is itself a ledger posting.

**You:** On a timeout, the dangerous move is to resubmit. We send our `payout_id` as the provider's idempotency key or reference, so a retry with the same reference can't create a second transfer. If the provider doesn't support that, the payout goes to an `UNKNOWN` state and we query the provider's status API until it resolves. Funds stay reserved the whole time, so the driver can't spend them twice.

**Interviewer:** How do you know the money actually arrived?

**You:** Reconciliation, run as three-way matching each day:

1. **Ledger versus payout records:** every `SETTLED` payout has matching ledger postings, and `in_transit` equals the sum of open payouts.
2. **Payout records versus provider reports:** match on our reference, amount and currency from the processor's settlement file.
3. **Provider versus bank statement:** the cash that actually left our bank account matches what the provider says it sent.

**You:** Unmatched items become "breaks". Timing breaks, where the bank posts a day later, auto-clear if they match within a few business days. Amount mismatches or unknown references open an investigation case and alert finance. Returns from the bank, such as a closed account, move the payout to `RETURNED`, put funds back in available and ask the earner to update their bank details.

**Interviewer:** What if reconciliation finds you paid someone twice?

**You:** Then we post a corrective transaction that makes their balance negative by that amount, which nets against future earnings, and file a case. We don't silently pull money back. The ledger makes the error visible and recoverable rather than hidden.

## Deep dive: Disputes and compliance

**Interviewer:** Briefly: disputes and regulation.

**You:** **Disputes:** a merchant raises one against an order or payout. Because every ledger transaction carries the source order and rule version, support sees the exact computation. Many disputes auto-resolve: for example, "missing payout" is usually a payout still in transit, and the system can show its status. If support agrees with the merchant, the resolution is a new adjustment transaction linked from the dispute, never an edit, and it goes through maker-checker approval above a threshold, say $500.

**You:** **Compliance:** the payout service calls a compliance gate before reserving funds. An earner who hasn't passed KYC, appears on a sanctions list or has a tax-ID problem has payouts held, with funds staying in their balance. Some markets require us to hold customer funds for merchants in a segregated or safeguarded account, which is just a set of ledger accounts mapped to specific bank accounts. Tax reporting, such as annual earnings forms in the US, is a query over the ledger by account and year. Access to ledger data is role-based and logged, and bank details are tokenized in a vault rather than stored in the ledger.

> **Coach:** You don't need to know every regulation. You need to show the design has a single place where compliance blocks money and that the ledger can answer an auditor's question.

## Bottlenecks and trade-offs

**You:** Here's where it gets strained.

- **Payout window:** 5M weekly payouts against provider rate limits. Spread cut-offs by time zone and shard, and start submitting as soon as each shard's batch is built rather than waiting for the whole run.
- **Hot accounts:** platform revenue and clearing accounts are split into sub-accounts; reporting sums them.
- **Provider outage:** the adapter layer can route to a secondary provider for rails where we have one. Otherwise payouts queue in `RESERVED` and go out when it recovers. Instant cash-out is switched off with a clear message rather than left failing.
- **Kafka lag:** settlement lagging by minutes is fine; it only delays balances, not correctness. Alert if lag exceeds the payout cut-off margin.
- **Monitoring:** clearing-account sums (must be zero), payouts stuck in a state too long, reconciliation break count and value, return rate per rail, and payout success rate per provider.

**You:** The trade-offs I chose: global ledger balance is eventually consistent across shards in exchange for no 2PC; batch payouts are slower but cheaper and easier to reconcile; instant payouts cost more and need fraud checks; negative balances are allowed so we never reach into bank accounts.

## Wrap-up

**Interviewer:** What would you add with more time?

**You:** To recap: order events flow into a settlement engine that applies versioned commission rules and writes balanced, idempotent transactions to a sharded double-entry ledger. Payouts reserve funds in an in-transit account, move through a state machine over batch or instant rails, and a daily three-way reconciliation proves the money arrived. Disputes and corrections are always new transactions. With more time I'd add multi-currency payouts with an FX ledger leg and locked rates, a self-serve earnings dashboard built from a read model of the ledger, and a forecasting job that tells treasury how much cash each rail needs before each cut-off.

**Interviewer:** Good. That's time.

> **Coach:** The treasury extension shows you understand that payouts need real money in the right bank account on the right day, which is a real constraint that pure software designs often forget.

## Cheat sheet

- **Core idea:** a double-entry, append-only ledger is the source of truth; settlement writes to it and payouts read from it.
- **Numbers:** 30M orders/day ≈ 350/sec, ~240M postings/day, ~150 TB over 7 years; 5M payouts per weekly batch.
- **Idempotency:** deterministic keys like `order:{id}:settle:v1` and `payout:{account}:{cycle}`, enforced by a unique constraint.
- **In-transit account:** reserve funds before submitting a payout, so instant cash-out can't double-spend money already in flight.
- **Sharding:** shard by account, balance locally against per-shard clearing accounts, split hot platform accounts.
- **Reconciliation:** three-way match of ledger, provider report and bank statement; timing breaks auto-clear, value breaks escalate.
- **Trap:** retrying a timed-out payout with a new reference. Always reuse the payout ID or query status first.
