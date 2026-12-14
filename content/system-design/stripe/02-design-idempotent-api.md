---
title: Design an Idempotent API
summary: Make retried API requests safe, so the same idempotency key always yields one side effect and the same response, even under concurrent retries and partial failures.
level: Medium
topics: [Idempotency, Distributed locking, Caching, Sharding, Fault tolerance]
---

## Clarify requirements

**Interviewer:** Design idempotency support for a payments API. Clients retry requests when they time out, and a retry must never charge someone twice.

**You:** OK. Which requests need this? GET, PUT and DELETE are already idempotent by definition if implemented properly. Is the problem POST, the requests that create things or cause side effects?

**Interviewer:** Yes. Mostly POSTs: create a charge, create a refund, create a transfer.

**You:** Who generates the key, client or server? I'd want the client to send it, because only the client knows that two requests are "the same attempt". A server can't tell a retry from a customer genuinely buying twice.

**Interviewer:** Client-generated, sent in an `Idempotency-Key` header. Usually a UUID.

**You:** How long must a key be honored? Forever, or for a retry window?

**Interviewer:** You decide.

**You:** I'll say at least 24 hours, which is what Stripe documents for its own API. Retries happen within seconds or minutes, sometimes hours if a client's job queue is backed up. After 24 hours, a reused key is treated as new. I'll come back to the risk of that.

**You:** What should happen if a client reuses a key with a different request body, say a different amount?

**Interviewer:** What do you think?

**You:** Reject it with an error. It's almost certainly a client bug, and silently returning the old charge for $10 when they asked for $50 hides it.

**You:** Last: what if two requests with the same key arrive at the same moment, because a client times out at 1 s and retries while the first is still running?

**Interviewer:** That happens a lot. Handle it.

**You:** Here's the summary.

- **Functional:** clients send an `Idempotency-Key` on mutating requests; the first request executes, and later requests with the same key and same parameters get the same status code and body; a different body with the same key is rejected; a concurrent duplicate is rejected with a retryable error.
- **Non-functional:** at most one side effect per key, including when servers crash mid-request; under 5 ms of overhead per request; keys retained at least 24 hours; works across a sharded, multi-region deployment.

**Interviewer:** Agreed.

> **Coach:** The concurrent-duplicate question is what separates a strong answer. A naive "check if key exists, then do work" has a race right in the middle, and the interviewer is waiting to see if you spot it.

## Estimate scale

**You:** Let me size the key store.

| Quantity | Working | Result |
|----------|---------|--------|
| Mutating requests | assume 5k / sec avg, 20k / sec peak | ~430M / day |
| Stored per key | key, scope, hash, status, response body | ~2 KB |
| Live keys (24 h + buffer) | 430M × 1.5 days | ~650M keys |
| Storage | 650M × 2 KB | ~1.3 TB |

**You:** So the live key set is about a terabyte. That's too big and too important for a single Redis node, but it's not big for a sharded database. The other number that matters: every mutating request does at least two key-store operations, a claim and a completion, so the store sees around 40k writes a second at peak, and it's on the critical path. That's why I care about where it lives.

## API design

**You:** The contract is mostly header semantics.

```text
POST /v1/charges
  headers: Authorization: Bearer sk_live_..., Idempotency-Key: 7f3c...
  body:    { "amount": 2000, "currency": "usd", "source": "tok_visa" }

First request              -> 200 { "id": "ch_1", ... }
Retry, same key and body   -> 200 { "id": "ch_1", ... }   Idempotent-Replayed: true
Retry, different body      -> 422 { "error": "idempotency_key_reused" }
Retry while first running  -> 409 { "error": "idempotency_key_in_use" }
```

**You:** Keys are scoped to the account plus the API key's mode (test or live), so two merchants using the same UUID never collide. The replay returns the original status code and body, byte for byte, including deterministic errors like a card decline.

## Data model

**You:** One table:

```text
idempotency_keys
  account_id      bigint
  key             varchar(255)
  request_path    text
  request_hash    bytea          SHA-256 of normalized body
  status          enum(started, completed)
  recovery_point  text           last committed step (see deep dive)
  locked_until    timestamp      lease for the in-flight request
  response_code   int            nullable
  response_body   jsonb          nullable
  created_at      timestamp
  PRIMARY KEY (account_id, key)
```

**You:** I'd keep it in the **same relational database, on the same shard, as the resources it guards**, partitioned by `account_id`. The reason is atomicity: when we create the charge and mark the key completed in one local transaction, there's no window where one happened without the other. A separate Redis store can't give us that.

## High-level design

**You:** Here's the overall shape.

```text
 client --(Idempotency-Key)--> +-------------+
                               | API gateway |  auth, rate limit,
                               +------+------+  route by account
                                      |
                                      v
                  +-------------------+-------------------+
                  | API server: idempotency middleware    |
                  |  1. claim key   2. run handler        |
                  |  3. store response, release lease     |
                  +-------+---------------------+---------+
                          |                     |
                          v                     v
              +-----------------------+   +--------------------+
              | Account shard (SQL)   |   | Downstream (card   |
              |  idempotency_keys     |   | networks, banks),  |
              |  charges, refunds ... |   | called with a      |
              +-----------------------+   | derived key        |
                          ^               +--------------------+
                          |
              +-----------+-----------+
              | Completer / reaper    |  finishes or expires
              +-----------------------+  abandoned keys
```

**You:** The **first request**: the middleware hashes the body and inserts a row with `status = started` and `locked_until = now + 60 s`. The insert succeeds, so this request owns the key. The handler runs. In the final transaction it writes the charge and updates the key row to `completed` with the response. Then it returns.

**You:** A **retry after completion**: the insert hits the primary key conflict. We read the row, check the hash, and return the stored response with a replay header. That's one indexed read.

**You:** A **concurrent retry**: the insert conflicts, the row is `started`, and the lease hasn't expired. We return 409 immediately. The client's retry policy, exponential backoff, brings it back in a second or two, by which time the first request has usually completed and the retry gets a replay.

**Interviewer:** Why not just use Redis `SET NX` for the lock? It's faster.

**You:** For the lock alone, it would work. But then the charge commit and the key completion live in two systems, and a crash between them leaves either a charge with no recorded response, so a retry charges again, or a recorded response with no charge. You'd need a two-phase protocol to fix that, which is worse than a single-row insert in Postgres that costs about a millisecond. I'd add Redis only later, as a read-through cache of completed responses, if replay reads ever became a hot spot.

> **Coach:** Choosing "same database as the resource" over "fast cache" is a correctness argument, and saying it that way is what the interviewer wants. Speed is secondary when the failure mode is a double charge.

## Deep dive: Partial failures and recovery

**Interviewer:** Your handler calls a card network in the middle. What if the server crashes after the network approves the charge but before you commit?

**You:** That's the hard case, because the side effect is outside our database. No transaction can cover it. I'd split the handler into **atomic phases** separated by **recovery points**, an approach Stripe engineers have written about publicly.

1. **Phase 1, local:** in one transaction, create the charge row in `pending` and set `recovery_point = charge_created`.
2. **Phase 2, foreign call:** call the card network, passing a key derived from ours, like `hash(account, key, "auth")`, as the network's own idempotency or reference field. Retrying this call is then safe on their side too.
3. **Phase 3, local:** in one transaction, record the network's result on the charge, write the response into the key row, and set `status = completed`.

**You:** If the server crashes anywhere, the key row is left `started` with a recovery point. Two things can pick it up:

- **The client's retry.** Once `locked_until` passes, a retry can take over the lease with a compare-and-set on `locked_until`, then resume from the recovery point: skip phase 1, redo phase 2 with the same derived key, and get the network's original answer instead of a second authorization.
- **A completer job**, for clients that never retry. It scans for `started` rows with expired leases and drives them forward the same way, so we don't leave a pending charge forever.

**Interviewer:** What if the downstream doesn't support idempotency keys?

**You:** Then before retrying, we have to ask it what happened, by looking up the transaction using our own reference. If it can't tell us, the safe move is to cancel or reverse using our reference and fail the request, rather than risk a second side effect. It's slower, but rare.

**Interviewer:** And which errors do you store versus let the client retry?

**You:** Three cases:

| Outcome | Store response? | Why |
|---------|-----------------|-----|
| Validation fails before any work | No, delete the key row | Nothing happened, so a corrected retry should be allowed |
| Deterministic result (success, card declined) | Yes | Replays must match the original |
| Our 5xx after a side effect may have started | Keep `started` and resume | Storing the 500 would be wrong if the charge actually went through |

**You:** Stripe's documentation says it replays 500s as well. That's a defensible, simple policy. With recovery points, the better behavior is to resume instead, so I'd do that when we have them.

> **Coach:** "What if it crashes between the external call and the commit?" is guaranteed to come up. Having a name for the pattern, atomic phases and recovery points, and walking through one crash, is enough. Don't try to make the external call transactional.

## Deep dive: Expiry and distributed state

**Interviewer:** Keys expire after 24 hours. Doesn't that reintroduce duplicates?

**You:** Yes, for a client that retries after 24 hours. Three mitigations:

- **Expire by age, not by access.** A background job deletes completed rows older than 24 hours in small batches, using a `(created_at)` index. Rows still in `started` are never deleted; the completer resolves them first.
- **Natural-key dedup as a second layer.** Many resources have business keys, for example an order ID in the charge's metadata, or a transfer's `(source, destination, external_ref)`. A unique constraint on those catches late duplicates even after the key is gone.
- **Client guidance.** We document that retries must stop well inside the window, which is the standard advice for any idempotent API.

**Interviewer:** Now go multi-region. A client retry lands in a different region.

**You:** The key and the resource must be checked in the same place, so I'd give each account a **home region**. The gateway routes all mutating requests for that account to its home region's shards. A retry that arrives in Europe for a US-homed account is forwarded, costing about 80 ms, which is fine for writes. If the home region fails, we fail over the account's shard to its synchronous standby; the idempotency rows go with it because they're on the same shard. What I would avoid is an eventually consistent key table replicated across regions, because two regions could each claim the key during replication lag and both charge.

**Interviewer:** And if the key store's shard is down?

**You:** Then we fail mutating requests for those accounts with a 503 and let clients retry. Processing a payment without the ability to deduplicate it is worse than briefly being unavailable.

## Bottlenecks and trade-offs

**You:** The main risks:

- **Key-store write load:** two writes per mutating request, about 40k/sec at peak, spread across account shards. Large merchants get their own shards, and the cleanup job runs throttled so it doesn't compete.
- **Hot keys:** a buggy client hammering one key gets fast 409s or replays from an indexed read. Per-account rate limits stop it reaching the database at all.
- **Large responses:** we cap stored bodies (say 64 KB) and store a reference to the resource for larger ones, re-rendering it on replay.
- **Lease length:** too short and a slow request loses its lease to a retry mid-flight; too long and a crashed request blocks retries. A 60 s lease with the owner extending it during long calls is a reasonable balance.
- **Monitoring:** replay rate, 409 rate, 422 key-reuse rate per account (a spike signals a client bug), count of `started` rows older than 5 minutes, and completer backlog.

**You:** What I traded away: a little latency, by doing a synchronous database insert on every write; strict availability, since we fail closed when the key shard is down; and simplicity, with recovery points making handlers more structured.

## Wrap-up

**Interviewer:** What would you improve?

**You:** To recap: the client sends a key, and we claim it with an insert into a table on the same shard as the resource. Concurrent duplicates get a 409, completed ones get the stored response replayed, and mismatched bodies get rejected. Handlers are split into atomic phases with recovery points, so crashes resume rather than repeat. Next I'd build an SDK that generates keys and retries automatically with backoff, so merchants get this right by default. I'd add a dashboard showing each merchant's key-reuse errors, and I'd propagate derived keys through every internal service call, so every hop in the system is idempotent, not just the edge.

**Interviewer:** Good.

## Cheat sheet

- **Core idea:** claim the key with an insert-if-absent, run the work, and store the response in the same transaction as the resource it created.
- **Three responses to a duplicate:** completed means replay the stored response; in progress means 409; different body means 422.
- **Store placement:** same database shard as the resource, so the key and the side effect commit atomically; Redis only as an optional replay cache.
- **External calls:** atomic phases plus recovery points; pass a derived key downstream so retries are idempotent there too.
- **Numbers:** ~2 KB per key, 24 h retention, ~650M live keys ≈ 1.3 TB; two key writes per request.
- **Expiry:** delete by age, never delete unresolved keys, and back it up with natural-key unique constraints.
- **Trap:** check-then-act with no lock. Two concurrent retries both see "no key" and both charge.
