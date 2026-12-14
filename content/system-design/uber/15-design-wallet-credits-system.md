---
title: Design Wallet / Credits System
summary: Hold each user's cash balance and promotional credits, support top-ups, spends, refunds and expiring promos, and never let the same money be spent twice.
level: Medium
topics: [Double-entry ledger, Strong consistency, Idempotency, Concurrency control, Promotions]
---

## Clarify requirements

**Interviewer:** Let's design a wallet for a ride-hailing and food delivery app. Users have a balance, they can top it up, spend it on trips and orders, receive refunds, and get promotional credits.

**You:** OK. Is there one kind of money in the wallet, or are cash top-ups and promotional credits different?

**Interviewer:** Different. Cash comes from a card top-up or refunds. Promo credits come from campaigns and referrals.

**You:** Then they need different rules. Can promo credits expire, can they be withdrawn to a bank, and which gets spent first?

**Interviewer:** Promo credits often expire and can't be withdrawn. Spend promo first. Cash doesn't expire, and in some markets it can be withdrawn.

**You:** How does spending work for a trip? The final fare isn't known when the rider requests. Do we hold an estimated amount and capture later, like a card authorization?

**Interviewer:** Yes. Hold at request, capture the final amount at trip end, release the rest.

**You:** Can one user have concurrent spends, say a ride and a food order at the same time, or two devices?

**Interviewer:** Yes, and people do try to exploit that.

**You:** Scale and latency?

**Interviewer:** 100 million wallets, about 15 million wallet operations a day. Holds sit on the trip request path, so they need to be fast, under 100 ms.

**You:** Here's what I'll design.

- **Functional:** top up from a card; hold, capture and release for trips and orders; refunds back to the right bucket; promo grants with expiry and per-user limits; spend promo credits before cash; expire unused promo credits; full transaction history.
- **Non-functional:** strong consistency per wallet, so the balance can never go below zero through concurrency; every operation idempotent; holds under 100 ms p99; every balance change auditable and reproducible from the ledger; no lost writes on failover.

**Interviewer:** Agreed.

> **Coach:** Splitting cash from promo credits early is what makes the rest of the design make sense. They have different expiry, refund and accounting rules, and a single `balance` column can't express that.

## Estimate scale

**You:** Let me size it.

| Quantity | Working | Result |
|----------|---------|--------|
| Wallet writes | 15M ops / day, each hold, capture or release is a write | ~175 / sec avg, ~1,500 / sec peak |
| Balance reads | ~10× writes (app opens, checkout) | ~2k / sec avg, ~15k / sec peak |
| Ledger rows | 15M × ~3 postings × 365 | ~16B rows / year |
| Storage | 16B × ~200 bytes | ~3 TB / year |

**You:** This is small in throughput. A handful of sharded Postgres primaries handles it comfortably. So the design problem isn't scale, it's correctness under concurrency: two spends racing on one wallet, retries, partial failures with the card processor, and promo abuse. I'll spend the time there.

## API design

**You:** Every mutating call takes an idempotency key.

```text
POST /wallets/{userId}/holds
  { "idempotencyKey": "trip:t_55:hold", "amount": 2500, "currency": "USD",
    "reference": "trip:t_55" }
  -> 201 { "holdId": "h_1", "fromPromo": 1000, "fromCash": 1500 }
  -> 409 INSUFFICIENT_FUNDS

POST /holds/{holdId}/capture   { "amount": 2180, "idempotencyKey": ... }
POST /holds/{holdId}/release   { "idempotencyKey": ... }

POST /wallets/{userId}/topups  { "amount": 5000, "paymentMethodId": ...,
                                 "idempotencyKey": ... }
  -> 202 { "topupId": "tu_3", "status": "PENDING" }

GET  /wallets/{userId}         -> { "cash": 1500, "promo": 1000, "held": 0,
                                    "promoExpiring": [ {amount, expiresAt} ] }
```

**You:** A top-up returns `PENDING` because the money isn't ours until the card processor confirms the charge. We credit the wallet on that confirmation, not on the request.

## Data model

**You:** A double-entry ledger plus a balance row per bucket.

```text
wallet_accounts (account_id, user_id, bucket[cash|promo|held], currency,
                 balance BIGINT, version)
promo_lots      (lot_id, user_id, campaign_id, granted, remaining,
                 expires_at)
transactions    (txn_id, idempotency_key UNIQUE, type, reference, created_at)
postings        (txn_id, account_id, amount BIGINT)   -- sums to 0 per txn
holds           (hold_id, user_id, amount, from_promo, from_cash, status,
                 reference, expires_at)
```

**You:** Postgres, sharded by `user_id`, so all of a user's accounts, lots, holds and postings live on one shard and every wallet operation is a single-shard ACID transaction. The other side of each posting is a platform account, such as "card top-up clearing" or "promo marketing expense". Those are hot, so each shard has its own copy of them and finance sums them across shards. I'd use synchronous replication to at least one replica, because an asynchronous failover could lose a committed debit and let the same money be spent again.

## High-level design

**You:** Here's the overall shape.

```text
 rider app / trip service / order service
               |
               v
      +-----------------+      +------------------+
      | Wallet service  |----->| Promo engine     |
      | (stateless)     |      | (campaign rules, |
      +---+---------+---+      |  budgets, limits)|
          |         |          +------------------+
          |         | top-up charge
          |         v
          |   +-----------+    webhook / poll
          |   | Payments  |---------------------+
          |   | (card PSP)|                     |
          |   +-----------+                     v
          v                              +-------------+
  +-------------------------------+      | Wallet svc  |
  | Wallet DB shards (Postgres)   |<-----| credits cash|
  | accounts, lots, holds, ledger |      +-------------+
  +---------------+---------------+
                  | CDC
                  v
         Kafka --> history read model, reconciliation, expiry jobs
```

**You:** **Spend path:** the trip service asks for a hold of the estimated fare. In one database transaction the wallet service checks the idempotency key, reads the user's promo lots and cash balance, takes from promo lots first (earliest expiry first) and then cash, moves those amounts into the `held` account, writes the hold row, and commits. At trip end, capture moves the final amount from held to the platform's revenue clearing and returns the remainder, again in one transaction.

**You:** **Top-up path:** we create a pending top-up and charge the card through payments. Only when payments confirms the capture do we post a transaction crediting cash, keyed by the top-up ID. If the confirmation arrives twice, the idempotency key makes the second a no-op.

**Interviewer:** Why holds at all? Why not just debit at trip end?

**You:** Because between request and trip end the user could spend the same balance on a food order. Without a hold we'd discover at trip end that the money is gone, and we'd have given a free ride. The hold reserves the funds at the moment we commit to the trip. Holds also have an expiry, say 24 hours, so a trip that never completes because of a bug doesn't lock money forever. A sweeper releases expired holds.

> **Coach:** Holds are the wallet equivalent of a card authorization. Mentioning them unprompted shows you've thought about the time gap between "we promised a service" and "we know the price".

## Deep dive: Double-spend prevention

**Interviewer:** Let's go deeper. A user fires two spends from two phones at the same instant. What happens?

**You:** Both requests land on the same shard because they share `user_id`. The options for serializing them:

| Option | How | Trade-off |
|--------|-----|-----------|
| Pessimistic lock | `SELECT ... FOR UPDATE` on the wallet rows, then check and write | Simple and correct; contention only within one user |
| Conditional update | `UPDATE ... SET balance = balance - :x WHERE balance >= :x` | One round trip; awkward across several lots |
| Optimistic version | Read with `version`, write `WHERE version = :v`, retry on conflict | No locks held; retries under contention |
| Single writer per user | Route all of a user's ops through one partitioned queue consumer | No DB races, but adds a queue to the 100 ms path |

**You:** I'd use the pessimistic lock. Contention is per user, and one user rarely has more than two concurrent operations, so lock waits are milliseconds. Taking from multiple promo lots plus cash is a multi-row operation, which a lock handles cleanly. With both requests serialized, the second one sees the reduced balance, and if it's insufficient, it gets `409`. The database also has a `CHECK (balance >= 0)` constraint on each account, as a last line of defense against a code bug.

**Interviewer:** What about a retry? The client times out and sends the same spend again.

**You:** The idempotency key is unique on `transactions`. The retry's insert conflicts, and we return the original result instead of debiting again. The key is stored in the same transaction as the postings, so we can't end up with a debit recorded but no key, or the reverse.

**Interviewer:** The primary dies right after commit. Could the replica be missing that debit?

**You:** Not with synchronous replication: the commit isn't acknowledged until the replica has the write-ahead log. We pay a millisecond or two per write for that. With asynchronous replication, a failover could lose the debit, the user would see the old balance and could spend it again. For a wallet that's the wrong trade. A distributed SQL database such as Spanner or CockroachDB gives the same guarantee through consensus replication, if we'd rather not operate failover ourselves.

**Interviewer:** How do you prove the balances are right?

**You:** Three invariants, checked continuously from the CDC stream and nightly in full:

1. Every transaction's postings sum to zero.
2. Each account's `balance` equals the sum of its postings.
3. Each user's promo balance equals the sum of `remaining` across unexpired lots.

**You:** Any violation pages someone. Because the ledger is append-only, we can always recompute a balance from history, and the cached balance column is just an optimization.

> **Coach:** "The balance column is a cache of the ledger" is the right mental model. It tells the interviewer you know which data is the source of truth when they disagree.

## Deep dive: Promotions, expiry and refunds

**Interviewer:** Now promotions. How do grants, limits and expiry work?

**You:** Each grant creates a **lot**: an amount with its own expiry and campaign. A user might have $5 expiring Friday and $10 expiring next month. Spending consumes lots in order of earliest expiry, so the user loses as little as possible. Each lot records `remaining`, and the hold row records which lots it drew from.

**You:** The promo engine evaluates eligibility before a grant: campaign active, user in the target segment, per-user limit not reached. Per-user limits are enforced with a unique constraint on `(user_id, campaign_id)` for one-per-user promos, so a race can't grant twice.

**Interviewer:** A campaign has a $1M budget and goes viral. A million people redeem in the first minute. How do you not overspend?

**You:** A single "budget remaining" row would take every redemption's lock and be the bottleneck. I'd split the budget into, say, 100 slices, each a row on a different shard, and have each redemption decrement a random slice with a conditional update. When a slice is empty, try another, and when all are empty, the campaign is exhausted. We might stop slightly early because of unevenness, but we'll never overspend. Redemption is also rate-limited per device and payment fingerprint, because viral referral codes attract scripted abuse.

**Interviewer:** And expiry?

**You:** A job scans lots by `expires_at` and, for each expired lot with remaining value, posts a transaction moving it from the user's promo account to a "promo breakage" account. It's idempotent per lot ID. Read paths also ignore expired lots, so a late job never lets someone spend expired credit. Lots drawn by an active hold are left alone until the hold settles.

**Interviewer:** A trip paid partly with promo is refunded. Where does the money go?

**You:** Back to where it came from, proportionally. The capture recorded how much came from each lot and from cash, so the refund reverses those postings. Cash goes back to cash. Promo goes back to its original lot if that lot hasn't expired. If it has, we either grant a fresh lot with a short expiry or forfeit it, which is a product decision. What we must not do is refund promo money as cash, because that would let people turn a free credit into withdrawable money.

> **Coach:** The "refund promo as cash" trap is a real abuse vector. Calling it out shows you're thinking like the fraud team, not just the database.

## Bottlenecks and trade-offs

**You:** Here's what could break.

- **Hot platform accounts:** every posting's other side hits a platform account, so each shard has its own copy, and reporting sums them.
- **Shard failure:** a shard outage blocks wallet ops for its users only. Trip requests fall back to the card on file with a clear message rather than failing outright.
- **Top-up limbo:** if the card processor never confirms, a reconciliation job queries its status and either credits or cancels the pending top-up. We never credit on hope.
- **10× spike from a campaign:** the database handles the throughput; the budget slices and per-device rate limits handle the hot spots.
- **Monitoring:** ledger invariant violations (must be zero), hold p99, insufficient-funds rate, holds expired by the sweeper, promo redemptions per device, and breakage volume.

**You:** The trade-offs I made: synchronous replication costs write latency to rule out lost debits; pessimistic locks are simpler than optimistic retries at our contention level; budget slicing may end a campaign slightly early in exchange for never overspending.

## Wrap-up

**Interviewer:** What would you add with more time?

**You:** To recap: a per-user-sharded Postgres wallet with a double-entry ledger, separate cash, promo and held accounts, promo lots with expiry, holds that reserve funds at request time, and idempotency keys plus row locks to make every operation exactly-once in effect. Next I'd add multi-currency wallets with an explicit FX conversion transaction, withdrawals to bank accounts for markets that allow it, which needs KYC and a payout state machine, and a risk score on top-ups and redemptions to stop stolen-card top-ups before they turn into rides.

**Interviewer:** Good, that's time.

## Cheat sheet

- **Core idea:** a per-user double-entry ledger; cached balance rows are derived from postings, never the source of truth.
- **Buckets:** cash, promo (as expiring lots) and held, with promo spent first, earliest expiry first.
- **Double-spend:** shard by user, lock the wallet rows in one transaction, `CHECK (balance >= 0)`, unique idempotency key.
- **Holds:** reserve at request, capture the final amount, release the remainder, expire after 24 h.
- **Durability:** synchronous replication, since asynchronous failover can lose a debit and allow a re-spend.
- **Promos:** unique `(user, campaign)` for one-per-user, sliced budget counters for viral campaigns.
- **Trap:** crediting a top-up before the processor confirms, or refunding promo credit as cash.
