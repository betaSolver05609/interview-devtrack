---
title: Design a Payment Processing System
summary: Accept, authorize, capture and settle card payments for merchants across several processors, charging each customer exactly once even when networks time out.
level: Hard
topics: [Idempotency, State machines, Distributed transactions, Circuit breakers, Reconciliation, PCI compliance]
---

## Clarify requirements

**Interviewer:** Let's design a payment processing system like Stripe's. Merchants send us payments, we authorize them with the card networks, and eventually the money settles to the merchant.

**You:** OK. First, which payment methods are in scope? Cards only, or also bank debits and wallets?

**Interviewer:** Focus on cards. Mention how other methods would fit, but don't design them.

**You:** Do merchants need authorization and capture as separate steps? A hotel authorizes at check-in and captures at checkout, while most online stores capture right away.

**Interviewer:** Yes, support both: auto-capture and manual capture later.

**You:** Do we talk to the card networks directly, or through acquiring banks and processors? And is there more than one of them?

**Interviewer:** Assume we connect to three acquirers or processors. Any of them can have an outage.

**You:** What's the scale and the latency budget?

**Interviewer:** About 50 million payments a day, with peaks around 10 times average on Black Friday. The acquirer call itself takes 300 ms to 2 s. Our own overhead should be under 100 ms.

**You:** And the hard requirement I want to confirm: a customer must never be charged twice for one purchase, even if the merchant retries or our connection to the acquirer drops mid-call. Is "exactly-once charge" the bar?

**Interviewer:** That's the bar. Also refunds, and we need to be PCI compliant.

**You:** Then here's what I have.

- **Functional:** create a payment, authorize it with an acquirer, capture (auto or later), refund fully or partially, and report status to the merchant through the API and webhooks; settle funds and reconcile with acquirers.
- **Non-functional:** no double charges and no lost payments; 99.99% availability for the API; under 100 ms of our own latency; survive one acquirer being down; raw card numbers confined to a small PCI-scoped zone.

**Interviewer:** Good.

> **Coach:** Asking about auth versus capture early is a strong domain signal. It turns "a payment" into a state machine with several steps, and that state machine is the spine of the whole design.

## Estimate scale

**You:** Quick numbers.

| Quantity | Working | Result |
|----------|---------|--------|
| Payments | 50M / day ÷ 86,400 s | ~600 / sec avg, ~6k / sec peak |
| In-flight acquirer calls | 6k / sec × ~1 s | ~6k concurrent outbound calls |
| Records | payment + attempts + ledger rows + events ≈ 5 KB | ~250 GB / day, ~90 TB / year |
| API reads | status polls and dashboard, ~5× writes | ~30k / sec peak |

**You:** Three implications. Six thousand writes a second is too much for one relational primary, but it shards cleanly by merchant. The 6k concurrent outbound calls mean the acquirer client must be async and non-blocking, with connection pools per acquirer. And because we keep financial records for 7 or more years, older data has to move to cheaper storage while the hot database holds a few months.

## API design

**You:** I'd model it the way Stripe's public API does: a payment intent that moves through states, rather than a single "charge" call.

```text
POST /v1/payment_intents                     Idempotency-Key: <uuid>
  { "amount": 4999, "currency": "usd", "payment_method": "pm_tok_123",
    "capture_method": "automatic" | "manual", "confirm": true }
  -> 200 { "id": "pi_1", "status": "succeeded" | "requires_capture"
                                  | "requires_action" | "processing" }

POST /v1/payment_intents/{id}/capture        Idempotency-Key: <uuid>
  { "amount_to_capture": 4000 }              (partial capture allowed)

POST /v1/refunds                             Idempotency-Key: <uuid>
  { "payment_intent": "pi_1", "amount": 1000 }

GET  /v1/payment_intents/{id}
```

**You:** Two details matter. Amounts are integers in the currency's minor unit, so 4999 means $49.99 and ¥500 is just 500. We never use floats for money. And every mutating call takes an `Idempotency-Key`, so a merchant retrying after a timeout gets the original result back rather than a second charge.

## Data model

**You:** The core tables:

```text
payment_intents   id, merchant_id, amount, currency, status, capture_method,
                  amount_captured, amount_refunded, version, created_at
payment_attempts  id, intent_id, acquirer, acquirer_ref, our_ref (unique),
                  type (auth|capture|refund), status (pending|ok|declined|unknown),
                  response_code, created_at
idempotency_keys  (merchant_id, key) PK, request_hash, response, locked_at
ledger_entries    txn_id, account_id, amount (signed int), currency
outbox            id, aggregate_id, event_type, payload, published_at
```

**You:** This is Postgres (or another relational store) sharded by `merchant_id`. Payments need multi-row ACID transactions: the intent's state change, the attempt record, the ledger entries and the outbox event commit together or not at all. Sharding by merchant keeps every payment's rows on one shard, so those transactions never cross shards. A huge merchant can get dedicated shards.

**You:** Card numbers are not in any of these tables. `payment_method` is a token pointing into a separate vault.

## High-level design

**You:** Here's the overall shape.

```text
 browser/app --card--> +-----------+    (PCI zone)
                       |   Vault   |<-------------------+
 merchant server       | (HSM, PAN)|                    |
      |                +-----------+                    | detokenize
      v                                                 |
 +-------------+    +-----------------+    +------------+-------+
 | API gateway |--->| Payment intent  |--->| Router + acquirer  |
 | auth, rate  |    | service (state  |    | adapters (circuit  |
 +-------------+    | machine)        |    | breakers)          |
                    +--------+--------+    +---+-------+--------+
                             |                 |       |
                             v                 v       v
                    +-----------------+   Acquirer A  Acquirer B ...
                    | Payments DB     |
                    | (sharded by     |--outbox--> Kafka --> webhooks,
                    |  merchant)      |                     ledger, risk
                    +-----------------+
                             ^
                             |  daily settlement files
                    +-----------------+
                    | Reconciliation  |
                    +-----------------+
```

**You:** **Authorize path:** the customer's card goes straight from the browser to the vault through a hosted field or SDK, and the merchant only ever sees a token. The merchant calls `confirm` with that token and an idempotency key. The intent service checks the key, writes a `payment_attempt` in `pending` state with a reference we generate, and commits. Then the router picks an acquirer and the adapter sends the authorization, detokenizing inside the PCI zone. When the response comes back, we update the attempt and the intent in one transaction, write ledger entries, and add an outbox row. A relay publishes outbox rows to Kafka, which drives webhooks and downstream consumers.

**You:** **Capture and settlement:** capture is another attempt against the same acquirer, because an authorization only exists at the acquirer that issued it. Captured payments go into the acquirer's clearing batch, and funds arrive a day or two later. The acquirer sends a settlement file, which reconciliation matches against our records.

**Interviewer:** Why put the vault in its own zone? It's another hop.

**You:** PCI DSS applies to every system that stores, processes or transmits card numbers, and to anything connected to them. If raw card numbers flowed through the intent service, the whole platform would be in scope for audits, network segmentation rules and key management. With a vault, only a small service with an HSM-backed key store and the outbound adapter calls ever see the card number. Everything else handles tokens. The extra hop costs a few milliseconds, and the audit scope shrinks enormously.

> **Coach:** Writing the attempt record *before* calling the acquirer is the move to say out loud. It means that after any crash, we know a call might have happened, which is what makes the recovery in the next section possible.

## Deep dive: Exactly-once charging

**Interviewer:** Walk me through how you guarantee no double charges. Where can it go wrong?

**You:** There are three places a duplicate can come from, and each needs its own defense.

| Source of duplicate | Defense |
|---------------------|---------|
| Merchant retries the API call | Idempotency key per merchant, with the stored response replayed |
| Our worker crashes or retries mid-flow | Intent state machine with compare-and-set transitions |
| Acquirer call times out with unknown outcome | Attempt marked `unknown`, then resolved by querying, never by blind retry |

**You:** First, **merchant retries.** On a request, we insert `(merchant_id, key)` into the idempotency table inside a transaction. If it already exists with a stored response, we return that response. If it exists but is still locked by an in-flight request, we return 409 so the client retries later. If the request body hash differs, it's a client bug and we return an error. Keys are kept for at least 24 hours, which is what Stripe documents publicly.

**You:** Second, **internal retries.** The intent moves only through legal transitions, for example `requires_confirmation -> processing -> requires_capture -> succeeded`. Each transition is an `UPDATE ... WHERE id = ? AND status = ? AND version = ?`. If two workers race, one update affects zero rows and that worker backs off. So a capture can only be sent once per intent state.

**You:** Third, and hardest, **the timeout.** We send an authorization, and the connection drops after 10 seconds. The bank may have approved it or may never have received it. If we retry, possibly on another acquirer, we might authorize twice. So:

1. The attempt is marked `unknown`, and the intent stays in `processing`. The merchant sees `processing`, not failure.
2. A resolver job queries the acquirer for the transaction by `our_ref`, which we sent as the merchant reference on the original request. Most acquirers support a status lookup or accept an idempotent retry using the same reference.
3. If the acquirer has it, we adopt that result. If the acquirer confirms it never received it, the attempt is marked failed and we may retry.
4. If we still can't tell after a deadline, we send a reversal (void) for that reference, which is safe whether or not the authorization exists, and then treat it as failed.

**Interviewer:** Couldn't you just retry on acquirer B immediately? The customer is waiting.

**You:** Only when we know the first call never reached the acquirer, such as a connection refused or a TLS handshake failure before any bytes were sent. After the request was sent, a retry elsewhere risks two authorizations on the customer's card. An auth hold isn't a charge, but customers see it as one and it ties up their available balance for days. So I'd rather show "processing" for a few seconds than risk it. Requests in the unknown state are rare, well under 0.1% of volume, so the slower path is affordable.

**You:** Last, **reconciliation** is the safety net. Every day we match each acquirer's settlement file against our captured attempts by reference and amount. Anything on their side we don't know about, or anything we think we captured that they don't list, goes to an exceptions queue for automated retry or a human. That's how we find bugs that every other layer missed.

> **Coach:** The trap is saying "use an idempotency key" and stopping. Interviewers for payments roles want to hear about the unknown outcome after a timeout, because that's where real double charges come from.

## Deep dive: Multi-processor routing and retries

**Interviewer:** You have three acquirers. How do you choose, and what happens when one goes down?

**You:** The router scores acquirers per payment. Inputs are the card's BIN (which issuing bank and country), currency, the merchant's contracts, cost, and each acquirer's live health: authorization rate and error rate over the last minute. Local acquiring usually approves more, so a French card for a French merchant goes to the French acquirer if it's healthy.

**You:** Each adapter wraps its acquirer in a circuit breaker. If timeouts or 5xx responses go over, say, 5% in a 30-second window, the breaker opens. New payments route to the next-best acquirer, and a trickle of probe traffic tests recovery. Note this applies to new payments only. Captures, refunds and voids must go to the acquirer that holds the original authorization, so those queue up and retry with backoff when that acquirer is down. Authorizations stay valid for around 7 days for most card types, so a delayed capture is fine.

**Interviewer:** What about declines? Do you retry those?

**You:** It depends on the decline code.

- **Hard declines** (stolen card, invalid account, closed account): never retry. Retrying looks like card testing, and networks penalize it.
- **Soft declines** (insufficient funds, issuer unavailable, "do not honor"): at most one retry, possibly through another acquirer, and only for our own technical failures in the synchronous flow. For recurring billing, retries are spread over days.
- **Authentication required:** move the intent to `requires_action` and send the customer to a 3-D Secure challenge.

**You:** The retry engine is a durable scheduler, a table of `(attempt_id, next_run_at)` polled by workers with `SELECT ... FOR UPDATE SKIP LOCKED`, so a crashed worker's job is picked up by another. Every retry goes through the same state machine and reference checks as the first try.

## Bottlenecks and trade-offs

**You:** Here's where it strains.

- **Database hot spots:** one giant merchant on a flash sale. Merchant-based sharding means we split the big merchants onto dedicated shards ahead of time; the intent ID embeds the shard so lookups stay direct.
- **Acquirer latency:** async I/O and bounded per-acquirer connection pools, so one slow acquirer can't exhaust threads for the others. Timeouts around 10–15 s, matching what acquirers allow.
- **10× spike:** the stateless services scale out; the database is provisioned for peak with headroom, and we load test before Black Friday. Webhooks and analytics lag through Kafka without affecting authorizations.
- **Outbox relay lag:** if it falls behind, webhooks are late but nothing is lost, since the events are in the database.
- **Monitoring:** authorization rate per acquirer and BIN range (a sudden drop is often an acquirer problem we can route around), count of `unknown` attempts, p99 latency excluding the acquirer, reconciliation mismatches, and idempotency 409 rates.

**You:** Deliberate trade-offs: consistency over availability on the payment record, since we'd rather fail a request than lose track of money; "processing" over a fast retry when outcomes are unknown; and merchant sharding, which makes cross-merchant reporting go through a separate warehouse.

## Wrap-up

**Interviewer:** What would you do with more time?

**You:** To recap: a payment intent state machine in a merchant-sharded relational store, card data isolated in a vault, an acquirer router with circuit breakers, and three layers against double charges: idempotency keys, compare-and-set state transitions, and careful handling of unknown outcomes, with daily reconciliation as the backstop. Next, I'd add network tokens and account updater so expired cards keep working, smarter routing that learns approval rates per BIN, and a multi-region setup where each merchant's shard has a home region with synchronous replication to a nearby standby.

**Interviewer:** Good. Let's stop.

> **Coach:** In a payments interview, ending on reconciliation and authorization rates tells the interviewer you understand that correctness is checked after the fact, not just designed in.

## Cheat sheet

- **Core idea:** a payment is a state machine (intent, attempts, capture, refund) stored in a relational database with ACID transitions.
- **Numbers:** 50M/day ≈ 600/sec average, 6k/sec peak; ~6k concurrent acquirer calls at 1 s each.
- **Money:** integer minor units, never floats; every state change also writes balanced ledger entries and an outbox event in the same transaction.
- **Three duplicate sources:** client retries (idempotency key), internal retries (compare-and-set), timeouts (mark unknown, query, then void).
- **Failover:** only new authorizations move to another acquirer; captures and refunds must go to the original one.
- **PCI:** tokenize at the edge into a small vault so the rest of the platform never sees card numbers.
- **Trap:** retrying a timed-out authorization on another acquirer. That's how customers get double charged.
