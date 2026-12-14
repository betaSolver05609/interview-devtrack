---
title: Design Amazon.com / E-Commerce Platform
summary: Serve browsing, search, cart and checkout over 500 million listings, without ever overselling stock when a flash sale brings millions of buyers at once.
level: Hard
topics: [Microservices, Search indexing, Caching, Distributed transactions, Idempotency, Rate limiting]
---

## Clarify requirements

**Interviewer:** Let's design an e-commerce platform like Amazon.com. Customers browse a catalog, search, add items to a cart, check out, and the order gets fulfilled.

**You:** That's a lot of surface, so let me agree on the depth first. Do you want the end-to-end architecture across catalog, search, cart, checkout and orders, with a couple of areas in depth, or one service in detail?

**Interviewer:** End-to-end, and you pick the deep dives. I care most about checkout and inventory.

**You:** Is this a first-party store only, or a marketplace where third-party sellers list the same product with their own price and stock?

**Interviewer:** Marketplace. Several sellers can offer the same product.

**You:** Then I'll separate a *product* (the thing) from an *offer* (a seller's price and stock for it). What's the scale: catalog size, customers, orders?

**Interviewer:** About 500 million offers, 300 million active customers, 10 million orders on a normal day. And flash sales, where one deal gets hammered.

**You:** How big is a flash sale? For example, 10,000 units and a million people clicking at the same second?

**Interviewer:** Roughly. Say 10k units and a couple of million people waiting for the deal to open.

**You:** What do we owe customers on consistency? I'm assuming we must never confirm an order we can't ship, but the product page can say "in stock" for a few seconds after the last unit sells, as long as checkout catches it.

**Interviewer:** Yes. No overselling at checkout. Display can be slightly stale.

**You:** And payments: are we building a processor, or calling an external one?

**Interviewer:** External. Treat it as an API that can be slow or fail.

**You:** Here's what I've got.

- **Functional:** browse product pages; search with filters; add to cart; check out with an address and payment method; track the order through fulfillment; flash-sale deals with limited quantity.
- **Non-functional:** product and search pages p99 under ~200 ms server-side; checkout under ~2 s; never oversell at checkout; no lost or duplicated orders; browsing stays up even if checkout is degraded; 99.99% availability for browse and cart.

**Interviewer:** Good.

> **Coach:** "Marketplace or first-party?" is the question that changes the data model: one product, many offers, each with its own stock. Asking it early stops you drawing a single `products.stock` column you'd have to undo later.

## Estimate scale

**You:** Let me size the main flows.

| Quantity | Working | Result |
|----------|---------|--------|
| Orders | 10M / day ÷ 86,400 s | ~115 / sec avg, ~1,200 / sec at 10× peak |
| Page views | ~100 views per order → 1B / day | ~12k / sec avg, ~100k / sec peak |
| Searches | ~30% of views | ~4k / sec avg, ~30k / sec peak |
| Catalog data | 500M × ~5 KB of text and attributes | ~2.5 TB |
| Images | 500M × ~6 images × ~200 KB | ~600 TB, in blob storage behind a CDN |
| Orders kept 5 years | 10M × 365 × 5 × ~2 KB | ~36 TB |

**You:** Three conclusions. Browsing is read-heavy by about 100 to 1, so caching and a CDN do most of the work. Order writes are modest: 1,200 a second is a sharded relational database, not a heroic system. The real stress is the flash sale. Two million people in ten seconds is ~200k requests a second aimed at **one** SKU row with 10k units. That's a hot-key problem, and 99.5% of those people must be told "sold out" cheaply.

## API design

**You:** The customer-facing calls, with checkout being the one that needs care.

```text
GET  /v1/products/{productId}         -> product, offers[], stockHint
GET  /v1/search?q=&filters=&cursor=   -> results[], facets{}, nextCursor
POST /v1/cart/items  { offerId, qty } -> cart { items[], version }
POST /v1/checkout
  headers: Idempotency-Key: <uuid>
  body:    { cartVersion, addressId, paymentMethodId }
  202 ->   { orderId, status: "PENDING_PAYMENT" }
  409 ->   { outOfStock: [offerId], priceChanged: [offerId] }
GET  /v1/orders/{orderId}             -> status, shipments[]
```

**You:** The idempotency key on checkout is the important detail. A double-click or a mobile retry after a timeout must return the same order, not create a second one. `cartVersion` lets us reject a checkout if the cart changed in another tab after the customer reviewed it.

## Data model

**You:** Each service owns its data.

```text
product      productId PK   title, brand, categoryPath, attributes{}, images[]
offer        (productId, sellerId) PK   price, condition, fulfillmentType
inventory    (offerId, warehouseId) PK  onHand, reserved
reservation  reservationId PK  orderId, offerId, warehouseId, qty,
                               state (HELD|COMMITTED|RELEASED), expiresAt
order        orderId PK  userId, status, lines[], totals, paymentRef
idempotency  key PK  orderId, responseHash, expiresAt (24 h)
```

**You:** Catalog and offers go in a key-value or document store like DynamoDB, partitioned by a hash of `productId`. Lookups are by key, and hashing avoids the hot partitions we'd get partitioning by category. Inventory needs atomic conditional updates on one row, so it's a store with strong per-key consistency: DynamoDB conditional writes or sharded Postgres, partitioned by `offerId`. Orders go in sharded Postgres or Aurora keyed by `userId`, with the shard embedded in the `orderId` so both "get order" and "my orders" hit one shard. The search index is a derived copy, never the source of truth.

**Interviewer:** Why not keep stock on the product document?

**You:** Different write rates and different consistency. The product document is cached at the CDN for a minute and rarely changes; stock changes on every sale. Putting them together means every sale invalidates a cached page, and a hot deal turns the catalog into a write hotspot.

## High-level design

**You:** Here's the overall shape.

```text
 web / app --> CDN (images, static assets, cached product JSON)
                 |
                 v
         +---------------+
         |  API gateway  |  auth, rate limits, waiting room
         +-------+-------+
                 |
   +---------+---+------+------------+-------------+
   v         v          v            v             v
+-------+ +-------+ +-------+ +------------+ +-----------+
|Product| |Search | | Cart  | |  Checkout  | |   Order   |
|service| |service| |service| |orchestrator| |  service  |
+---+---+ +---+---+ +---+---+ +--+------+--+ +-----+-----+
    |         |         |        |      |          |
    v         v         v        v      v          v
 Catalog   Search    Cart KV  Inventory Payment  Orders DB
   KV      index              service  provider  + outbox
    |        ^                                     |
    +-> CDC -+ (Kafka -> bulk indexer)             v
                                         Kafka: order events
                                         -> fulfillment, email,
                                            analytics
```

**You:** **Read path:** a product page is served mostly from the CDN: the product JSON is cached for about a minute. The page then makes one small, uncached call for current price and a stock hint, which the inventory service answers from a cache refreshed every few seconds. Search goes to the search service, which fans out to the index shards.

**You:** **Checkout path**, step by step:

1. The orchestrator looks up the idempotency key. If it's seen it, it returns the stored result.
2. It re-prices every line from the offer service. Cart prices are hints; checkout prices are authoritative.
3. It asks inventory to **reserve** each line, which holds stock for 15 minutes.
4. It writes the order as `PENDING_PAYMENT`, plus an outbox row, in one local transaction.
5. It asks the payment provider to **authorize** (not capture) with our own idempotency key.
6. On success it marks the order `CONFIRMED` and commits the reservations. The outbox relay publishes `OrderConfirmed` to Kafka, and fulfillment picks it up. We capture the payment when the item ships.
7. On a decline, it releases the reservations and marks the order `PAYMENT_FAILED`.

**Interviewer:** Why not a distributed transaction across inventory, orders and payment?

**You:** Two-phase commit doesn't fit. The payment provider won't take part in our transaction protocol, 2PC holds locks while waiting on the slowest participant, and a coordinator crash leaves participants blocked. A saga fits better: each step is a local transaction with a compensating action (release stock, void the authorization), every step is idempotent, and reservations expire on their own as a safety net.

**Interviewer:** How does search keep up with 500 million listings changing?

**You:** Catalog and offer changes stream through change data capture into Kafka, and an indexer writes them in bulk to OpenSearch. With ~500M documents at ~2 KB each indexed, that's roughly a terabyte before replicas, so I'd use around 50 primary shards of 20–40 GB, hashed by `productId`, with two replicas each for read throughput. A refresh interval of a second or two gives near-real-time results. Price and availability change often, so they get partial-document updates rather than full reindexes.

> **Coach:** Walking checkout as numbered steps is what the interviewer wants to see here. Each step is a place you can later say "and if this fails…", which sets up the deep dive.

## Deep dive: Inventory-order consistency

**Interviewer:** Let's go deeper on not overselling. How does a reservation work?

**You:** Here are the options.

| Approach | How it works | Problem |
|----------|--------------|---------|
| Read then write | Read `available`, check it, write the new value | Two buyers read 1 and both write 0: oversold |
| Row lock | `SELECT ... FOR UPDATE`, then update | Correct, but holds a lock across round trips; queues up on hot SKUs |
| Conditional decrement | One atomic write that succeeds only if enough stock remains | Correct in one round trip; a hot row is still one row |
| Sharded counters | Split a SKU's stock into N buckets | Only worth it for very hot SKUs |

**You:** I'd use the conditional decrement as the default. In Postgres it's `UPDATE inventory SET reserved = reserved + :q WHERE offer_id = :o AND warehouse_id = :w AND on_hand - reserved >= :q`, and zero rows updated means out of stock. In DynamoDB it's an `UpdateItem` with a condition expression. The reservation row is written in the same transaction, so stock and reservation can't disagree.

**You:** For a multi-item cart, I reserve all lines in one transaction where the store supports it, or one by one in sorted `offerId` order and release the ones already held if a later line fails. The sorted order avoids deadlocks between two carts that share items.

**You:** Reservations have an `expiresAt` 15 minutes out. A sweeper releases expired `HELD` reservations with a conditional update, `HELD -> RELEASED`, so running it twice is harmless, and it doesn't release a reservation that was just committed.

**Interviewer:** Here's a nasty one. Payment is authorized, then your orchestrator crashes before marking the order confirmed. The reservation expires, the unit goes to someone else, and you've charged a customer for something you can't ship.

**You:** Right, the sweeper can't just look at the clock. Before releasing an expired reservation it checks the order. If the order is still `PENDING_PAYMENT`, it asks the payment provider for the status of that attempt using our idempotency key. If it was authorized, it finishes the saga: confirm the order and commit the reservation. If it was declined or never arrived, it voids anything outstanding and releases the stock. Only reservations whose payment outcome is known are released. I'd also set the reservation TTL well above the payment timeout, say 15 minutes against 30 seconds, so this path is rare. And since we authorize rather than capture, the worst case is a hold that drops off, not a charge.

> **Coach:** The interviewer is probing whether your compensation logic handles "unknown outcome", not just "failed". Resolving the unknown state by asking the source of truth before compensating is the senior answer.

## Deep dive: Flash sales

**Interviewer:** Now the deal: 10k units, two million people at 10:00:00.

**You:** The conditional decrement is correct, but one row can't take 200k writes a second. DynamoDB documents a limit of about 1,000 write units per second per partition, and a single hot Postgres row manages maybe a few thousand updates a second under lock contention. So I'd put layers in front that reject most people before they reach the database.

1. **Static edge.** The deal page and countdown are static and served from the CDN. The client gets server time once, so nobody refreshes to see whether the deal has started.
2. **Waiting room at the gateway.** At open, arrivals get a signed queue token. The gateway admits tokens at a fixed rate, say 5k a second, in random order among everyone who arrived in the first few seconds, so the fastest bot doesn't automatically win.
3. **Fast gate in Redis.** Admitted requests run a Lua script on a deal counter: if `remaining >= qty`, decrement and return a claim, otherwise return "sold out". It's one in-memory operation, and one Redis shard handles ~100k of these a second. After 10k claims, everyone else gets "sold out" in a millisecond.
4. **Real reservation.** Only claim holders call the inventory service. That's at most 10k conditional writes, spread over a minute or so: easy for one row.
5. **Per-customer limit.** A conditional insert of `(dealId, userId)` enforces one unit per customer.

**Interviewer:** What if Redis fails over and the replica hasn't seen the last few hundred decrements?

**You:** Then the counter is too high and we admit a few hundred extra claim holders. That's safe: the database's conditional write is still the source of truth, so the extra ones get "sold out" at reservation time. Redis is only a filter that may let too many through, never one that decides a sale. The opposite failure, claims that are abandoned, is handled by the claim expiring with the reservation and putting the unit back in both the counter and the database.

**You:** During the sale I'd also turn off non-essential calls on the deal page, like recommendations and "customers also bought", so they don't compete for capacity.

## Bottlenecks and trade-offs

**You:** Here's what I'd watch.

- **Hot product pages:** a viral product is a hot key. The CDN and a short TTL absorb it, and request coalescing at the cache means one miss goes to the backend, not a thousand.
- **Payment provider outage:** checkout degrades, but browse and cart stay up. I'd keep a second provider behind a circuit breaker and route to it when the primary's error rate crosses a threshold.
- **Cart availability:** adding to cart should almost never fail. Amazon's published Dynamo paper used the shopping cart as its example of a workload that must stay writable during failures, accepting merge conflicts. I'd keep the cart in a replicated key-value store for the same reason.
- **Kafka lag:** if indexing or fulfillment consumers fall behind, search is stale or shipping is late, but orders are safe in the database and outbox.
- **10× spike:** stateless services autoscale; the gateway sheds load by priority, with checkout above browse and browse above recommendations.
- **Monitoring:** orders per minute against the same minute last week (the best single health signal), checkout error rate, payment authorization latency, reservation expiry rate, and an oversell counter that should always read zero.

**You:** What I traded away: display stock can be seconds stale; flash-sale fairness is randomized rather than strict first-come; and the saga gives eventual consistency between order and payment, with a reconciler, instead of atomic commit.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: a CDN-heavy read path over a catalog partitioned by product, search kept in sync through CDC, and a checkout saga that reserves stock with conditional writes, authorizes payment idempotently and resolves unknown outcomes before releasing anything. Flash sales add a waiting room and a Redis gate so only about as many buyers as there are units ever reach the inventory row. With more time, I'd add multi-region active-active for browse and cart, with inventory writes homed in the region that owns the warehouse. I'd also route each order to the best fulfillment center by delivery promise, and add fraud scoring as a saga step before authorization.

**Interviewer:** Good, that's time.

## Cheat sheet

- **Core idea:** read-heavy browsing served by CDN and caches; checkout as an idempotent saga of reserve stock, create order, authorize payment.
- **Numbers:** ~115 orders/sec average, ~1,200 peak; ~100k page views/sec peak; 500M offers ≈ 2.5 TB of catalog text, ~1 TB search index.
- **No overselling:** an atomic conditional decrement (`available >= qty`) plus a reservation row in the same transaction, with a 15-minute expiry.
- **Unknown outcomes:** before releasing an expired reservation, ask the payment provider what happened, then complete or compensate.
- **Flash sale:** waiting room, then a Redis Lua gate, then the database. Redis may let too many through; the database decides.
- **Separate product from offer and stock:** different write rates and caching needs.
- **Trap:** using 2PC across payment and inventory, or a read-then-write stock check.
