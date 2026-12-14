---
title: Design Real-Time Driver Location Tracking
summary: Ingest a GPS update from every online driver every few seconds and push each driver's live position to the riders watching them within about a second.
level: Medium
topics: [Stream processing, Message queues, WebSockets, Fan-out, Time-series storage]
---

## Clarify requirements

**Interviewer:** Design real-time driver location tracking. Drivers send GPS every few seconds, and riders see the car move on the map.

**You:** Which riders see which drivers? I can think of two cases: a rider whose trip has a driver assigned watches that one car approach, and a rider on the home screen sees the cars around them before requesting.

**Interviewer:** Both. The assigned-driver case is the one that must feel live.

**You:** What latency is acceptable from the driver's phone getting a fix to the rider's map moving?

**Interviewer:** Under 2 seconds at p99 for an assigned driver. The home-screen cars can lag a bit more.

**You:** Scale? How many drivers online and how many riders watching at peak?

**Interviewer:** About 2 million drivers online at peak, sending every 4 seconds. Around 1 million trips in progress or awaiting pickup, and maybe 5 million riders with the app open.

**You:** Do we keep the history, and for what?

**Interviewer:** Yes. Trip routes are needed for fares and disputes. Other uses like analytics and ETA training also read it.

**You:** How much should I care about the driver's battery and data? Drivers run the app eight or ten hours a day.

**Interviewer:** A lot. Drivers complain about battery drain, and some are on limited data plans.

**You:** Then here's the agreed scope.

- **Functional:** ingest location updates from online drivers; keep the latest position per driver; push the assigned driver's position to their rider; show nearby cars on the home screen; persist trip routes; detect and remove drivers who've gone silent.
- **Non-functional:** about 500k updates/sec ingested; p99 under 2 s to the assigned rider; home-screen cars may be ~5 s stale; history durable for trips; the driver app is battery- and data-frugal.

**Interviewer:** That's it.

> **Coach:** Splitting "assigned driver" from "nearby cars" up front pays off later. They have very different fan-out shapes, one-to-one versus one-to-many by area, and you'll design a different push path for each.

## Estimate scale

**You:** Let me work through the volumes.

| Quantity | Working | Result |
|----------|---------|--------|
| Ingest | 2M drivers ÷ 4 s | ~500k updates / sec |
| Bytes in | 500k × ~60 bytes (protobuf) | ~30 MB / sec |
| Kafka with replication 3 | 30 MB/s × 3 | ~90 MB / sec of broker writes |
| Raw history | 30 MB/s × 86,400 | ~2.6 TB / day |
| Assigned-driver pushes | 1M watchers × 1 per 4 s | ~250k pushes / sec |
| Open connections | 5M riders + 2M drivers | ~7M long-lived connections |

**You:** A few things fall out. Half a million writes a second is fine for a partitioned log like Kafka, but it's far too much to route through a relational database. 2.6 TB a day of history means we should be selective about what goes into an online store. And 7 million persistent connections is the real operational challenge: at around 100k connections per well-tuned edge node, that's 70-plus nodes just to hold sockets.

## API design

**You:** Both apps hold one long-lived connection rather than making a request per update.

```text
Driver -> server  (gRPC bidirectional stream or WebSocket)
  LocationBatch { driverId, points: [ { lat, lng, heading, speed,
                  accuracyM, clientTs, seq } ], status }
  <- Ack { lastSeq }

Rider <- server   (WebSocket)
  subscribe   { topic: "driver:d_81", tripId }        (auth: rider owns trip)
  subscribe   { topic: "area", cells: [h3 ids] }      (home-screen map)
  <- DriverPos { driverId, lat, lng, heading, ts }
  <- DriverLost { driverId, lastSeenTs }

GET /v1/trips/{tripId}/route   -> recorded points for receipts, disputes
```

**You:** The `seq` lets the server drop duplicates and out-of-order points, and the ack lets the app delete points it has buffered. A rider can only subscribe to a specific driver if they own a trip with that driver, so the gateway checks that on subscribe.

## Data model

**You:** Three stores, each for a different read pattern.

```text
latest (in memory, Redis or custom, keyed by driverId, TTL 30 s)
  driverId -> { lat, lng, heading, status, cell, ts, seq }

trip_points (Cassandra)
  partition key: (trip_id)   clustering: ts
  lat, lng, speed, accuracy

raw stream archive (object storage, Parquet, hourly per region)
```

**You:** Latest position is a single key lookup that changes constantly, so it belongs in memory. Trip routes are append-heavy and always read as "all points for trip X in order", which is exactly a Cassandra partition with a time clustering column; a trip has a few hundred points, so partitions stay small. Points recorded while a driver is idle aren't needed online, so they go only to cheap object storage for analytics and ETA training.

## High-level design

**You:** Here's the overall shape.

```text
 driver app --stream--> +-------------+       +------------------------+
                        | Ingest edge |------>| Kafka "locations"      |
                        | (auth, seq, |       | key = driverId         |
                        |  validate)  |       +---+--------+--------+--+
                        +-------------+           |        |        |
                                                  v        v        v
                                          +--------+ +--------+ +---------+
                                          | Latest | | Route  | | Fan-out |
                                          | writer | | writer | | service |
                                          +---+----+ +---+----+ +----+----+
                                              v          v           |
                                          +-------+ +-----------+    |
                                          | Redis | | Cassandra |    |
                                          +-------+ | + S3 arch |    |
                                                    +-----------+    v
 rider app <--------WebSocket-------- +----------------------------------+
                                      | Push edge (holds rider sockets)  |
                                      +----------------------------------+
```

**You:** The **write path**: the driver app streams batches to an ingest edge node, which authenticates the stream once, drops duplicate or older `seq` values, rejects impossible jumps (say 300 km/h), and produces to Kafka keyed by `driverId`. Keying by driver keeps each driver's points in order within one partition. Three consumer groups read independently: one updates the latest-position store, one appends route points for drivers on a trip, and one handles fan-out to riders.

**You:** The **push path**: a rider opens a WebSocket to a push edge node and subscribes to `driver:d_81`. The edge node registers "node 17 wants driver d_81" in a subscription registry. When the fan-out service sees a point for d_81, it looks up which edge nodes want it and forwards the point to them, and each node writes it to its local sockets.

**Interviewer:** Why put Kafka in the middle? It's an extra hop on a latency-sensitive path.

**You:** It costs maybe 10–30 ms with small producer batching, `linger.ms` of around 5, and we have a 2-second budget. What it buys is decoupling: the history writers, fan-out, the spatial index for dispatch and analytics all read the same stream without the ingest edge knowing about them, and if Cassandra slows down, its consumer just lags while fan-out keeps going. If we pushed straight from the edge to riders, a slow storage write would block live updates.

> **Coach:** When you add a queue, say what it isolates. "Kafka for scale" is a weak answer; "a slow history writer can't delay live pushes" is a strong one.

## Deep dive: Ingestion pipeline and freshness

**Interviewer:** Let's go deeper on ingestion. How is Kafka laid out, and what happens when consumers fall behind?

**You:** I'd size the `locations` topic at about 512 partitions per region. At 500k messages a second that's roughly 1k a second per partition, comfortably within what one consumer thread handles, with headroom to add consumers. Retention is short, around 24 hours, because the archive copy lives in object storage. I'd use `acks=1` rather than `acks=all` for this topic. Losing a handful of points during a broker failover costs nothing, since the next update arrives 4 seconds later, and `acks=1` keeps produce latency low. Trip-critical events like "trip started" go on a separate topic with `acks=all`.

**You:** Each consumer group handles lag differently, which is the point of separating them:

| Consumer | If it lags | Policy |
|----------|------------|--------|
| Latest writer | Positions go stale | Skip ahead: only the newest point per driver matters, so it coalesces a batch to one write per driver |
| Route writer | Trip routes arrive late | Catch up fully; every point matters for fares |
| Fan-out | Riders see a frozen car | Drop anything older than 3 s and send only the newest |

**Interviewer:** How do you evict stale drivers? A phone dies, nothing tells you.

**You:** Two layers. In the latest store, every entry has a 30-second TTL that's refreshed on each write, and every reader also checks `ts` and treats anything older than about 10 seconds as stale. Correctness comes from the read-time check; the TTL is just memory cleanup. For riders watching a driver, the fan-out service keeps a timer per subscribed driver in a timing wheel. If no point arrives for 15 seconds, it pushes `DriverLost` so the app can show "connection lost" rather than a car frozen on a street corner. I wouldn't rely on Redis keyspace expiry notifications for this, because they're fire-and-forget and only fire when Redis actually evicts the key, which can be late.

**You:** For the time-series side, one decision cuts the storage cost a lot: only points from drivers who are on a trip, about half of them, go to Cassandra, at about 250k writes a second. With 3x replication that's a cluster of a few dozen nodes, which is reasonable. Everything goes to the hourly Parquet archive. I'd set a 2-year TTL on trip routes for disputes and receipts, and expire raw archive data according to privacy policy.

**Interviewer:** And the battery?

**You:** Most of the battery cost isn't GPS, it's waking the cellular radio. Each new HTTPS request means a radio wake-up, a TLS handshake, and a few seconds of the radio staying in a high-power state afterwards. So the app keeps one long-lived stream and batches. Concretely:

- Adapt the rate: every 4 s when available or on a trip, every 1–2 s in the last few hundred meters before pickup, every 15–30 s when the car is stationary, nothing when offline.
- Send only meaningful changes: skip a point if the car moved less than 10 m and the heading didn't change.
- Use the OS fused location provider at "balanced" accuracy when idle and high accuracy only on a trip.
- Use compact payloads: protobuf with delta-encoded coordinates, about 20 bytes per point after the first one.
- When offline, buffer points locally with `seq`, then flush them in one batch on reconnect.

> **Coach:** Naming the radio wake-up rather than GPS as the battery cost is the detail that shows you've thought about mobile clients, not just servers.

## Deep dive: Pushing positions to riders

**Interviewer:** Now the push side. You have 5 million riders connected. How do updates find the right socket?

**You:** The assigned-driver case is one driver to one or two watchers. The subscription registry is a map from `driverId` to the set of push edge nodes, stored in Redis and cached by the fan-out service. Fan-out consumers are partitioned the same way as Kafka, by driver, so each one only caches the subscriptions for its own drivers. A point goes from Kafka to the fan-out service, then to one edge node over a persistent gRPC connection, and then to one socket. That's two network hops after Kafka.

**You:** The options for the cross-node routing are:

| Option | Fit |
|--------|-----|
| Redis pub/sub, a channel per driver | Simple; but every edge node connects to every Redis shard, and messages are lost silently if a subscriber is slow |
| Each edge node consumes all of Kafka | Each node discards 99.99% of what it reads; doesn't scale past a few nodes |
| Registry plus directed forwarding | Each point goes only where it's needed; one extra lookup, which we cache |

**You:** I'd use directed forwarding. Drops are acceptable for location data, but I want explicit backpressure: each edge node keeps a one-slot buffer per socket, so if a rider's connection is slow, a newer position overwrites the unsent older one. A slow rider never builds a queue.

**Interviewer:** What about the home-screen map? Thousands of riders downtown all want the same cars.

**You:** That's area fan-out, and I'd do it differently. Riders subscribe to the few H3 cells covering their viewport instead of to individual drivers. A cell aggregator emits a snapshot per cell every 3–5 seconds, with car positions slightly jittered and IDs that change per session, because we shouldn't let someone track a specific driver from the home screen. Each edge node subscribes once per cell regardless of how many of its riders are watching it, so 10,000 riders downtown costs one snapshot per edge node per cell, not 10,000 per-driver streams.

**Interviewer:** An edge node dies. What happens to its 100,000 riders?

**You:** Their sockets drop. The apps reconnect with jittered exponential backoff, starting around 1 second, so they don't all hit the load balancer in the same instant, and land on other nodes. On reconnect the app resubscribes, and the new node immediately sends the latest position from the Redis store, so the map catches up without waiting for the next point. The dead node's registry entries expire through a heartbeat lease of about 10 seconds; until then, the fan-out service's forwards to it fail fast and are dropped. Meanwhile the rider app animates the car along the road between known points, so even a few seconds' gap looks smooth.

## Bottlenecks and trade-offs

**You:** Here's what strains first.

- **Connection count:** 7M sockets, so tune the edge for memory per connection, and drain nodes gracefully during deploys by asking clients to reconnect elsewhere in batches.
- **Hot partitions:** keying by driver spreads load evenly. The only hotspot is area snapshots for a stadium cell, and those are produced once per cell.
- **10x spike, like New Year's Eve:** Kafka absorbs ingest; the route writer can lag for minutes without harm; fan-out sheds load by dropping stale points. Home-screen snapshots slow to every 10 s before assigned-driver pushes degrade.
- **Region failure:** ingest and push are regional. Drivers reconnect to the nearest healthy region, and the latest store rebuilds within one update interval.
- **Monitoring:** end-to-end lag from `clientTs` to push (p50, p99), consumer lag per group, percentage of watchers in `DriverLost`, connection counts per node, and points per driver per minute as a battery-regression signal.

**You:** What I traded away: `acks=1` durability on raw points, for latency; exact delivery of every point to riders, in favor of always delivering the newest; and full online history, in favor of storing only trip routes online.

## Wrap-up

**Interviewer:** What would you add with more time?

**You:** To recap: drivers stream batched, adaptive-rate points over one long-lived connection to an ingest edge that writes to Kafka keyed by driver; independent consumers maintain the latest position, durable trip routes and live fan-out; and riders get directed pushes for their own driver and per-cell snapshots for the home map, with staleness handled at read time. With more time I'd add server-side map matching, snapping noisy GPS to the road so routes and fares are cleaner. I'd also add predictive positions that send the expected path so the rider's app can animate it, and QUIC for faster reconnects on flaky networks.

**Interviewer:** Good.

## Cheat sheet

- **Core idea:** one long-lived stream from the driver, Kafka keyed by driver, separate consumers for latest position, trip history and push.
- **Numbers:** 2M drivers ÷ 4 s ≈ 500k updates/sec, ~30 MB/s; ~7M persistent connections, so 70+ edge nodes at 100k each.
- **Freshness:** read-time age checks (> 10 s is stale); TTL is only cleanup; push `DriverLost` from a per-driver timer.
- **Push:** a registry from driver to edge node plus directed forwarding; a one-slot buffer per socket so slow clients get the newest point only.
- **Nearby cars:** subscribe by H3 cell and send snapshots every 3–5 s, not per-driver streams.
- **Battery:** the radio is the cost. Batch, adapt the rate to state and speed, skip unchanged points, use compact protobuf.
- **Trap:** writing every point synchronously to a database before pushing it. Storage latency then becomes map latency.
