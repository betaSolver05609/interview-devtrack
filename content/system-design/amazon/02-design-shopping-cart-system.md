---
title: Design a Shopping Cart System
summary: Keep a shopper's cart durable and consistent across devices and sessions, merge guest carts on login, and show prices that aren't stale.
level: Medium
topics: [Key-value storage, Caching, Conflict resolution, Idempotency, Session management]
---

## Clarify requirements

**Interviewer:** Design the shopping cart for a large e-commerce site. Users add and remove items, the cart persists across sessions, and guest carts merge into the user's cart when they log in.

**You:** OK. On scope: is it just the active cart, or also "saved for later" and wish lists? And does checkout belong to us?

**Interviewer:** Active cart plus saved for later. Checkout is another team; you hand them the cart.

**You:** For guests, how long should a cart survive? If I add something on my laptop without logging in and come back next week, should it still be there?

**Interviewer:** Yes, on the same browser. Say 30 days.

**You:** For logged-in users, the same cart on phone, laptop and the app. If I remove an item on my phone, how quickly must my laptop reflect that?

**Interviewer:** On the next page load or refresh. It doesn't have to push live.

**You:** What if both devices edit the cart at nearly the same time, for example I delete an item on the phone while my partner adds one on the laptop under the same account?

**Interviewer:** Both changes should survive. Don't lose either.

**You:** On prices: if an item's price changes after it's added, which price does the cart show?

**Interviewer:** The current price, and tell the user it changed. The price charged is the one at checkout.

**You:** And scale?

**Interviewer:** About 50 million daily active users, a few hundred million carts that exist at any time.

**You:** Let me summarize.

- **Functional:** add, update quantity, remove, save for later; a guest cart tied to the browser for 30 days; merge the guest cart into the user cart on login; the same user cart on every device; show current price and availability, flagging changes.
- **Non-functional:** cart reads p99 under ~50 ms because the cart badge appears on every page; adding to cart should essentially never fail; no lost edits from concurrent devices; read-your-writes for the user's own edits; prices can lag by up to a minute on display but never at checkout.

**Interviewer:** That's right.

> **Coach:** The concurrent-edit question is the one that shapes the data model. "Both changes survive" rules out storing the cart as one blob that each device overwrites.

## Estimate scale

**You:** Reads come mostly from the cart badge.

| Quantity | Working | Result |
|----------|---------|--------|
| Cart reads | 50M DAU × ~20 page views with a badge | 1B / day ≈ 12k / sec avg, ~50k / sec peak |
| Cart writes | 50M × ~2 edits | 100M / day ≈ 1.2k / sec avg, ~10k / sec peak |
| User carts | 200M × ~10 lines × ~100 bytes | ~200 GB |
| Guest carts | ~500M alive under a 30-day TTL × ~0.5 KB | ~250 GB |
| Price lookups | 12k cart views × ~10 lines | ~120k / sec before caching |

**You:** The cart data is under half a terabyte, which any distributed key-value store handles easily. The two numbers that matter are the ~50k badge reads a second, which wants a cheap count, and the ~120k price lookups a second, which is the real load on the pricing engine. So caching prices matters more than caching carts.

## API design

**You:** Item-level operations, not "replace the whole cart".

```text
GET    /v1/cart    -> { cartId, version, lines[], savedForLater[],
                        priceChanges[], unavailable[] }
GET    /v1/cart/count              -> { count }           (badge)
POST   /v1/cart/lines  { offerId, qtyDelta, requestId }   -> cart
PUT    /v1/cart/lines/{offerId}  { qty }                   -> cart
DELETE /v1/cart/lines/{offerId}                            -> cart
POST   /v1/cart/lines/{offerId}/save-for-later             -> cart
```

**You:** "Add" is an increment, so it carries a `requestId`; a retried add doesn't double the quantity. "Set quantity" and "remove" are naturally idempotent. The cart is identified by the session: a logged-in user's `userId`, or a signed guest cookie with a random 128-bit guest cart ID. The merge on login isn't a public endpoint; the cart service runs it when the user service reports a login.

## Data model

**You:** One row per line, not one document per cart.

```text
cart_line   PK cartKey ("u#123" or "g#<guestId>")   SK offerId
            qty, list (ACTIVE|SAVED), addedAt, priceSeen, updatedAt,
            deleted (tombstone), lastRequestIds[]
cart_meta   PK cartKey   version, mergedInto, ttl (guest: now + 30 days)
session     sessionId -> { userId?, guestCartKey, expiresAt }   (Redis)
```

**You:** The store is DynamoDB or Cassandra, partitioned by `cartKey`, with lines as the sort key. Every access is "all lines of one cart" or "one line of one cart", which is exactly a partition read or a single-item write. One row per line means two devices adding different items never touch the same row. Guest carts use the store's native TTL, so they expire without a cleanup job. The session store maps a session to a user or guest cart; it's in Redis because it's read on every request and losing it only logs someone out.

**Interviewer:** Why not keep carts in Redis entirely? It's fast.

**You:** Because "add to cart" must never be lost, and Redis without synchronous replication can lose acknowledged writes on failover. A cart is revenue the customer has already signaled. A single-partition read from DynamoDB is a few milliseconds, which is within budget. I'd cache only the derived badge count.

## High-level design

**You:** Here's the overall shape.

```text
 browser / app
      |
      v
 +-------------+   session lookup   +---------------+
 | API gateway |------------------->| Session store |
 +------+------+                    |    (Redis)    |
        |                           +---------------+
        v
 +--------------+  login events   +--------------+
 | Cart service |<----------------| User service |
 +--+--------+--+                 +--------------+
    |        |
    |        | batch price + stock      +------------------+
    |        +------------------------->| Pricing engine   |
    |                                   | + price cache    |
    v                                   +--------^---------+
 +------------------+                            |
 | Cart store (KV)  |          price-change events (Kafka)
 | cart_line,       |
 | cart_meta        |--> stream --> badge-count cache, analytics
 +------------------+
```

**You:** **Write path:** the gateway resolves the session to a `cartKey`. The cart service applies the change as a single-line conditional write: add increments `qty` unless the `requestId` was already applied; remove sets a tombstone. It bumps `cart_meta.version` and returns the updated cart. The store's change stream refreshes the badge count.

**You:** **Read path:** the service reads all lines of the cart partition with a strongly consistent read, so the user always sees their own last write. It then makes one batched call to the pricing engine for current price and stock for every line, compares with `priceSeen`, and returns the cart with `priceChanges` and `unavailable` filled in.

**Interviewer:** Why strongly consistent reads? They cost more.

**You:** Because of the classic bug: you remove an item, the page reloads from a lagging replica, and the item is back. It's one partition read per cart view, so the extra cost is small. The badge count can be eventually consistent; it's just a number.

## Deep dive: Guest-to-user migration

**Interviewer:** Walk me through login with a guest cart.

**You:** The guest has `g#abc` with two items. They log in, and their account cart `u#123` already has three items from their phone. The user service emits `UserLoggedIn {userId, guestCartKey}`, and the cart service merges. First, the rule for an item in both carts:

| Rule | Example: guest 1, account 2 | Problem |
|------|-----------------------------|---------|
| Sum | 3 | Doubles items the user added on both devices; not idempotent on retry |
| Max | 2 | Rarely surprises anyone; idempotent |
| Guest wins | 1 | Silently discards the account's choice |
| Ask the user | prompt | Friction at login, when people want to get on with shopping |

**You:** I'd take **max**, capped at the item's per-customer limit, and show a one-line notice: "We added 2 items from your earlier visit." Max has a property that matters here: applying it twice gives the same answer, so a retried merge is harmless.

**You:** The mechanics:

1. Conditionally set `cart_meta(g#abc).mergedInto = u#123`, only if it's currently empty. This is the lock; a second tab logging in at the same moment fails the condition and just reads the merged cart.
2. For each guest line, write into `u#123` with `qty = max(existing, guest)`. Tombstoned lines in the account cart stay deleted unless the guest line is newer than the tombstone.
3. Delete the guest lines, and clear the guest cookie so the browser now uses `u#123`.

**Interviewer:** What if the service crashes after step 1, halfway through step 2?

**You:** The marker is set, so a new merge attempt sees `mergedInto` already filled. That marker can't mean "done", so I'd make it a small state: `MERGING` then `MERGED`. On the next request from that session, if the guest cart is still `MERGING`, the service reruns step 2. Because max is idempotent, rerunning lines that were already merged changes nothing. Until the merge finishes, reads of `u#123` also union in the guest lines, so the user never sees items vanish.

> **Coach:** Choosing the merge rule partly because it's idempotent, and saying so, is what separates a good answer from a product-opinion answer. It turns crash recovery into "just run it again".

## Deep dive: Cross-device consistency and price staleness

**Interviewer:** Two devices, same account, editing at once. What happens?

**You:** Most concurrent edits touch different lines, and with one row per line they simply don't conflict. For the same line, each write is last-writer-wins on that row, using the server's timestamp from a single region. So "phone deletes headphones" and "laptop sets headphones to 2" resolve to whichever arrived later. That's acceptable; both were explicit choices about the same item.

**You:** Deletes are tombstones rather than physical deletes, cleaned up after a few days. That avoids a known anomaly: Amazon's published Dynamo paper describes how merging divergent cart versions by union could make deleted items reappear. With per-line rows, a single home region for each user's cart writes, and tombstones, we don't get resurrection.

**Interviewer:** What about multi-region?

**You:** I'd home each user's cart in one region and route writes there, with async replicas elsewhere for reads during failover. Active-active writes with a global table would work for different lines, but same-line conflicts would then depend on clocks in different regions. For a cart, a short failover window is better than subtle merge bugs.

**Interviewer:** Now prices. 120k lookups a second?

**You:** There are three options: store the price at add time and show it (cheap but wrong), call pricing live on every view (correct but 120k calls a second), or cache with invalidation. I'd do the third. The pricing engine sits behind a cache of `offerId -> {price, stock, promo}` with a 60-second TTL, and price-change events from Kafka evict entries early. Popular items dominate carts, so the hit rate is high and the engine sees maybe a few thousand calls a second.

**You:** The cart shows the cached current price and compares it with `priceSeen`; if they differ, it shows "Price changed from $49 to $44". Cart-level promotions, like "buy 2 get 1", are computed by the pricing engine from the whole cart, not stored.

**Interviewer:** A lightning deal ends while the customer is on the final review page. What do they pay?

**You:** When they open the review page, checkout gets a **price quote** from the pricing engine: a signed token with each line's price and an expiry of about 10 minutes. If they place the order within that window, we honor the quoted price; after it expires, checkout re-prices and shows the new total before charging. The customer is never charged a price they didn't see.

## Bottlenecks and trade-offs

**You:** Where it could hurt:

- **Pricing engine outage:** the cart still renders from cached or `priceSeen` prices, marked "price will be confirmed at checkout". Adding to cart doesn't depend on pricing at all.
- **Hot carts:** one cart is one partition, but even a reseller's 500-line cart is small. I'd cap carts at a few hundred lines anyway.
- **Session store failure:** users get logged out and guests may get a new cookie; the carts themselves are durable. I'd replicate Redis and accept that rare case.
- **10× spike during a sale:** reads scale with partitions; the badge cache and price cache absorb most of it. Writes at 100k a second are still fine for an on-demand KV store, as long as the keys are spread out, and they are, since each cart is its own key.
- **Monitoring:** add-to-cart success rate (alert below 99.95%), cart read p99, price-cache hit rate, merge failures and stuck `MERGING` markers, and checkout rejections caused by price changes.

**You:** What I gave up: last-writer-wins on the same line instead of perfect merging; strongly consistent reads, which cost more; a single write region per cart, which means a short write pause on regional failover; and display prices that can be up to a minute stale.

## Wrap-up

**Interviewer:** What would you add with more time?

**You:** To recap: carts are rows per line in a durable key-value store keyed by user or guest ID, read with strong consistency and edited with idempotent single-line writes. Login merges the guest cart with an idempotent max rule behind a merge marker. Prices come from a cached pricing engine, with a signed quote at checkout so customers pay what they saw. Next, I'd push "cart changed" to the user's other open devices over an existing app channel. I'd add a price-drop notification for saved-for-later items using the same price-change events. And I'd add an abandoned-cart reminder, driven from the cart change stream.

**Interviewer:** Good.

> **Coach:** Every extension here reuses a stream or component already in the design. That's the pattern for a strong wrap-up: build on what you have instead of adding new boxes.

## Cheat sheet

- **Core idea:** a cart is a partition of line rows (`cartKey`, `offerId`) in a durable KV store, not a blob in Redis.
- **Numbers:** ~50k cart reads/sec peak, mostly the badge; ~120k price lookups/sec before caching; under 0.5 TB of cart data.
- **Merge:** a guest cart merges into the user cart with max(qty), which is idempotent, behind a `MERGING/MERGED` marker; rerun after a crash.
- **Concurrency:** one row per line means different items never conflict; same line is last-writer-wins; tombstones stop deleted items reappearing.
- **Price staleness:** cached prices with a 60 s TTL plus event-driven eviction; "price changed" flags; a signed 10-minute quote at checkout.
- **Consistency:** strongly consistent reads for the cart page (read-your-writes); eventual for the badge.
- **Trap:** summing quantities on merge, or overwriting the whole cart from each device.
