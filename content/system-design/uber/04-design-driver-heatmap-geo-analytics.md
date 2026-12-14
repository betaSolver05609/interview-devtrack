---
title: Design Driver Heatmap / Geo Analytics
summary: Show how many drivers were in each map cell over a sliding 20-minute window with 1-minute buckets, updated live, across hundreds of thousands of active cells.
level: Medium
topics: [Stream processing, Geospatial indexing, Sliding windows, Time-series storage, Sharding]
---

## Clarify requirements

**Interviewer:** We want a heatmap of driver density. For each region on the map, show drivers over a sliding 20-minute window, in 1-minute buckets, updated in near real time.

**You:** First, what exactly are we counting? "Drivers in a cell over 20 minutes" could mean distinct drivers who were there at any point, or the average number present at a time. Those give very different numbers for a busy road where cars pass through.

**Interviewer:** Good point. What's the difference for the design?

**You:** The average is additive: each minute stores driver-seconds in the cell, and the window is just a sum of 20 numbers. Distinct drivers is not additive: if the same driver is there in minute 3 and minute 4, summing per-minute distinct counts counts them twice. So distinct needs deduplication across the whole window.

**Interviewer:** Ops wants distinct drivers seen in the last 20 minutes per cell, plus the per-minute distinct counts as a sparkline. Filterable by driver status: available or on trip.

**You:** Who uses it, and how fresh does it need to be?

**Interviewer:** Internal ops dashboards and marketplace teams, a few hundred concurrent users. Also, pricing and driver-positioning services read it. Fresh within a minute is fine.

**You:** What's the input? Can I consume the existing driver location stream, and at what rate?

**Interviewer:** Yes. 1.5 million drivers online at peak, each sending a point every 4 seconds, already in Kafka.

**You:** What resolution, and do we need zoom levels?

**Interviewer:** Neighborhood level, a few hundred meters, and users zoom out to city level.

**You:** And history beyond the 20 minutes?

**Interviewer:** Nice to have for comparing to last week. Not the core.

**You:** Here's the agreed scope.

- **Functional:** per H3 cell, per status, distinct drivers in the trailing 20 minutes plus 20 per-minute distinct counts; three zoom levels; a viewport query API; live dashboard updates; historical per-minute data retained for comparisons.
- **Non-functional:** results under 60 s old; exact counts preferred, approximate acceptable if stated; 375k input points/sec; tolerate late and out-of-order points; dashboard queries under 300 ms.

**Interviewer:** Agreed.

> **Coach:** Asking "distinct or average?" is the question that separates candidates here. The common mistake is to keep 20 per-minute counts and add them up, which double-counts every driver who stays in a cell for more than a minute.

## Estimate scale

**You:** Let me size the input, the state and the output.

| Quantity | Working | Result |
|----------|---------|--------|
| Raw input | 1.5M ÷ 4 s | ~375k points / sec |
| After downsampling | 1 point per driver per 15 s, or on cell change | ~100k / sec |
| Active cells (res 8, ~0.7 km²) | dense cities, ~5k cells each | ~500k globally |
| Window state | 1.5M drivers × ~8 cells visited in 20 min | ~12M (cell, driver) pairs |
| State memory | 12M × ~40 bytes × 3 zoom levels | ~1.5 GB |
| Output | 500k cells × 2 statuses, once a minute | ~1M cell rows / min |

**You:** Two things matter here. First, we don't need every point. To know whether a driver was in a cell during a minute, one point every 15 seconds, plus one whenever they cross a cell boundary, is enough, which cuts input by about 4x. Second, exact distinct counting is affordable: the state is roughly the number of distinct cell-driver pairs in the window, about 12 million, which is well under 2 GB across all zoom levels. So I'd do exact counts and keep approximate sketches as a fallback.

## API design

**You:** One query endpoint, one live stream, one history endpoint.

```text
GET /v1/heatmap?bbox=..&res=8&status=available
  -> { asOfMinute: "2026-12-13T18:42Z",
       cells: [ { h3: "882a1072b5fffff", window: 37,
                  perMinute: [3,4,2, ... 20 values] } ] }

WS  /v1/heatmap/stream?bbox=..&res=7&status=all
  <- the same payload, only for changed cells, once per minute

GET /v1/heatmap/history?h3=..&from=..&to=..   (per-minute counts)
```

**You:** The response is keyed by H3 cell ID so the client can draw hexagons without the server doing any geometry. The bbox query caps the number of cells returned, and if a user zooms too far out at a fine resolution, the server steps up to a coarser resolution.

## Data model

**You:** The serving data is a snapshot per city, resolution, status and minute.

```text
Serving store (Redis), written once a minute by the stream job:
  key   heat:{cityId}:{res}:{status}:{minute}
  value hash  h3 -> packed { window: u16, perMinute: 20 x u16 }
  TTL   30 min

History (OLAP, e.g. Pinot or Druid):
  cell_minute(h3, res, status, minute, distinct_drivers)
  partitioned by city and day
```

**You:** The dashboard query is always "all cells in a viewport for one city at the latest minute", so storing a hash per city-minute means one read gets everything, and the API filters by bbox. Partitioning by city keeps any one key to a few thousand cells, about 250 KB. History goes to a columnar OLAP store because queries there are aggregations over time ranges; Uber has written publicly about using Apache Pinot for this kind of real-time analytics.

## High-level design

**You:** Here's the overall shape.

```text
 Kafka "locations" (existing, 375k/s)
        |
        v
 +-------------+  ~100k/s   +--------------------------------------+
 | Downsampler |----------->| Stream job (Flink)                    |
 | (per driver)|  key=cell  | keyBy(res, cellId): window state      |
 +-------------+            | emits per-cell results every minute   |
                            +-----------+----------------+----------+
                                        |                |
                                        v                v
                              +----------------+   +-------------+
                              | Redis snapshot |   | OLAP store  |
                              | per city-minute|   | (history)   |
                              +-------+--------+   +-------------+
                                      |
                              +-------v--------+   WebSocket
                              | Heatmap API    |-------------> dashboards,
                              +----------------+               pricing
```

**You:** The **write path**: a downsampler consumes the location stream keyed by driver. For each driver it remembers the last cell and last emit time, and forwards a point only if the driver changed cell or 15 seconds have passed. It computes the H3 cell at each of the three resolutions (8, 7 and 6) and emits one record per resolution, keyed by cell. The stream job holds window state per cell, and at each minute boundary emits that cell's 20-bucket result. A sink writes those into the per-city Redis snapshot and appends the per-minute counts to the OLAP store.

**You:** The **read path**: the API reads the latest complete minute's hash for the cities overlapping the viewport, filters to the bbox, and returns it. For live dashboards, the API subscribes to a "minute complete" notification and pushes only the changed cells to connected clients.

**Interviewer:** Why compute three resolutions separately instead of summing child cells into parents?

**You:** Because distinct counts don't roll up. A driver who drove through four child cells of one parent would be counted four times if I summed them. So each resolution has its own window state. It triples the state, which is the 1.5 GB in my estimate, but it's the only way to stay exact.

> **Coach:** "Distinct counts don't roll up" shows up twice in this design, across time and across space. Saying it once, and then applying it in both places, is what a strong answer looks like.

## Deep dive: Sliding window distinct counts

**Interviewer:** Let's go deeper on the window. How do you maintain distinct drivers over 20 minutes efficiently?

**You:** There are three options.

| Option | Per-update cost | Window query | Memory |
|--------|-----------------|--------------|--------|
| A set of driver IDs per (cell, minute), union 20 sets | O(1) | O(drivers in window), union every minute | ~20 copies of busy drivers |
| A HyperLogLog per (cell, minute), merge 20 | O(1) | 20 merges, ~2% error | small, fixed |
| One map per cell: driver -> last minute seen | O(1) | map size, no union | one entry per distinct driver |

**You:** I'd use the third. Each cell keeps `lastSeen: driverId -> minute` and an array of 20 per-minute counters. When a point arrives for driver D in cell C at minute m:

1. If `lastSeen[D]` isn't m, increment `perMinute[m]`. This gives distinct drivers per minute, because a driver is counted only the first time they appear in that minute.
2. Set `lastSeen[D] = m`.
3. Also keep an index from minute to the drivers whose last-seen minute is that minute, so each driver is listed in exactly one bucket.

**You:** At each minute boundary, the cell drops the oldest minute: every driver still indexed under minute m-20 hasn't been seen for 20 minutes, so we delete them from `lastSeen`. Then the window count is just `lastSeen.size()`. Every operation is O(1) amortized, nothing is unioned, and the counts are exact. Cells with no drivers in the window are deleted entirely, so state only exists for the roughly 500k cells that are active.

**Interviewer:** What about late points? A driver's phone was offline and flushes 3 minutes of buffered points.

**You:** I'd use event time, meaning the point's GPS timestamp, with a watermark that trails real time by about 30 seconds. The job emits minute m once the watermark passes the end of m, so the published numbers are 30 to 90 seconds behind real time, which fits the one-minute freshness requirement. Points later than the watermark but still inside the 20-minute window are still applied to `lastSeen`, so the window total corrects itself, but the minute they belong to has already been published, so I'd count them in a separate "late" metric rather than rewriting the history. Points older than 20 minutes are dropped. In practice buffered flushes are a small fraction, so this rarely changes a number.

**Interviewer:** What if a stream worker dies?

**You:** Flink checkpoints keyed state to durable storage every 30 seconds or so, along with Kafka offsets. A replacement restores the last checkpoint and replays from those offsets, so the counts come back exactly, with no double counting, because the replay updates the same `lastSeen` entries. The heatmap freezes for maybe a minute during recovery, which is acceptable for a dashboard.

> **Coach:** The "last seen per driver" trick turns a union problem into an eviction problem. That's the reusable idea: when you need distinct counts over a sliding window, store the latest timestamp per member rather than a set per bucket.

## Deep dive: High cardinality and hot cells

**Interviewer:** Where does cardinality actually hurt, and what if a city is much denser than you assumed?

**You:** Cardinality multiplies in three directions: cells, times resolutions, times filter dimensions. Two statuses and three resolutions is 6 times the base. If product asks for vehicle type too, at five types, that's 30 times, and the state approaches 8 GB. I'd push back on adding arbitrary dimensions to the live window, and offer them in the OLAP history instead, where they're cheap to slice.

**You:** If memory does become a problem, the fallback is per-cell HyperLogLog sketches for the coarse resolutions only. Res-6 cells hold thousands of drivers, so exact maps are big, while a 2% error on a city-level view is invisible. Fine cells stay exact, since a dispatcher looking at a pickup zone cares about the difference between 3 and 5 drivers.

**Interviewer:** And a hot cell, say an airport lot with 800 waiting drivers?

**You:** One cell with 800 drivers is 800 map entries, which is nothing. The real hotspot risk is a whole city mapping to a few workers. Keying by cell rather than by city spreads a city's 5,000 cells across all workers, so even New York is spread evenly. The downsampler is keyed by driver, so it's evenly spread too.

**Interviewer:** Pricing reads this too. Can it depend on a dashboard pipeline?

**You:** It can read the same snapshots, but I'd give it its own consumer of the stream job's output topic rather than having it call the dashboard API, so a burst of dashboard queries can't slow pricing down. And it must handle a missing minute by using the previous one, because the job can pause during recovery.

## Bottlenecks and trade-offs

**You:** Here's what I'd watch.

- **Input surge:** a 10x surge in drivers mostly increases downsampled input proportionally. Kafka buffers it, and the job scales by adding parallelism, since state is keyed by cell.
- **Redis snapshot writes:** about 1M cell rows a minute in a few thousand hashes is light. The snapshot store is rebuildable from the job, so a single replicated Redis cluster is enough.
- **Dashboard fan-out:** a few hundred users is trivial. Pushing only changed cells keeps the WebSocket traffic small.
- **Correctness drift:** I'd run a nightly batch job over the raw archive that recomputes distinct counts for a sample of cells and compares them, and alert if the error exceeds 1%.
- **Monitoring:** watermark lag, late-event rate, checkpoint duration, state size per worker, and minutes published per city per hour, to catch silent gaps.

**You:** The trade-offs I chose: up to 90 seconds of delay, in exchange for event-time correctness; triple the state, for exact counts at every zoom level; and limited live dimensions, with richer slicing pushed to history.

## Wrap-up

**Interviewer:** What would you add with more time?

**You:** To recap: a downsampler cuts the location stream to about 100k points a second, a Flink job keyed by H3 cell keeps a last-seen map per cell for exact distinct counts over 20 minutes plus per-minute counts, and it publishes a per-city snapshot every minute to Redis for the API and to an OLAP store for history. With more time I'd add the demand side, open app sessions per cell, so the map shows supply minus demand, which is what ops really acts on. I'd also add short-term forecasts per cell for driver positioning, and anomaly alerts when a cell's supply collapses compared to the same time last week.

**Interviewer:** Good, let's stop.

## Cheat sheet

- **Core idea:** a stream job keyed by H3 cell, with a `driver -> lastSeenMinute` map per cell, publishing a snapshot every minute.
- **Trap:** summing 20 per-minute distinct counts double-counts drivers; distinct counts don't add across time or across child cells.
- **Numbers:** 375k points/sec, downsampled to ~100k; ~500k active cells; ~12M (cell, driver) pairs, ~1.5 GB across 3 resolutions.
- **Window mechanics:** count a driver per minute on first sighting; evict drivers whose last sighting is older than 20 minutes; window count = map size.
- **Time:** event time with a ~30 s watermark; late points fix the window total but not published minutes.
- **Cardinality:** cells × resolutions × filters; keep live dimensions few, use HLL at coarse resolutions if memory bites.
- **Serving:** a hash per city per minute in Redis, viewport filtered by the API, changed cells pushed over WebSocket.
