---
title: Design Nearby Driver Search
summary: Return available drivers within a few kilometers of a rider in under 200 ms, while every driver's position changes every few seconds.
level: Medium
topics: [Geospatial indexing, In-memory stores, Sharding, Hot spots, Real-time updates]
---

## Clarify requirements

**Interviewer:** Let's design nearby driver search for a ride-hailing app. Given a rider's location, find available drivers close to them.

**You:** OK. First, who calls this? The rider app showing cars on the map, the dispatch service choosing which driver to offer the trip to, or both?

**Interviewer:** Both.

**You:** That matters, because they want different things. The map can tolerate a few seconds of staleness and approximate positions. Dispatch needs drivers who are actually available right now, or we'll offer trips to people who just went offline. Can I treat dispatch as the stricter consumer and design for that?

**Interviewer:** Yes.

**You:** How fresh does a location need to be? How often do driver apps send GPS updates?

**Interviewer:** Every 4 seconds while online. Anything older than about 10 seconds should be treated as stale.

**You:** What does a query look like: a fixed radius, or "the nearest N drivers"? And do we filter by vehicle type?

**Interviewer:** Nearest N, typically 10–20, within a maximum radius, say 5 km. Filter by vehicle type, like economy, XL or premium.

**You:** And scale? How many online drivers at peak, globally and in the busiest city?

**Interviewer:** About 1.5 million online drivers globally at peak. The biggest cities have up to 100k online at once.

**You:** Last one: latency target for a search?

**Interviewer:** p99 under 200 ms end to end.

**You:** So, to confirm:

- **Functional:** ingest a location update from every online driver every 4 s; answer "nearest N available drivers of type T within R km of point P"; drop drivers who go offline or stop updating.
- **Non-functional:** p99 under 200 ms for search; data no more than ~10 s stale; highly available, since if search is down nobody gets a ride; per-city consistency is enough, and global consistency isn't needed.

**Interviewer:** Correct.

> **Coach:** Separating the map use case from the dispatch use case is a strong opener. It tells the interviewer you know that "nearby" has two consumers with different tolerances, and it justifies the freshness rules you'll design later.

## Estimate scale

**You:** Writes first.

| Quantity | Working | Result |
|----------|---------|--------|
| Location writes | 1.5M drivers ÷ 4 s | ~375k / sec globally |
| Biggest city writes | 100k ÷ 4 s | ~25k / sec |
| Searches | assume ~20k / sec globally at peak, map refreshes included | ~20k / sec |
| Memory | 1.5M × ~200 bytes (id, lat, lng, type, status, ts) | ~300 MB |

**You:** Two conclusions. First, this is write-heavy: about 375k writes a second against 20k reads, so the index has to be cheap to update. Second, the whole live dataset is only around 300 MB. It fits in memory several times over, so we don't need a disk-based database on the hot path at all. The challenge is the update rate and hot cities, not data volume.

**Interviewer:** You're not persisting locations?

**You:** Not on the search path. Location history goes to Kafka for analytics, ETA training and trip records, but live search only needs the latest position, which we keep in memory.

## API design

**You:** Two calls, both internal behind the gateway.

```text
POST /v1/drivers/{driverId}/location        (driver app, every 4 s)
  { "lat": 37.7749, "lng": -122.4194, "heading": 90,
    "speedKmh": 32, "status": "available", "vehicleType": "economy",
    "clientTs": 1765612800123 }
  -> 204

GET /v1/drivers/nearby?lat=37.77&lng=-122.42&radiusKm=5&limit=20&type=economy
  -> 200 { "drivers": [ { "driverId": "d_81", "lat": ..., "lng": ...,
                          "distanceM": 340, "ageMs": 1800 } ] }
```

**You:** The update carries a client timestamp so the server can drop out-of-order packets: if an update is older than the one we already have, we ignore it. At these volumes I'd use gRPC or a long-lived connection from the driver app rather than a fresh HTTPS request each time, but the shape is the same.

## Data model

**You:** In memory, per city shard, there are two structures:

```text
drivers:   driverId -> { lat, lng, cellId, status, vehicleType, updatedAt }
cells:     cellId   -> set of driverIds          (one set per vehicle type)
```

**You:** The first is a plain hash map for "where is driver X". The second is the spatial index: each driver lives in exactly one cell. An update that stays in the same cell only touches the hash map. If the driver crossed into a new cell, it's a remove from the old set and an add to the new one. Both are O(1).

**You:** The shard key is the **city or region**. Searches almost never cross a city boundary, so a query goes to one shard. For riders near a border, we query the two neighboring shards and merge.

## High-level design

**You:** Here's the overall shape.

```text
 driver apps                                       rider app / dispatch
     |  location every 4 s                                  |  nearby?
     v                                                      v
 +-----------------+                              +-------------------+
 | Location        |                              | Search service    |
 | gateway         |                              | (stateless)       |
 +--------+--------+                              +---------+---------+
          | route by cityId                                 | route by cityId
          v                                                 v
 +--------------------------------------------------------------------+
 |  Geo index shards (in-memory, one or more per city, w/ replica)     |
 |  drivers map + cell -> driverIds                                    |
 +--------------------------------------------------------------------+
          |
          +--> Kafka (location stream) --> history store, ETA, analytics
```

**You:** **Write path:** the driver app sends its location to the gateway, which validates it, drops out-of-order updates, and looks up the city from the coordinates. It routes the update to that city's index shard, which updates the driver's entry and cell membership. The gateway also publishes the update to Kafka for everyone else who cares about it.

**You:** **Read path:** the search service maps the rider's point to a city shard and asks for the nearest N. The shard computes the covering cells, collects candidates, filters by type, status and freshness, sorts by distance, and returns the top N. Dispatch then calls the ETA service on those candidates, because straight-line distance isn't driving time.

**Interviewer:** Why is the index its own service rather than just Redis?

**You:** Redis `GEOADD` and `GEOSEARCH` would genuinely work for a first version, and I'd start there. They're backed by a sorted set on a 52-bit geohash. The reasons to move to a custom in-memory index later are filtering by status and type inside the index rather than after the fetch, controlling cell sizes per city, and handling 25k writes a second per city without one Redis key becoming a hotspot. I'd present Redis as v1 and a custom index as the scaling path.

> **Coach:** Offering a simple v1 and then naming exactly when you'd outgrow it is a senior signal. Jumping straight to a bespoke system without a reason reads as over-engineering.

## Deep dive: Spatial index

**Interviewer:** Let's go deeper on the spatial index. What are the options?

**You:** There are three main ones.

| Option | How it works | Fit here |
|--------|--------------|----------|
| Geohash | Interleave lat/lng bits into a string; shared prefix means nearby | Simple, Redis supports it; cells are rectangles that distort near the poles, and neighbors across a prefix boundary need special handling |
| Quadtree | Recursively split a region into 4 until each leaf holds ≤ K drivers | Adapts to density, but rebalancing under 25k moves/sec is costly and fiddly |
| Hierarchical cells: S2 (squares) or H3 (hexagons) | Fixed global grid at several resolutions; every point maps to one cell ID per level | Cheap O(1) updates, easy neighbor lookups; Uber published H3 for exactly this kind of problem |

**You:** I'd use fixed hierarchical cells, H3 or S2, at a resolution where a cell is about 0.5–1 km across. Updates are just "compute the cell ID, move between sets if it changed", with no tree to rebalance. That's what matters at our write rate.

**Interviewer:** Walk me through a query for the nearest 20 within 5 km.

**You:**

1. Compute the rider's cell.
2. Take that cell plus its first ring of neighbors. With hexagons that's 7 cells, and neighbors are all equidistant, which is one reason H3 uses hexagons.
3. Gather driver IDs from those cells' sets for the requested vehicle type.
4. Filter out anyone whose `updatedAt` is older than 10 s or whose status isn't available.
5. Compute exact distance with the haversine formula, sort, and take the top 20.
6. If we have fewer than 20, expand by another ring and repeat, stopping at the 5 km cap.

**You:** In a dense downtown the first ring already has hundreds of drivers, so we stop early. In the suburbs we expand a few rings. Either way we touch at most a few hundred entries, which takes well under a millisecond in memory.

**Interviewer:** What happens when a driver goes offline without telling you, like their phone dies?

**You:** Freshness is enforced in two places. At query time we skip anyone older than 10 s, so correctness never depends on cleanup. Separately, a sweeper on each shard runs every few seconds and evicts entries older than about 30 s, which keeps memory and candidate lists small. Explicit "go offline" events remove the driver immediately.

> **Coach:** Filtering stale entries at read time, and treating cleanup as an optimization rather than what correctness depends on, is the pattern to remember for any TTL-style data.

## Deep dive: Hot cities and shard failure

**Interviewer:** One shard per city: what about the biggest cities, and what if a shard dies?

**You:** A single in-memory process can handle 25k updates a second, but a city at New Year's Eve peak could be several times that. So big cities get split by cell prefix: we split a city into, say, 4–16 sub-shards by coarse parent cell, so a query near a sub-shard boundary fans out to at most 2–4 sub-shards and merges the results. Small cities share a shard. A shard map in a config service (ZooKeeper or etcd) records which cells live where, and the gateway and search service cache it.

**You:** For failure, each shard has a replica that receives the same update stream. If the primary dies, the replica is promoted, and because it was getting every update it's at most a few seconds behind. Even a cold replica rebuilds itself within 4 seconds, since every online driver re-sends their location that often. That's a nice property of this problem: **the state rebuilds itself from the update stream**, so we don't need durable storage or snapshots for the index.

**Interviewer:** Isn't that window still bad? Riders see no cars for a few seconds.

**You:** The search service can fall back to the replica during the switch, and the rider app keeps showing the last results it had for a few seconds, so riders shouldn't see a blank map. Dispatch retries after a short backoff. A few seconds of degraded matching in one city is acceptable. A design that needs cross-region synchronous replication for this would cost far more latency than it saves.

## Bottlenecks and trade-offs

**You:** Here's where it gets strained, and what I'd do about each.

- **Update firehose:** 375k writes/sec. The gateway is stateless and scales horizontally. We can drop updates for drivers whose position barely moved (under 10 m and same status), which cuts writes substantially at red lights and in traffic.
- **Hot cells:** an airport pickup zone can have hundreds of waiting drivers in one cell. The per-cell set is still small in absolute terms, and we can use a finer resolution in the densest cells.
- **Cross-border queries:** a rider near a city or shard edge triggers a fan-out to neighboring shards; it's rare and bounded.
- **Consistency:** a driver might be offered a trip a second after they went offline. Dispatch confirms with the driver anyway, and a decline is handled, so we accept eventual consistency in the index.
- **Monitoring:** watch per-shard update rate, query p99, candidate counts per query, the age distribution of returned drivers, and Kafka lag for downstream consumers.

**You:** The trade-offs I chose: in-memory only (fast, but rebuilt on failure); approximate freshness of up to 10 s; fixed cells rather than adaptive quadtrees, for cheap updates; city sharding, which means occasional cross-shard queries.

## Wrap-up

**Interviewer:** Where would you take it next?

**You:** To recap: drivers stream positions through a stateless gateway into in-memory, city-sharded indexes of hierarchical cells. Search looks at nearby rings of cells, filters by freshness and type, and returns the nearest N, with Kafka feeding everything downstream. Next, I'd rank by ETA rather than straight-line distance, using a cached road-graph estimate for the top candidates. I'd add supply forecasting per cell for surge pricing and driver repositioning. And for the map, I'd push updates to riders over WebSockets rather than having them poll.

**Interviewer:** Good, let's stop there.

> **Coach:** The ETA point is the best extension here, because "nearest by distance" being wrong across a river or a highway is the first thing a ride-hailing interviewer will poke at.

## Cheat sheet

- **Core idea:** an in-memory spatial index of cell ID → driver set, sharded by city, updated every 4 s per driver.
- **Numbers:** 1.5M drivers ÷ 4 s ≈ 375k writes/sec; live state about 300 MB, so it's memory-bound, not disk-bound.
- **Index choice:** fixed hierarchical cells (H3/S2) beat quadtrees when moves are constant, because updates are O(1) set moves.
- **Query:** rider cell plus ring(s) of neighbors, filter stale or busy, haversine sort, expand rings until N found.
- **Freshness:** filter at read time (> 10 s means skip), with sweeping as cleanup only.
- **Failure:** the state rebuilds itself from the update stream within seconds, so a replica plus promotion is enough and no disk persistence is needed.
- **Trap:** using a SQL/PostGIS database on the hot path. 375k writes/sec of throwaway data doesn't belong on disk.
