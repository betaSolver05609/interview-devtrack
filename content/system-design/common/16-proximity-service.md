---
title: Design a Proximity Service (Yelp / Nearby)
summary: Find and rank businesses near a user in under 200 ms across 200 million places, handling both dense downtowns and empty countryside.
level: Medium
topics: [Geospatial indexing, Caching, Replication, Ranking, Search indexing]
---

## Clarify requirements

**Interviewer:** Let's design a proximity service like Yelp's "near me" search. Given a location, return nearby businesses.

**You:** OK. Is the input always "near this point within a radius", or can it also be "near me" plus a text query, like "ramen", or a map viewport?

**Interviewer:** A point and a radius, with an optional category or keyword filter. Map viewports would be nice but are secondary.

**You:** How many businesses, and how often do they change? This matters a lot: a business that moves once a decade is a very different problem from a moving car.

**Interviewer:** About 200 million businesses worldwide. Owners edit details occasionally; new businesses are added daily. Location changes are rare.

**You:** How quickly must an edit show up? If an owner updates their hours, is next-minute fine?

**Interviewer:** Within a few minutes is fine. Same day for new businesses.

**You:** What drives the ordering? Pure distance, or a mix of distance, rating and relevance?

**Interviewer:** A mix. Users mostly care about rating and relevance; distance breaks ties and caps the radius.

**You:** Scale and latency?

**Interviewer:** 100 million daily actives, around 5 searches each. p99 under 200 ms.

**You:** Here's what I've got.

- **Functional:** search businesses within a radius (up to ~20 km) of a point, filtered by category, keyword, open-now, price; ranked by a mix of relevance, rating and distance; paginated; view business details; owners add and edit businesses.
- **Non-functional:** p99 under 200 ms; read-heavy, with writes rare; edits visible within minutes; highly available; eventual consistency is fine.

**Interviewer:** Yes.

> **Coach:** Asking how often locations change is the question that sets this problem apart from ride-hailing. Static places let you precompute and replicate the index freely; moving drivers don't.

## Estimate scale

**You:** Reads first.

| Quantity | Working | Result |
|----------|---------|--------|
| Searches | 100M × 5 / 86,400 s | ~6k / sec avg, ~20k / sec peak |
| Business edits | assume 1% of businesses edited per day | ~2M / day, ~25 / sec |
| Business records | 200M × ~1 KB | ~200 GB |
| Geo index | 200M × ~40 bytes (id, lat, lng, cell, category bits) | ~8 GB |

**You:** Two observations. Writes are basically nothing, 25 a second, so this is a read-serving problem. And the geo index is only about 8 GB, so every search node can hold the **whole** index in memory. I'd replicate it rather than shard it. That avoids scatter-gather on every query, and we scale reads by adding replicas.

## API design

**You:** Two read calls and one write call.

```text
GET /v1/search?lat=37.77&lng=-122.42&radiusM=2000&q=ramen
              &category=restaurant&openNow=true&limit=20&cursor=...
  200 -> { "results": [ { "id": "b_81", "name": "...", "lat": ..., "lng": ...,
                          "distanceM": 340, "rating": 4.6, "reviewCount": 812,
                          "openNow": true } ], "nextCursor": "..." }

GET /v1/businesses/{id}            -> full details, photos, hours

PUT /v1/businesses/{id}            (owner, auth required)
  { "name": ..., "hours": ..., "lat": ..., "lng": ... }   -> 200
```

**You:** The cursor encodes the query plus the offset into a ranked result set we cache briefly, so page 2 is consistent with page 1.

## Data model

**You:** The source of truth and the search index are separate.

```text
businesses  (id PK, name, lat, lng, category_ids[], hours_json, tz,
             price, rating_avg, review_count, updated_at)
             -> Postgres primary + read replicas (~200 GB)

geo_index   cell_id -> [ (business_id, lat, lng, category_bits, score) ]
             -> in-memory on every search node, built from businesses

reviews     (business_id, review_id, user_id, stars, text, created_at)
             -> Cassandra, partitioned by business_id
```

**You:** Businesses fit comfortably in one Postgres primary with replicas; at 25 writes a second there's no reason to shard. Reviews are higher volume and only ever read per business, so a wide-column store partitioned by `business_id` fits. The rating average is denormalized into `businesses` by an async job. The geo index is a derived artifact, built from a snapshot and kept current by a change stream.

## High-level design

**You:** Here's the overall shape.

```text
 client --> API gateway --> +-----------------+     +-----------------+
                            | Search service  |---->| Business cache  |
                            | (stateless)     |     | (Redis, details)|
                            +--------+--------+     +--------+--------+
                                     |                       | miss
                       query geo     v                       v
                            +-----------------+     +-----------------+
                            | Geo index nodes |     | Postgres        |
                            | full index in   |     | (businesses)    |
                            | RAM, replicated |     +--------+--------+
                            +--------^--------+              |
                                     |  apply changes        | CDC
                                     +---- Kafka <-----------+
 owner edits --> Business service --> Postgres
```

**You:** **Read path:** the search service sends the point, radius and filters to any geo index replica. The replica computes which cells cover the circle, collects the businesses in those cells, filters by exact distance, category bitmask and open-now, scores them, and returns the top few hundred IDs. The search service fetches details for the top 20 from the cache, with Postgres replicas on a miss, and returns them.

**You:** **Write path:** an owner's edit goes to the business service, which writes Postgres. Change data capture streams the row change into Kafka, every geo index replica consumes it and updates its in-memory entry, and the detail cache key is invalidated. End to end that's seconds, well inside "a few minutes".

**Interviewer:** If a geo node restarts, how long until it's serving?

**You:** It loads the latest nightly snapshot of the index from object storage, about 8 GB, which takes under a minute, then replays Kafka from the offset recorded in the snapshot to catch up. It only joins the load balancer once its lag is near zero.

> **Coach:** Snapshot plus change log replay is the standard way to bootstrap a derived in-memory index. Saying where the offset is stored shows you've thought about how it recovers, not just how it runs.

## Deep dive: Spatial index

**Interviewer:** Let's go deeper on the spatial index. What are the options?

**You:** Four realistic ones.

| Option | How it works | Fit here |
|--------|--------------|----------|
| Lat/lng B-tree indexes in SQL | Range on lat AND range on lng | Each index alone returns a huge strip; intersecting them is slow |
| Geohash | Interleave lat/lng bits into a base32 string; shared prefix = nearby | Simple, fits any KV store; cells are fixed size and need neighbor lookups |
| Quadtree | Split a cell into 4 until each leaf holds ≤ ~100 businesses | Adapts to density; built in memory, so it's a server process, not a DB |
| S2 / H3 cells, or PostGIS / Elasticsearch geo | Hierarchical cell IDs or R-tree style indexes | Production-grade; more machinery |

**You:** I'd use geohash cells at several precisions, because businesses barely move and the query is a radius. Precision 6 cells are about 1.2 × 0.6 km, precision 5 about 4.9 × 4.9 km, precision 4 about 39 × 20 km. For a query, pick the precision where a cell is roughly the size of the radius, take the user's cell plus its **8 neighbors**, and gather candidates. The neighbors are essential: a user standing near a cell's edge is closer to businesses in the next cell than to most of their own.

**Interviewer:** Why not a quadtree? It handles density better.

**You:** It does, and it's a good choice too. With 200 million businesses and leaves of at most 100, that's about 2 million leaves, a few hundred MB of tree, built in a few minutes at startup. Its advantage is that a dense downtown gets small leaves and the countryside gets large ones, so each leaf has a predictable candidate count. I'd pick geohash because it maps to a plain key-value layout that any replica can load from a snapshot and patch by key, and I handle density in the query instead.

**Interviewer:** How? In Manhattan, 9 cells at precision 6 could hold 5,000 restaurants. In rural Montana, they might hold zero.

**You:** Two adjustments.

1. **Sparse areas:** if fewer than K results (say 50) pass the filters, step one precision coarser, which makes cells 4 to 8 times larger on each side, and repeat, up to the 20 km cap. The response tells the client the effective radius, so the UI can say "showing results within 12 km".
2. **Dense areas:** 5,000 candidates is fine for an in-memory scan, a few hundred microseconds. Exact distance is a haversine computation per candidate and cheap. Where it isn't fine is ranking, which is why I prefilter by category bitmask during the scan and keep only the top ~300 by a cheap precomputed score before full ranking.

**Interviewer:** And map viewport queries?

**You:** A viewport is a bounding box rather than a circle. We compute the set of geohash cells that cover the box at a precision chosen from the zoom level, cap the number of cells at around 30 by going coarser if needed, and return the top-scored businesses per area so the map doesn't render 5,000 pins.

## Deep dive: Ranking and filtering

**Interviewer:** You said ranking matters more than distance. How do you rank?

**You:** In two passes. The geo scan does cheap filtering and keeps a few hundred candidates; then a ranking step orders them. Features:

- **Text relevance:** if there's a keyword, a BM25-style match on name, category and top review terms, precomputed per business as a small term list.
- **Quality:** a Bayesian average rating, not the raw one: (C × m + sum of stars) / (C + n), where m is the global mean and C is about 20. A place with one 5-star review shouldn't outrank one with 800 reviews averaging 4.7.
- **Distance:** a decay, such as score × 1 / (1 + d / d0), with d0 tied to the radius, so nearer is better but not dominant.
- **Context:** open now, price match, and, if we have it, the user's past clicks on categories.

**You:** Initially I'd combine these with hand-tuned weights. Once we log clicks and "navigated to" events, a learning-to-rank model like a GBDT replaces the weights. It runs on 300 candidates in a few ms.

**Interviewer:** "Open now" sounds simple. Is it?

**You:** Less than it looks. Hours are stored in the business's local time zone with daylight saving, plus special holiday hours and overnight ranges like 6 pm to 2 am. We evaluate it per candidate at query time using the business's `tz`, never the server's clock, and treat "hours unknown" as a separate state that's filtered out only when the user explicitly asks for open-now.

**Interviewer:** Can you cache results?

**You:** Partially. Results for (precision-6 cell, category, no keyword, no personalization) are highly reusable, since everyone in the same 1 km block asking "coffee" gets the same list, so I'd cache that in Redis for a few minutes. Keyword and personalized queries skip the cache. Business details are cached separately with invalidation on edit.

> **Coach:** The Bayesian average is a small detail that interviewers like, because "sort by rating" without it is a well-known bug that puts one-review businesses on top.

## Bottlenecks and trade-offs

**You:** Where it strains:

- **Replica memory:** 8 GB today; at 10x businesses it's 80 GB, still feasible on large nodes. Past that, shard by geographic region with a routing table, which is natural since queries are local.
- **Hot areas:** Times Square at lunchtime. Read replicas plus the cell-level result cache absorb it; nothing is written there.
- **CDC lag:** if Kafka consumers stall, edits are late but searches still work. I'd alert on consumer lag above a few minutes.
- **10x spike:** stateless search and replicated index nodes scale horizontally; the business cache shields Postgres.
- **Monitoring:** search p99, candidates per query (spikes mean a precision bug), result-count-zero rate, CDC lag, cache hit ratio and click-through rate.

**You:** Trade-offs I chose: full replication instead of sharding, because the index is small; fixed geohash cells with query-time density handling instead of an adaptive tree; eventual consistency of minutes for edits; and two-stage ranking, which may miss a great business that the cheap first pass dropped.

## Wrap-up

**Interviewer:** What would you add with more time?

**You:** To recap: businesses live in Postgres, and a derived, fully replicated in-memory geohash index is kept current through CDC. A search covers the user's cell and 8 neighbors at a radius-appropriate precision, widens when results are sparse, and ranks a few hundred candidates by relevance, Bayesian rating and distance. Next, I'd add personalization from past behavior, travel-time-based ranking using a routing service instead of straight-line distance, and spam and fake-review detection, since review quality drives ranking.

**Interviewer:** Good.

## Cheat sheet

- **Core idea:** places are static, so build a small geo index (~8 GB) and replicate it everywhere; keep Postgres as the source of truth.
- **Numbers:** ~6k searches/sec avg, ~20k peak; 25 writes/sec; 200M businesses.
- **Geohash:** precision 6 ≈ 1.2 × 0.6 km, 5 ≈ 4.9 km; always query the cell plus 8 neighbors.
- **Density:** widen precision when results are sparse; prefilter and cap candidates when dense.
- **Ranking:** text relevance + Bayesian average rating + distance decay + open-now in the business's time zone.
- **Freshness:** CDC to Kafka to every replica in seconds; snapshot plus replay on restart.
- **Trap:** separate lat and lng B-tree indexes, or forgetting neighbor cells at boundaries.
