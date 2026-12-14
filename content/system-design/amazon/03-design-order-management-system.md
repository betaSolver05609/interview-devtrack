---
title: Design an Order Management System
summary: Drive every order from placed to delivered or returned across payment, inventory and warehouses, with partial shipments and compensations that never lose or duplicate an order.
level: Medium
topics: [State machines, Distributed transactions, Message queues, Idempotency, Transactional outbox]
---

## Clarify requirements

**Interviewer:** Design an order management system. It tracks an order through its lifecycle: placed, paid, shipped, delivered, and possibly returned.

**You:** Let me check the boundaries. Does the OMS own checkout, meaning it creates the order and coordinates payment and inventory, or does it receive an already-paid order?

**Interviewer:** It owns the order from the moment the customer clicks "place order". Payment, inventory and warehouses are separate services you call.

**You:** Can one order be split? For example, three items shipping from two warehouses on different days, and the customer returning just one of them?

**Interviewer:** Yes, all of that. Partial shipments and partial returns are normal.

**You:** What about cancellations? Can a customer cancel after part of the order has shipped?

**Interviewer:** They can cancel anything that hasn't shipped yet.

**You:** Scale and retention?

**Interviewer:** 10 million orders a day, 10× that at peak events. Order history must be kept for seven years.

**You:** And the hard guarantees? I'd assume no order is ever lost or created twice, the customer is never charged for something we can't ship without being refunded, and status can lag by a few seconds.

**Interviewer:** That's right.

**You:** Last one: who needs to know about state changes? Customers by email and push, and also internal teams like finance and analytics?

**Interviewer:** Yes, all of them.

**You:** Here's the summary.

- **Functional:** create an order; coordinate payment and inventory; split into shipments; track each shipment through picked, shipped, delivered; cancel unshipped items; return and refund individual items; notify customers and publish events to internal consumers; show order history for seven years.
- **Non-functional:** no lost or duplicate orders; every transition valid and auditable; status visible within seconds; ~1,200 orders/sec at peak; survive any one service being down by retrying rather than failing orders.

**Interviewer:** Good.

> **Coach:** The split-order question is the one to ask. Once the interviewer says items ship and return independently, you know a single `orders.status` column can't be the whole model.

## Estimate scale

**You:** Quick numbers.

| Quantity | Working | Result |
|----------|---------|--------|
| Orders | 10M / day ÷ 86,400 | ~115 / sec avg, ~1,200 / sec peak |
| Events | ~15 state changes per order | ~1,700 / sec avg, ~18k / sec peak |
| Order rows over 7 years | 10M × 365 × 7 × ~3 KB | ~75 TB |
| Event history | 15 × ~500 B per order × 25B orders | ~190 TB |
| Order lookups | customers check status ~5× per order | ~600 / sec avg |

**You:** 1,200 order writes a second, plus updates, is comfortably a sharded relational database. 75 TB over seven years means I'd keep about 90 days of orders hot in the transactional store, around 3 TB, and move older orders to cheaper storage that can still answer "show my 2021 orders". The event stream at 18k a second is a normal Kafka workload. So the challenge is correctness across services, not throughput.

## API design

**You:** The external API is small. Most transitions arrive as events from other services.

```text
POST /v1/orders            Idempotency-Key: <uuid>
  { userId, lines: [{offerId, qty}], addressId, paymentMethodId }
  201 -> { orderId, status: "PENDING" }
GET  /v1/orders/{orderId}  -> { status, lines[], shipments[], history[] }
POST /v1/orders/{orderId}/cancel   { lineIds[] }     -> 202
POST /v1/orders/{orderId}/returns  { lineId, qty, reason } -> { returnId }

Events consumed:  PaymentAuthorized, PaymentFailed, StockReserved,
                  ShipmentPicked, ShipmentShipped, ShipmentDelivered,
                  ReturnReceived, RefundIssued
Events published: OrderPlaced, OrderConfirmed, LineCancelled,
                  ShipmentStatusChanged, OrderCompleted
```

**You:** Cancel returns 202 because it's a request: a line that's already being packed may not be cancellable, and the result comes back as an event.

## Data model

**You:** Order, then shipments, then lines, each with its own state.

```text
orders        orderId PK, userId, status (derived), totals, version, createdAt
order_lines   (orderId, lineId) PK, offerId, qty, unitPrice,
              qtyCancelled, qtyShipped, qtyReturned, shipmentId
shipments     shipmentId PK, orderId, warehouseId, status, carrier,
              trackingNo, version
order_events  (orderId, seq) PK, type, payload, causedByEventId, ts
outbox        id PK, aggregateId, type, payload, publishedAt
processed     (consumer, eventId) PK          -- dedupe for incoming events
```

**You:** Postgres or Aurora, sharded by `orderId` hash, with a secondary table `orders_by_user(userId, createdAt)` for history. I want relational transactions because one transition touches several rows: the shipment status, the line quantities, the derived order status, an `order_events` row and an `outbox` row must all change together or not at all. `order_events` is the audit trail; it's append-only.

**Interviewer:** Why is the order status "derived"?

**You:** Because with partial shipments, the truth is per shipment and per line. The order status is a roll-up: if every shipment is delivered, it's `DELIVERED`; if some are shipped and some aren't, `PARTIALLY_SHIPPED`. Computing it in the same transaction keeps it consistent without anyone setting it by hand.

## High-level design

**You:** Here's the overall shape.

```text
 client --> API --> +-------------------------+
                    |  Order service          |
                    |  (state machine +       |
                    |   saga orchestrator)    |
                    +-----+-------------+-----+
                          |             |  commands (idempotent RPC)
       one tx: order +    |             +----------------+
       event + outbox row |             |                |
                          v             v                v
                    +-----------+   +-----------+  +------------+
                    | Orders DB |   | Payment   |  | Inventory  |
                    | + outbox  |   | service   |  | service    |
                    +-----+-----+   +-----------+  +------------+
                          | CDC / relay
                          v
               +-----------------------+
               | Kafka: order-events   |  (partitioned by orderId)
               +--+--------+--------+--+
                  |        |        |
                  v        v        v
          Fulfillment  Notification  Finance /
          service      service       analytics
              |
              +--> shipment events --> back to Order service
```

**You:** **Placing an order:** the order service checks the idempotency key, writes the order as `PENDING` with an `OrderPlaced` outbox row in one transaction, and returns. Then the orchestrator runs the saga: reserve stock, authorize payment, and on both succeeding, transition to `CONFIRMED`. A relay reads the outbox, through Postgres logical replication or by polling, and publishes to Kafka.

**You:** **Fulfillment:** the fulfillment service consumes `OrderConfirmed`, decides which warehouse ships which lines, and tells the order service the shipment plan. From then on, warehouse events like `ShipmentShipped` come back, and each one is a state transition on a shipment.

**Interviewer:** Why the outbox? Why not write to the database and then publish to Kafka?

**You:** Because those are two systems, and the process can die between them. Write then publish, and a crash means the state changed but nobody hears about it: the customer is never emailed and the warehouse never ships. Publish then write, and a crash means everyone heard about a change that didn't happen. The outbox puts the event in the same database transaction as the state change, and the relay publishes it at least once afterwards. Consumers dedupe by event ID.

> **Coach:** Naming the dual-write problem, and why the outbox fixes it, is the single most important thing in this round. Without it, the rest of the event-driven design is quietly unreliable.

## Deep dive: State machine and partial fulfillment

**Interviewer:** Show me the state machine.

**You:** Two levels. Shipments carry the physical lifecycle, and lines carry quantities.

```text
Order (derived):  PENDING -> CONFIRMED -> PARTIALLY_SHIPPED -> SHIPPED
                  -> PARTIALLY_DELIVERED -> DELIVERED -> COMPLETED
                  PENDING -> CANCELLED      (payment or stock failed)

Shipment:  PLANNED -> PICKING -> PACKED -> SHIPPED -> DELIVERED
           PLANNED | PICKING -> CANCELLED
           SHIPPED -> LOST | RETURNED_TO_SENDER
Line quantities: qty = cancelled + shipped + pending; returned <= delivered
```

**You:** Transitions live in a table: `(entity, fromState, event) -> toState, actions`. Applying an event is one transaction:

1. Insert `(consumer, eventId)` into `processed`. If it already exists, this is a duplicate, so stop.
2. Load the shipment and check the table allows `fromState + event`. If not, it's invalid: record it and alert, don't apply it.
3. `UPDATE shipments SET status = :to, version = version + 1 WHERE id = :id AND version = :v`.
4. Update line quantities, recompute the order's derived status, append to `order_events`, and write the outbox row.

**Interviewer:** Kafka gives you at-least-once and you partition by order. What if `Delivered` arrives before `Shipped`?

**You:** Partitioning by `orderId` keeps events from one producer in order, but the carrier's delivery scan and the warehouse's ship confirmation come from different systems, so they can still cross. I'd handle it in the state machine rather than hoping. `DELIVERED` is allowed from `PACKED` as well as `SHIPPED`, and it fills in the missing ship event with an "inferred" flag. More generally, any event that's invalid for the current state but might become valid gets parked and retried a few times with backoff before going to a dead-letter queue for a human.

**You:** For returns, a return is its own small entity: `REQUESTED -> LABEL_ISSUED -> RECEIVED -> REFUNDED`, against a line and a quantity. The order moves to `COMPLETED` only once every line is delivered or cancelled and the return window has closed.

## Deep dive: Distributed transactions and compensation

**Interviewer:** Placing an order touches inventory and payment. How do you keep them consistent?

**You:** The options:

| Approach | How it works | Fit |
|----------|--------------|-----|
| Two-phase commit | Coordinator locks all participants, then commits | Payment providers don't support it; blocks on coordinator failure |
| Choreography | Each service reacts to the previous one's event | Loosely coupled, but the flow is spread across services and hard to follow |
| Orchestrated saga | Order service sends commands step by step and runs compensations | Flow and state in one place; easy to see where an order is stuck |

**You:** I'd orchestrate the critical path, from placing to confirmed, and use choreography for side effects like notifications and analytics. The saga for placing an order:

1. Reserve stock. Compensation: release the reservation.
2. Authorize payment. Compensation: void the authorization.
3. Confirm the order. No compensation needed; it's the end of the saga.

**You:** Each command carries `orderId + step` as an idempotency key, so retries are safe. The saga's progress is stored on the order row, so if the orchestrator restarts it resumes from the last recorded step. Hand-rolling this is fine, but a durable workflow engine like Temporal or AWS Step Functions gives you persisted steps, timers and retries out of the box.

**Interviewer:** Compensation sounds easy on a whiteboard. Give me a hard one.

**You:** The item ships from warehouse A, but warehouse B finds the second item damaged during picking, and there's no other stock. We've already authorized payment for both. The compensation is **partial**: cancel that line (`qtyCancelled += 1`), release its reservation, and since we only capture on shipment, capture only the shipped line's amount. If payment had already been captured, it would be a refund for that line instead. Then notify the customer: "One item is cancelled; you have not been charged for it."

**You:** Two principles there. First, compensation is semantic, not an undo: we can't unsend an email, so we send a correcting one. Second, compensations must themselves be retried until they succeed. If the refund call keeps failing, it backs off, then goes to a dead-letter queue and an operations dashboard. A stuck refund is a page to on-call, not a log line.

**Interviewer:** And timeouts? What if payment never answers?

**You:** Every waiting state has a deadline. When we enter `PENDING`, we also write a durable timer, a row in a `timers(dueAt, orderId, step)` table that a poller scans by `dueAt`. If payment hasn't answered in 30 minutes, the timer fires and the orchestrator asks payment for the status of that idempotency key before deciding to cancel. Same for "shipped but no delivery scan in 30 days": that opens a lost-package investigation.

> **Coach:** Interviewers push on compensation because naive answers assume failure is clean. Partial compensation, retrying the compensation itself, and timers for "never answered" are the three things to say.

## Bottlenecks and trade-offs

**You:** Here's what would strain.

- **Peak events:** 10× order volume is about 1,200 writes a second across the shards. Kafka absorbs bursts of shipment events, and consumers scale by partition.
- **Hot orders:** essentially none. A business order with thousands of lines gets many shipment events, but they're still on one shard and arrive over hours.
- **Relay lag:** if the outbox relay falls behind, notifications are late but nothing is lost. I'd alert on the age of the oldest unpublished outbox row.
- **Poison events:** after a few retries an event goes to a dead-letter queue, so one malformed carrier event can't block a partition.
- **Archive:** orders older than 90 days move to object storage in Parquet, keyed by user and month, with a slower history API on top.
- **Monitoring:** orders stuck in each state beyond its expected time (the best health signal), saga failure and compensation rates, dead-letter queue depth, consumer lag, and invalid-transition counts.

**You:** What I traded away: status is eventually consistent across services by a few seconds; the orchestrator is a central component that has to be highly available, which I accept for its clarity; and at-least-once delivery means every consumer must dedupe.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: an order service runs explicit state machines at the shipment and line level and derives the order status from them. Every transition is one database transaction that also writes an audit event and an outbox row, so publishing to Kafka is reliable. An orchestrated saga with idempotent steps, durable timers and retried compensations handles payment and inventory, including partial cancellation. With more time, I'd add a customer-facing timeline built from `order_events`, rebuild the derived status from the event log to catch drift, and add per-seller views of shipments for a marketplace.

**Interviewer:** Good, let's stop.

## Cheat sheet

- **Core idea:** explicit state machines per shipment and per line; order status is a derived roll-up.
- **Numbers:** ~115 orders/sec avg, ~1,200 peak; ~18k events/sec peak; ~75 TB of orders over 7 years, about 90 days hot.
- **Outbox:** state change, audit event and outbox row in one transaction; a relay publishes at least once; consumers dedupe by event ID.
- **Sagas:** orchestrate the critical path (reserve, authorize, confirm), choreograph side effects; every step idempotent by `orderId + step`.
- **Compensation:** semantic and often partial (cancel one line, capture less); compensations are retried, and failures go to a DLQ and a human.
- **Timers:** every waiting state has a durable deadline; check the source of truth before compensating.
- **Trap:** a single `status` column, and "write to the DB then publish to Kafka" with no outbox.
