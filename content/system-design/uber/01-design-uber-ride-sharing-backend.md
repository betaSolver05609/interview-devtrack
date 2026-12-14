---
title: Design Uber / Ride-Sharing Backend
summary: Take a rider from request to paid trip by matching a nearby driver in seconds, without ever assigning one driver to two trips or losing trip state.
level: Hard
topics: [Geospatial indexing, State machines, Sharding, Idempotency, Message queues]
---

## Clarify requirements

**Interviewer:** Let's design the backend for a ride-sharing app like Uber. A rider requests a trip, we find a driver, the trip happens, and the rider pays.

**You:** That's a big surface, so I'd like to agree where to spend the time. Is the focus the end-to-end trip lifecycle (request, match, pickup, trip, payment), rather than going deep on one piece like maps or the spatial index?

**Interviewer:** Yes, the whole lifecycle. Treat routing and the payment processor as services you can call.

**You:** How does matching work from the driver's side? Do we broadcast the request to several drivers and the first to accept wins, or do we offer it to one driver at a time?

**Interviewer:** What would you do?

**You:** I'd offer it to one driver at a time, with a short timeout, about 15 seconds. Broadcasting is faster on paper, but it makes drivers race, wastes everyone else's attention, and turns assignment into a contention problem. Sequential offers also let us choose the best driver rather than the fastest thumb. If acceptance rates are low in a market we can offer to two or three in parallel later.

**Interviewer:** Fine, go with sequential offers.

**You:** Does the rider give a destination up front, and do they see a price before confirming?

**Interviewer:** Yes. Destination is required and the rider sees an upfront price.

**You:** What's the scale? Trips per day, and online drivers at peak?

**Interviewer:** Around 20 million trips a day globally, and about 1.5 million drivers online at peak.

**You:** What are the hard guarantees? My guess is that a driver must never be assigned two trips at once, and a trip must never be charged twice or silently lost.

**Interviewer:** Correct. And matching should feel fast: the rider should hear about a driver within a few seconds in normal conditions.

**You:** Last one: what happens when apps lose connectivity, say a driver goes into a tunnel mid-trip?

**Interviewer:** That's normal. The trip has to continue and the state has to be right when they reconnect.

**You:** So here's what I have.

- **Functional:** rider gets a quote and requests a trip; we find candidates nearby and offer to one driver at a time; driver accepts; we track arrival, pickup, trip and dropoff; we compute the final fare and charge the rider; both sides see trip history.
- **Non-functional:** match within ~5 s at p50 and ~15 s at p95 when supply exists; no double assignment of a driver; trip state is durable and strongly consistent per trip; location data is eventually consistent; the system keeps working through flaky mobile connections; city-level failure isolation.

**Interviewer:** Good.

> **Coach:** Settling "broadcast or sequential offer" early is what makes this round tractable. It decides whether assignment is a race to resolve or a decision you control, and the rest of the design follows from it.

## Estimate scale

**You:** Let me size the main flows.

| Quantity | Working | Result |
|----------|---------|--------|
| Trip requests | 20M / day ÷ 86,400 | ~230 / sec avg, ~1k / sec peak |
| Trip state changes | ~8 per trip × 1k | ~8k writes / sec peak |
| Driver location updates | 1.5M ÷ 4 s | ~375k / sec |
| Driver offers | ~2 offers per trip × 1k | ~2k / sec peak |
| Trip records | 20M × ~5 KB × 365 | ~35 TB / year |

**You:** The interesting split is that trip writes are modest, about 8k a second at peak, which a sharded transactional store handles easily, but location updates are 50 times that. So the two have to live in different systems: locations in memory, trips in a durable store. Trips are also heavily local: a trip in São Paulo never touches state in Chicago, so partitioning by city gives isolation for free.

## API design

**You:** The rider and driver apps hold a persistent connection (WebSocket or gRPC stream) for pushes, plus these calls.

```text
POST /v1/quotes                       { pickup, dropoff, product }
  -> { quoteId, fareCents, currency, expiresAt }

POST /v1/trips                        Idempotency-Key: <uuid>
  { quoteId, paymentMethodId }  -> 201 { tripId, state: "MATCHING" }

POST /v1/offers/{offerId}/respond     (driver)  { decision: accept|decline }
  -> 200 { tripId } | 409 offer expired

POST /v1/trips/{tripId}/events        (driver)  Idempotency-Key
  { type: ARRIVED|STARTED|COMPLETED, ts, lat, lng }

POST /v1/trips/{tripId}/cancel        (either side)
```

**You:** The idempotency key on trip creation matters because a rider tapping "Request" on a bad connection will retry, and we must not create two trips. Driver trip events carry their own idempotency keys for the same reason.

## Data model

**You:** Three stores, each chosen for its access pattern.

```text
trips (durable, sharded by cityId)
  trip_id, city_id, rider_id, driver_id?, state, version,
  pickup, dropoff, quote_id, fare_cents, currency,
  requested_at, accepted_at, started_at, completed_at

trip_events (append-only)      trip_id, seq, type, payload, ts
driver_state (in memory, per city)
  driver_id -> { status: offline|available|offered|on_trip,
                 trip_id?, lat, lng, updated_at }
```

**You:** Trips go in a sharded transactional store, Postgres or MySQL sharded by city, because every state change is a conditional update on one row ("move from MATCHING to ACCEPTED only if version is 7"). Uber has written publicly about building Schemaless and later Docstore on MySQL for this kind of workload, but plain sharded Postgres is a fine answer. `trip_events` is an audit log that also feeds Kafka. Driver status and position live in memory because they change every few seconds.

## High-level design

**You:** Here's the overall shape.

```text
 rider app               driver app
    |  REST + push conn      |  location every 4 s, REST, push conn
    v                        v
 +-------------------------------+        +---------------------+
 |  API gateway / connection mgr |------->| Location service    |
 +--+-----------+-----------+----+        | (in-memory geo idx) |
    |           |           |             +----------+----------+
    v           v           v                        ^
 +-------+  +---------+  +-----------+   candidates  |
 | Quote |  |  Trip   |->| Dispatch  |---------------+
 |  svc  |  | service |  | (per city)|--> ETA service
 +-------+  +----+----+  +-----------+
                 |
       trips DB  |  Kafka (trip events)
                 v
       +-----------+   +---------+   +---------------+
       | Payments  |   | Notify  |   | Analytics/ML  |
       +-----------+   +---------+   +---------------+
```

**You:** The **request path**: the rider app gets a quote, which locks the price for a couple of minutes, then creates a trip with an idempotency key. The trip service writes the trip in state `MATCHING`, asks payments for a pre-authorization hold on the card, and hands the trip to the dispatch service for that city.

**You:** The **matching path**: dispatch asks the location service for available drivers within a few kilometers, then asks the ETA service for road-network ETAs for the top 20 or so, because straight-line distance is wrong across rivers and highways. It ranks them, picks one, marks that driver `offered`, and pushes an offer. On accept, the trip moves to `ACCEPTED` with that driver, and the rider is told.

**You:** The **trip path**: the driver app sends `ARRIVED`, `STARTED` and `COMPLETED` events. Each is a validated state transition on the trip row. During the trip, the driver's location stream is recorded for the route, and on completion the fare is computed from the recorded route and the quote, then payment is captured.

**Interviewer:** You said the location service. Isn't searching it the expensive part?

**You:** It's a well-understood part: an in-memory index of hierarchical cells, H3 in Uber's case since they published it, sharded by city, filtering out stale positions at query time. A query touches a few hundred entries and takes under a millisecond. I'd treat it as a building block here and spend our time on matching and trip state, since that's where correctness lives.

> **Coach:** Naming a component as "solved, here's its contract" and moving on is a valid move in a broad question. Interviewers penalize spending 15 minutes on the spatial index when they asked for the whole system.

## Deep dive: Matching without double assignment

**Interviewer:** Let's go deeper on matching. Two riders request at the same corner at the same moment. How do you stop both getting the same driver?

**You:** There are a few ways to make the claim on a driver safe.

| Option | How it works | Problem |
|--------|--------------|---------|
| Distributed lock (Redis `SETNX`) per driver | Lock driver, write trip, unlock | Lock can expire mid-operation or outlive a crashed holder; needs fencing anyway |
| Conditional write in a DB | `UPDATE drivers SET status='offered' WHERE id=? AND status='available'` | Correct, but adds a DB round trip per offer |
| Single owner per city | One dispatch worker owns a city's drivers and serializes decisions | No contention at all; must handle owner failover |

**You:** I'd use a single owner per city, or per sub-region for very large cities. Requests for a city are routed to the dispatch instance that owns it, which holds the driver state machine in memory and processes match decisions one batch at a time. Uber has described doing this kind of ownership with Ringpop, which uses consistent hashing over a gossip-based membership list to decide which node owns which key. Because one process owns the decision, "is this driver free?" is a local check, not a distributed one.

**You:** It also unlocks better matching. Rather than greedily grabbing the nearest driver for each request as it arrives, the owner can collect requests for one or two seconds and solve a small assignment problem: riders on one side, drivers on the other, edge weights from ETA. A greedy match can give the near driver to rider A when rider B had nobody else, leaving B with a 12-minute wait. Batching fixes that at the cost of about a second of latency.

**Interviewer:** And if the owning node dies?

**You:** Membership detects it within a few seconds, and the city's keys move to another node. The new owner rebuilds driver state from two sources: the trips DB tells it who is `on_trip`, and the location stream repopulates available drivers within one update interval, about 4 seconds. In-flight offers are the tricky part. Every offer has an ID and an expiry, and the trip row itself is the source of truth: accepting an offer is a conditional update `SET state='ACCEPTED', driver_id=? WHERE trip_id=? AND state='MATCHING' AND offer_id=?`. So if two owners briefly overlap during failover, at most one accept can win at the database, and the loser's driver gets a "this request is no longer available" message.

**Interviewer:** So you have both an in-memory owner and a DB check?

**You:** Yes, deliberately. The owner makes contention rare and decisions fast, and the conditional write makes the rare overlap safe. The DB check is cheap because it happens once per accept, about 1k a second at peak, not once per candidate considered.

> **Coach:** "A fast path that avoids contention plus a durable check that makes the corner case safe" is the pattern interviewers want for double-booking problems. A lock by itself isn't enough, because locks expire and holders pause.

## Deep dive: Trip state and failures

**Interviewer:** Walk me through trip state. What happens when things go wrong mid-trip?

**You:** The trip is a state machine with a version number, and every transition is a conditional update on the trip row.

```text
MATCHING -> ACCEPTED -> ARRIVED -> IN_PROGRESS -> COMPLETED -> PAID
    |           |           |
    +-----------+-----------+--> CANCELED (rider, driver, or no match)
```

**You:** Every client event carries an idempotency key and the client's timestamp. If the driver's `STARTED` event is retried three times through a tunnel, the second and third find the key already applied and return the current state. If an event isn't a legal transition from the current state, say `COMPLETED` arriving while we're still `ACCEPTED` because `STARTED` was lost, I'd accept the forward jump when it's unambiguous and record the missing step as inferred, rather than leaving a trip stuck. Backward transitions are always rejected.

**You:** For connectivity, the driver app is the source of truth during the trip. It keeps a local queue of events and GPS points and flushes them when it reconnects, so a 3-minute tunnel produces one burst of buffered points rather than a gap in the route. The fare is computed from the recorded route on the server; if the route has a gap, we fill it with the routing engine's path between the two known points.

**Interviewer:** What about the steps after completion, like payment? Those span services.

**You:** That's a saga, not a distributed transaction. When the trip commits `COMPLETED`, the same transaction writes a `TripCompleted` row to an outbox table, and a relay publishes it to Kafka. That avoids the dual-write problem where the DB commits but the Kafka publish is lost. Payments consumes it, computes the fare, and captures against the pre-authorization using the trip ID as the idempotency key with the processor, so redelivery can't charge twice. On success it emits `PaymentCaptured`, and the trip moves to `PAID`. If capture fails, the trip stays `COMPLETED` with a payment-due flag and goes into a retry and collections flow. The rider's ride never depends on the card working.

**You:** Timeouts drive the rest: an offer expires after 15 s and dispatch moves to the next driver; a trip stuck in `MATCHING` for 2 minutes is canceled with "no drivers available" and the hold is released; an `ACCEPTED` trip where the driver hasn't moved for 10 minutes triggers a reassignment prompt. Uber has published Cadence, a durable workflow engine, which is a natural fit for these per-trip timers, though a delay queue plus the state machine works too.

## Bottlenecks and trade-offs

**You:** Here's what I'd watch.

- **Hot cities and events:** a stadium emptying creates thousands of requests in one cell in a few minutes. The city owner may need to split by sub-region, and quoting should surge to shape demand. I'd shed load on quotes before trips.
- **Location firehose:** 375k updates a second go straight to the in-memory index, with Kafka only for downstream consumers. They never touch the trips DB.
- **Trip DB shard per city:** large cities get their own shards. A shard failover means a few seconds where new trips in that city can't be written, so the request path retries with the same idempotency key.
- **Push delivery:** offers depend on the driver's persistent connection. If it's down, we fall back to a platform push notification, and the 15 s offer timeout covers the case where neither arrives.
- **Monitoring:** match rate, time to match by city, offer acceptance rate, trips stuck in each state beyond expected durations, outbox lag and payment capture failures.

**You:** The trade-offs I chose: sequential offers over broadcast, giving up a little speed for better matches and no races; one owner per city, accepting a failover blip for simple, contention-free decisions; a second or so of batching to beat greedy matching; and eventual consistency everywhere except the trip row and the payment.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: an in-memory location index feeds a per-city dispatch owner that batches requests and offers each trip to one driver at a time; trips are a versioned state machine in a city-sharded transactional store, with conditional writes guarding assignment; and payment and everything else downstream run as an idempotent saga driven by outbox events. With more time I'd add forward dispatch, offering a new trip to a driver who is about to finish their current one. I'd also add pooled rides, where matching becomes route insertion rather than pairing, and multi-region failover for a city's dispatch owner.

**Interviewer:** Good, that's time.

> **Coach:** Forward dispatch is a strong extension because it follows directly from owning driver state in one place. Extensions that reuse your design read as depth; unrelated features read as filler.

## Cheat sheet

- **Core idea:** in-memory location index, plus a per-city dispatch owner, plus a trip state machine in a sharded transactional store.
- **Numbers:** 20M trips/day ≈ 1k requests/sec peak, ~8k trip writes/sec, but 375k location updates/sec, so keep locations out of the trips DB.
- **Matching:** offer to one driver at a time with a 15 s timeout; batch requests for 1–2 s and solve assignment instead of greedy nearest.
- **No double assignment:** a single owner per city makes contention rare; a conditional `UPDATE ... WHERE state='MATCHING'` makes failover overlap safe.
- **Trip state:** versioned transitions, idempotency keys on every client event, buffered events for offline drivers, forward-only.
- **Cross-service:** outbox to Kafka, then an idempotent payment capture keyed by trip ID; never a distributed transaction.
- **Trap:** a broadcast-and-Redis-lock design. Locks expire and holders pause; you still need a durable conditional write.
