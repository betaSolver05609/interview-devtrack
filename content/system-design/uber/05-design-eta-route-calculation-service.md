---
title: Design ETA / Route Calculation Service
summary: Answer hundreds of thousands of route and ETA queries a second in milliseconds, using live traffic and an ML correction, and degrade gracefully when map data fails.
level: Hard
topics: [Graph algorithms, Stream processing, ML serving, Caching, Graceful degradation]
---

## Clarify requirements

**Interviewer:** Design the service that estimates pickup times and trip durations for a ride-hailing app.

**You:** Who calls it, and for what? I'd guess dispatch asks "how long for each of these 20 drivers to reach this rider", pricing asks "how long is this trip", and the apps show an ETA that updates during the ride.

**Interviewer:** All three. Dispatch is the biggest caller by far.

**You:** That shapes a lot. Dispatch needs many-to-one queries, fast, and it can tolerate a slightly rough number. The rider-facing trip ETA needs to be accurate and needs a route to draw. Do all callers need the route geometry, or just the duration?

**Interviewer:** Dispatch only needs durations. Riders and drivers need the route.

**You:** What's the volume and latency budget?

**Interviewer:** Plan for about 500k ETA computations a second at peak. Dispatch wants p99 under 50 ms for a batch of 20; a full route under 200 ms.

**You:** Where does map and traffic data come from? Do we own the road graph, or call a third-party maps API?

**Interviewer:** Assume we build our own routing on map data we license, and we also have a third-party traffic feed in some markets. Either can fail or go stale.

**You:** How do we measure accuracy?

**Interviewer:** Error between predicted and actual duration. Today it's too optimistic in heavy traffic.

**You:** So, to summarize:

- **Functional:** duration (and optionally route) from A to B at a departure time; batched many-to-one for dispatch; live re-estimation during trips; incorporate live and historical traffic; ML correction on top.
- **Non-functional:** ~500k ETAs/sec; p99 under 50 ms per dispatch batch and under 200 ms for routes; accuracy measured as mean absolute error against actual durations; always return something, flagging lower confidence when degraded.

**Interviewer:** Yes.

> **Coach:** Noticing that dispatch wants many-to-one durations while riders want one route is worth saying out loud. It justifies two query modes, and it's why the volume number is less scary than it looks.

## Estimate scale

**You:** Let me size the graph and the compute.

| Quantity | Working | Result |
|----------|---------|--------|
| Road graph, one large region | ~25M nodes, ~60M directed edges | ~3 GB in memory with overlay |
| Plain Dijkstra, metro scale | explores millions of nodes | 100 ms–1 s per query |
| Hierarchical query (CH / CRP) | explores ~1k nodes | ~1 ms per query |
| Queries | 500k/s; dispatch is ~25k batches of 20 | ~500k point-to-point equivalents |
| Cores at 1 ms each | 500k × 1 ms | ~500 cores, plus headroom |
| Traffic input | GPS from ~1.5M drivers every 4 s | ~375k points / sec to map-match |

**You:** The conclusion is that plain Dijkstra or A* is ruled out: at hundreds of milliseconds per query we'd need tens of thousands of cores. We need a preprocessed hierarchical graph that answers in about a millisecond, and the tricky part is keeping that fast while traffic changes edge weights every minute. Memory is fine, since one region's graph fits comfortably on a single server, so we can replicate it.

## API design

**You:** Two internal RPCs.

```text
EtaMatrix(origins: [LatLng], destinations: [LatLng],
          departAt, vehicleProfile)
  -> { seconds[i][j], distanceM[i][j], source: LIVE|HISTORIC|FALLBACK }

Route(origin, destination, departAt, vehicleProfile, wantPolyline)
  -> { durationS, distanceM, polyline, segmentIds[],
       confidence, source }
```

**You:** `EtaMatrix` covers dispatch: 20 drivers to 1 rider is a 20x1 matrix, computed as one search rather than 20. `source` tells callers when we're degraded, so pricing can be more conservative. `segmentIds` lets the trip ETA be re-estimated cheaply as the car moves along the route.

## Data model

**You:** Four datasets, with very different update rates.

```text
Road graph (per region, immutable build, refreshed weekly)
  nodes: id, lat, lng      edges: id, from, to, lengthM, roadClass, turnCosts
  + hierarchy overlay (metric-independent part)

Historical speed profiles   segmentId x 15-min slot of week -> speed (p50)
Live speeds (in memory)     segmentId -> { speed, samples, updatedAt }
Trip outcomes (warehouse)   tripId, predictedS, actualS, features...
```

**You:** The graph is read-only and memory-mapped by every routing server, so a new version is shipped as a file and swapped atomically. Historical profiles are 672 slots per segment (15-minute slots across a week), built nightly. Live speeds are a small, hot in-memory table published every minute. Trip outcomes feed model training. The routing tier is sharded by region, with overlapping borders so a trip near a boundary stays on one shard.

## High-level design

**You:** Here's the overall shape.

```text
 dispatch / pricing / apps
          |
          v
 +-----------------+  hit  +--------------+
 | ETA API         |<----->| ETA cache    |
 | (region router) |       | (cell pairs) |
 +--------+--------+       +--------------+
          | miss
          v
 +-----------------+       +-----------------+
 | Routing engine  |------>| ML correction   |
 | (per region,    |  raw  | (residual model)|
 |  CRP graph)     |  ETA  +-----------------+
 +--------^--------+
          | weights every minute
 +--------+--------+       +-----------------+
 | Traffic builder |<------| Map matcher     |<-- driver GPS (Kafka)
 | live + historic |       +-----------------+<-- 3rd-party feed
 +-----------------+
```

**You:** The **query path**: the API picks the region shard from the origin. For a route request, the routing engine runs a hierarchical shortest-path search using current edge weights and returns a raw duration plus the segments. Then the ML service adjusts the raw duration, using features like time of day, weather, route composition and the request type, and the API returns the corrected ETA. Dispatch matrix requests skip the polyline and run a one-to-many search from the pickup on the reversed graph.

**You:** The **traffic path**: GPS points from drivers on the road are map-matched to road segments with a hidden Markov model, which handles noisy points near parallel roads. A stream job computes per-segment speeds over 2-minute windows. Then the traffic builder blends live and historical speeds and publishes a new weight table to the routing engines every minute.

**Interviewer:** Why have an ML model at all, if you have live traffic in the graph?

**You:** Because the graph systematically misses things: time spent at turns and traffic lights, pickup friction like finding the rider, airport loops, and the fact that live speeds lag reality by a couple of minutes. A model trained on actual trip durations learns those biases. Uber has written publicly about this approach, called DeepETA: the routing engine produces an ETA, and a deep model predicts the residual on top of it. That's also why I wouldn't replace routing with ML. The graph gives a physically grounded base, and the model only needs to learn the correction.

> **Coach:** Framing ML as a residual on top of a routing engine, rather than a replacement, is the right answer at most companies. It keeps the model small and fast, and gives you a sensible fallback when the model is unavailable.

## Deep dive: Fast routing with live traffic

**Interviewer:** Let's go deeper on the routing engine. How do you get to 1 ms with weights changing every minute?

**You:** Here are the options.

| Algorithm | Query time | Weight update | Fit |
|-----------|------------|---------------|-----|
| Dijkstra / A* | 100 ms–1 s at metro scale | free | too slow at our volume |
| Contraction Hierarchies (CH) | ~0.1–1 ms | full re-contraction, minutes per region | fast, but stale under traffic |
| Customizable Route Planning / Customizable CH | ~1–2 ms | "customization" in seconds | fast and traffic-aware |

**You:** I'd use Customizable Route Planning, the multi-level partition approach. Preprocessing splits into two phases. The expensive, metric-independent phase partitions the graph into nested cells and builds the overlay structure. It depends only on topology, so it runs once per map release. The cheap customization phase recomputes the shortcut costs between cell boundary nodes for the current weights, and it parallelizes across cells, taking seconds for a region. So every minute: the traffic builder publishes weights, each routing server customizes into a fresh copy of the overlay, and atomically swaps a pointer. Queries in flight finish on the old overlay.

**You:** A* is still useful as a fallback inside a small area, like the last few hundred meters near a pickup, where hierarchy doesn't help much.

**Interviewer:** How do you handle a departure time 30 minutes from now? Live traffic will be different by then.

**You:** For short trips, using current speeds is fine. For longer ones, or future departures, the edge weight should depend on when you reach the edge, not when you leave. The cheap approximation is to blend: for edges reached within about 10 minutes use live speed, and beyond that move gradually toward the historical profile for the slot when you'll arrive. Fully time-dependent routing is more accurate but several times slower, so I'd reserve it for scheduled rides.

**Interviewer:** How do live and historical speeds get blended for a segment?

**You:** By confidence. Live speed for a segment comes with a sample count. A highway segment in rush hour might have 50 matched points in 2 minutes, so we trust live speed almost fully. A side street with 1 point gets weighted toward history. Something like `w = n / (n + k)` with k around 5, then `speed = w * live + (1 - w) * historic`. A third-party traffic feed, where we have one, is just another source with its own weight. I'd also clamp outliers: one driver stopped in a parking lane shouldn't make a road look jammed.

## Deep dive: Caching and fallback

**Interviewer:** Can you cache any of this? And what happens when a data source fails?

**You:** Exact origin-destination pairs almost never repeat, so caching raw coordinates gets a near-zero hit rate. What works is snapping to cells: key the cache on (origin H3 res-9 cell, destination res-9 cell, 2-minute time bucket, vehicle profile). Res-9 cells are about 170 meters across, so the error is small for anything but very short trips. Dispatch is where this pays off: many drivers are near each other and many requests come from the same few cells, like stations and venues. I'd expect a 30–50% hit rate on dispatch traffic, with a TTL of 2 minutes so it never outlives a weight update by much. Route polylines aren't cached; instead, during a trip we re-estimate by summing current segment times along the remaining `segmentIds`, which costs microseconds.

**You:** For fallback, I'd design a ladder, and every response reports which rung it came from:

1. **Normal:** live weights, CRP, ML correction.
2. **Traffic feed stale or third-party down:** a circuit breaker trips when the feed is older than 5 minutes; that source's weight drops to zero and we rely on our own GPS-derived speeds plus history.
3. **Live pipeline down:** keep the last customized overlay for up to 10 minutes, then switch to a pre-customized overlay built from historical speeds for the current hour of the week. We keep 168 of them per region on local SSD, only the overlay costs, not the whole graph, so switching is just loading a file.
4. **ML service down or slow:** a 10 ms timeout, then return the raw routing ETA with a static per-city bias correction.
5. **Routing shard down:** estimate from straight-line distance multiplied by a detour factor, around 1.3–1.4 depending on the city, divided by the historical average speed for that cell pair. It's rough, but dispatch can still rank drivers.

**Interviewer:** The fallback ETAs are worse. Won't riders notice?

**You:** Somewhat, which is why we flag it. When `source` is `FALLBACK`, pricing can widen its quote buffer and the app can show a range instead of a single number. The important thing is never returning an error to dispatch, because no ETA means no match, which is far worse than an ETA that's off by 20%.

> **Coach:** A fallback ladder with explicit flags is what interviewers want to hear for "the third party fails". A single "use a default" answer misses that each degradation level has a different cost and a different signal for callers.

## Bottlenecks and trade-offs

**You:** Here's what I'd watch.

- **Compute:** about 500 cores of routing at peak, plus headroom. Routing servers are stateless apart from the memory-mapped graph, so they scale horizontally per region and the region router balances across replicas.
- **Hot regions:** a metro at rush hour gets more replicas. Graph memory is per region, so adding replicas only costs RAM.
- **Customization spikes:** if customization takes longer than the 1-minute cycle, we skip a cycle rather than queue them up. Weights then age by one extra minute, which is harmless.
- **Model drift:** monitor mean absolute error and bias by city and hour against actual trip outcomes; a bias over about 10% triggers an alert and a retrain. Roll out new models in shadow mode, then canary them by city.
- **Monitoring:** p99 by query type, cache hit rate, weight table age, share of responses per fallback rung, and the error distribution of ETA versus actual duration.

**You:** The trade-offs I chose: about 1 minute of traffic staleness, to keep millisecond queries; cell-snapped caching that trades a little precision for hit rate; and a model that corrects the router instead of replacing it, which keeps things explainable and gives a natural fallback.

## Wrap-up

**Interviewer:** What would you add with more time?

**You:** To recap: an in-memory road graph per region with Customizable Route Planning, re-weighted every minute from map-matched driver GPS blended with historical profiles; a residual ML model that corrects the routing ETA; a cell-pair cache for dispatch traffic; and a fallback ladder that always answers and says how degraded it is. With more time I'd add uncertainty estimates, predicting a distribution rather than a point so dispatch can avoid risky matches. I'd also add incident detection from sudden speed drops in the GPS stream, and time-dependent routing for scheduled rides.

**Interviewer:** Good, that's time.

## Cheat sheet

- **Core idea:** a hierarchical road graph for fast shortest paths, plus live traffic weights, plus an ML residual correction.
- **Why not Dijkstra:** 100 ms–1 s per metro query × 500k/s is impossible; CH/CRP answers in ~1 ms.
- **Traffic-aware:** CRP separates metric-independent preprocessing (per map release) from customization (seconds), so weights refresh every minute.
- **Weights:** map-matched GPS speeds blended with 15-minute historical profiles by sample count.
- **ML:** predict the residual on top of the routing ETA (Uber's published DeepETA approach); timeout to the raw ETA.
- **Cache:** key on (H3 res-9 cell pair, 2-minute bucket); raw coordinates never repeat.
- **Fallback:** live, then historic overlay, then raw ETA, then distance × detour factor; always answer and flag the source.
- **Trap:** proposing A* on the full graph at this volume, or ML that replaces routing outright.
