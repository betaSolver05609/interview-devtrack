---
title: Design a Proximity Service (Nearby Search)
summary: Answer "what's near me" over 200M places in under 200 ms, ranking by relevance not just distance, while dense downtowns and moving entities stress the index.
level: Medium
topics: [Geospatial indexing, Search indexing, Ranking, Caching, Real-time updates]
---

## Clarify requirements

**Interviewer:** Let's design a proximity service. A user gives us a location and we return nearby places, like "coffee near me" on a maps app.

**You:** OK. What are we searching over? Mostly static places like businesses and landmarks, or also things that move?

**Interviewer:** Mostly places. But we also want to show friends who share their live location with you, on the same map.

**You:** That's useful to know, because those two have opposite write patterns. Places change a few times a year; people move every few seconds. How many places, and how often do they change?

**Interviewer:** About 200 million places worldwide. Owners and data pipelines edit them, maybe a few million edits a day. Edits can take a few minutes to show up.

**You:** What does a query look like? A radius, a text query, filters?

**Interviewer:** A point, an optional category or keyword like "pizza", optional filters like "open now" or "rating 4+", and we return the top 20. The user can also say "within 2 km", otherwise you pick the radius.

**You:** So ranking is "best 20 nearby", not "nearest 20". A 4.8-star cafe 600 m away should probably beat a 3.1-star one at 200 m. Is that the intent?

**Interviewer:** Yes. Relevance matters, distance is one signal.

**You:** Scale and latency?

**Interviewer:** Assume 100k searches per second at peak globally. p99 under 200 ms server-side.

**You:** Last one on the friends feature: how many friends can someone share with, and how fresh should those dots be?

**Interviewer:** A few hundred at most. Within 30 seconds is fine.

**You:** Here's what I have.

- **Functional:** search places near a point with an optional keyword, category and filters, ranked by relevance, top 20 with paging; apply place edits within minutes; show live locations of friends who share with you.
- **Non-functional:** p99 under 200 ms at 100k QPS; highly available, since stale results beat no results; eventual consistency for place data and friend locations; must hold up in dense cities like Tokyo or Manhattan.

**Interviewer:** Good.

> **Coach:** Splitting "places" from "people" in the first two minutes is the move that shapes the whole design. One is a read-mostly index you can replicate everywhere; the other is a write-heavy, short-lived dataset. Designing one structure for both is the most common mistake on this question.

## Estimate scale

**You:** Let me size the index first, since everything depends on whether it fits in memory.

| Quantity | Working | Result |
|----------|---------|--------|
| Search QPS | given | 100k peak, ~40k avg |
| Geo index entry | place_id 8 B + cell id 8 B + lat/lng 8 B + category bits and score ~16 B | ~40 B |
| Geo index size | 200M × 40 B | ~8 GB |
| Place details | 200M × ~2 KB (name, hours, address, rating, photos refs) | ~400 GB |
| Place edits | 5M / day ÷ 86,400 | ~60 / sec |
| Friend location writes | assume 50M sharers, one update per 30 s | ~1.7M / sec |

**You:** Three conclusions. First, the spatial index for places is only about 8 GB, so every search server can hold the **entire** index in RAM. I don't need to shard it geographically at all, I just replicate it. Second, place details at 400 GB don't fit on one box, but they're a key-value lookup by ID, so any partitioned store works. Third, the friend-location write rate is huge compared to place edits, about 30,000 times higher, so it definitely gets its own path.

**Interviewer:** 100k QPS on replicated index servers, how many machines?

**You:** If one server handles around 2,000 searches a second, which is plausible for an in-memory range scan plus light ranking on 16 cores, that's 50 servers at peak. I'd run about 80 across regions for headroom and failover.

## API design

**You:** Three calls.

```text
GET /v1/places/nearby?lat=35.6595&lng=139.7005&q=ramen&category=restaurant
      &openNow=true&minRating=4&radiusM=2000&limit=20&pageToken=...
  -> 200 { "results": [ { "placeId": "p_9f2", "name": "...", "distanceM": 410,
                          "rating": 4.6, "openNow": true } ],
           "nextPageToken": "..." }

GET /v1/places/{placeId}
  -> 200 { full place details }

PUT /v1/me/location                (friend sharing, every ~30 s)
  { "lat": ..., "lng": ..., "accuracyM": 12, "clientTs": 1765612800123 }
  -> 204

GET /v1/me/friends/locations
  -> 200 { "friends": [ { "userId": "u_7", "lat": ..., "lng": ..., "ageS": 14 } ] }
```

**You:** The page token encodes the query plus the last score and place ID, so page 2 is stable even if a replica changes underneath. `radiusM` is optional: if it's missing, the server picks one adaptively, which I'll come back to.

## Data model

**You:** Places have two representations.

```text
place_details (Bigtable / Cassandra, key = place_id)
  place_id, name, category[], lat, lng, address, hours, rating, review_count,
  popularity, updated_at

geo index (in memory on each search server)
  sorted array of (s2_cell_id_level30, place_id, lat, lng, category_mask,
                   static_score)
  + inverted index: token -> sorted list of place_ids     (for "ramen")
```

**You:** The details table is a pure key lookup by `place_id`, so a wide-column store like Bigtable or Cassandra, partitioned by `place_id`, fits it. The geo index is built from that table by a pipeline and shipped to search servers as a snapshot plus a stream of deltas.

**You:** Friend locations are separate: `user_id -> {lat, lng, ts}` in an in-memory store like Redis with a 2-minute TTL, partitioned by `user_id`. And the share graph, `who can see whom`, lives in a normal database.

## High-level design

**You:** Here's the overall shape.

```text
  client
    |
    v
 +-------------+      +--------------------+     +---------------------+
 | API gateway |----->| Search service     |---->| Search servers      |
 +------+------+      | (fan-in, ranking)  |     | full geo + text idx |
        |             +---------+----------+     | in RAM, replicated  |
        |                       |                +----------^----------+
        |                       v                           | snapshot +
        |             +--------------------+                | deltas
        |             | Place details      |     +----------+----------+
        |             | (Bigtable/Cass.)   |<----| Index builder       |
        |             +--------------------+     +----------^----------+
        |                                                   |
        |  friend locations                       place edits (Kafka)
        v
 +--------------------+     +-------------------+
 | Location service   |---->| Redis: user -> pos|
 +--------------------+     +-------------------+
```

**You:** **Search path:** the gateway routes to the nearest region. The search service sends the query to one search server replica, which converts the point and radius into a set of S2 cells, scans those ranges of the sorted index, applies filters using the category mask and the inverted index, scores up to about a thousand candidates and returns the top 50 IDs. The search service then batch-fetches details for those 50 from the details store, which is usually served from a cache, runs the final ranking, and returns 20.

**You:** **Place edit path:** an edit is written to the details table and published to Kafka. The index builder turns it into a delta, like "move p_9f2 to this cell" or "category changed", and every search server applies deltas in order. Every night the builder produces a fresh full snapshot, so a server that restarts loads the snapshot and replays deltas from that point. Edits are visible within a minute or two.

**You:** **Friends path:** the app writes its location every 30 seconds to the location service, which stores it in Redis. To show friends, we look up the user's share list, a few hundred IDs at most, and do a multi-get from Redis.

**Interviewer:** Why not put friends in a geo index too?

**You:** Because "where are my friends" isn't a spatial query. I already know exactly which IDs I want, at most a few hundred, so it's a batched key lookup, and I compute distances on the client. A spatial index would only make each of the 1.7M writes a second more expensive, for no gain. If we ever added "strangers nearby", that's when we'd need one.

> **Coach:** Pushing back on the obvious structure ("it's location data, so use a geo index") with "the access pattern is by ID" is exactly the reasoning interviewers want to see. Always derive the storage from the query, not from the data's type.

## Deep dive: Geo index

**Interviewer:** Let's go deeper on the spatial index. What are the options and why did you pick S2?

**You:** There are three realistic options.

| Option | How it works | Trade-off |
|--------|--------------|-----------|
| Geohash | Interleave lat/lng bits into a base32 string; precision 6 is ~1.2 × 0.6 km | Simple, works as a DB key; rectangular cells distort with latitude; a radius needs the cell plus 8 neighbors |
| Quadtree | Split a region into 4 until each leaf holds at most ~100 places | Adapts to density well; pointer-heavy tree, awkward to snapshot and ship |
| S2 cells | Project the sphere onto a cube, order cells on a Hilbert curve, 64-bit IDs at levels 0–30 | Cells are roughly equal area everywhere; any region becomes a few ID ranges |

**You:** I'd use S2, which Google open-sourced as a geometry library. The key property is that a cell's descendants occupy one contiguous range of 64-bit IDs. So if I store every place's level-30 cell ID in a sorted array, "all places in this cell" is a binary search plus a contiguous scan. A 2 km disc becomes a covering of maybe 8–16 cells of mixed levels, so a query is 8–16 range scans. Geohash would also work, it's really the same idea on a Z-order curve, but its cells are distorted far from the equator, and the Hilbert ordering keeps nearby cells closer together in ID space.

**Interviewer:** And the quadtree? It handles density naturally.

**You:** It does, and in a single-process design I'd consider it. But the sorted-array index gets density adaptation for free from the radius logic, and it's just a flat array, so the builder can write it to a file and servers can memory-map it in seconds. A tree of 2 million pointer-linked leaves is harder to snapshot, diff and load.

**Interviewer:** You said the radius is adaptive. How does that work in a dense area?

**You:** If the user doesn't give a radius, I start small and grow:

1. Start at 500 m in a city, or 5 km if the point's coarse cell has low place density, which I precompute per level-10 cell.
2. Cover the disc, scan, filter. If I have at least ~200 candidates that pass the filters, stop.
3. Otherwise double the radius and repeat, up to 50 km.

**You:** In Shibuya, a 500 m disc might hold 5,000 places, and a plain "restaurant" filter leaves 1,500. That's the dense-area problem: I can't afford to fully score 1,500. So the scan keeps a bounded heap of the top 1,000 by a cheap score, which is distance decay times the precomputed `static_score`. Only those go to real ranking. In rural Montana the same query expands to 20 km and finds 30 candidates, which is fine.

**Interviewer:** What about a keyword like "ramen"?

**You:** There I intersect two lists. The inverted index gives the sorted place IDs for the token "ramen", and the geo scan gives place IDs in the covering. If the keyword list is short, under ~10k, I just walk it and distance-check each entry, which beats the geo scan. If it's long, like "restaurant", I scan geo and check the category bitmask. Choosing the cheaper side per query is how you keep p99 flat.

## Deep dive: Ranking

**Interviewer:** Now ranking. How do you decide the order of those 20?

**You:** Two stages, because the budget is about 200 ms total and I want ranking to take 30 ms or less.

- **Stage 1, on the search server:** the cheap score from the scan, `static_score × f(distance)`, where `static_score` is computed offline from rating, review count and popularity, and `f` decays with distance, say `1 / (1 + d / d0)` with `d0` depending on category. A gas station decays fast; a famous museum decays slowly. This picks the top 50 from up to 1,000.
- **Stage 2, in the search service:** a learned model, gradient-boosted trees for example, over about 30 features: distance, rating with a Bayesian prior, review count, open-now and closing-soon, text match quality, price level, and personal signals like "visited before" or "likes this cuisine". Scoring 50 items with a small tree model takes a few milliseconds.

**Interviewer:** Why a Bayesian prior on rating?

**You:** Because a place with one 5-star review shouldn't beat a place with 2,000 reviews averaging 4.6. I'd shrink each rating toward the global mean: `(C × m + sum_of_ratings) / (C + n)`, with `m` around 4.0 and `C` around 20. New places still show up, but they have to earn it.

**Interviewer:** What does "open now" cost you? Hours change, and time zones are messy.

**You:** I precompute it. Each place's hours compile into a 168-bit weekly bitmap in local time, one bit per hour, plus a list of exceptions like holidays. At query time I convert "now" to the place's time zone, which is the same for every place in a covering, and test a bit. It's a filter in stage 1, so closed places never reach the model.

**Interviewer:** How do you train it and know it's working?

**You:** Training labels come from logged results: clicks, "directions" taps and calls, with position-bias correction since rank 1 gets clicked regardless. I'd ship model changes behind an A/B experiment and watch directions-requested rate per search and the time to first useful click. Offline metrics like NDCG are a gate, not the decision.

> **Coach:** Naming a cheap first stage and an expensive second stage, with a candidate budget between them, is the standard shape for any "search plus ranking under a latency budget" question. It shows you can reason about where the milliseconds go.

## Bottlenecks and trade-offs

**You:** Here's what could hurt us.

- **Hot regions:** a stadium or Times Square at New Year generates a spike of identical-ish queries. Search servers are fully replicated, so load spreads evenly; I'd add a short-TTL result cache keyed by `(level-14 cell, query, filters)` with a 60-second TTL, which gives high hit rates exactly when one area is hot. Personal ranking is reapplied on top.
- **Details store:** each search fetches 50 rows. A cache in front, holding the hottest ~10% of places, takes most of that; misses are batched multi-gets.
- **10× spike:** degrade gracefully by skipping the stage-2 model and returning the stage-1 order, which is still reasonable, and by capping the radius expansion.
- **Index freshness:** if the delta stream stalls, servers keep serving the last state. I'd alert on delta lag over 5 minutes and on any server whose snapshot is more than 2 days old.
- **Friend locations:** 1.7M writes a second to Redis is about 20 shards at ~100k writes each, partitioned by user. Losing a shard loses at most 30 seconds of positions, since every app re-sends; I'd also drop updates where the user moved less than 50 m.
- **Monitoring:** p50/p99 latency by region, candidate count per query (a spike means the radius logic misbehaves), zero-result rate, cache hit rate, and delta lag.

**You:** The deliberate trade-offs: a fully replicated index (memory on every server, but no cross-shard fan-out), minutes of staleness for edits, and approximate stage-1 ranking that can occasionally drop a good place before the model sees it.

**Interviewer:** If the place count grew 10×, to 2 billion?

**You:** The index becomes about 80 GB. That still fits on a large server, but it's wasteful to replicate everywhere, so I'd shard by coarse S2 cell, for example level-4 faces of the world, with each shard replicated. Queries near a shard edge fan out to two or three shards and merge. Because cells are Hilbert-ordered, shards are contiguous ID ranges, so the change is small.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: places live in a compact S2-cell-sorted index that's replicated in memory on every search server, updated by a snapshot plus a Kafka delta stream. Queries cover a disc with S2 cells, grow the radius until there are enough candidates, keep the top 1,000 by a cheap score and re-rank the top 50 with a learned model. Friends' locations are a separate key-value path with a TTL, because that's a lookup by ID, not a spatial search. With more time I'd add search along a route, like "coffee on my way", which is a covering of a polyline rather than a disc. I'd add query understanding to map phrases like "cheap eats" to filters. And I'd use live busyness signals in ranking during peak hours.

**Interviewer:** Good, let's stop there.

> **Coach:** The scaling answer, "shard by contiguous cell ranges when replication stops being cheap", ties back to the index choice. Wrap-ups and follow-ups land best when they reuse a decision you already justified.

## Cheat sheet

- **Core idea:** a read-mostly place index small enough (~8 GB for 200M places) to replicate in RAM on every search server; no geo sharding needed at this size.
- **Index:** S2 cell IDs (Hilbert curve, 64-bit) in a sorted array, so a disc is 8–16 contiguous range scans; geohash is the simpler cousin with distortion and 9-cell queries.
- **Dense areas:** adaptive radius (start 500 m, double until ~200 candidates), and a bounded top-1,000 heap so Shibuya costs the same as a suburb.
- **Ranking:** stage 1 is `static_score × distance decay` on the index server; stage 2 is a small learned model on the top 50 with Bayesian-smoothed ratings and precomputed open-now bitmaps.
- **Freshness:** nightly snapshot plus Kafka deltas; edits visible in ~1–2 minutes.
- **Moving entities:** friends' locations are a key-value lookup by ID with a TTL, not a spatial index; ~1.7M writes/sec goes to a separate Redis tier.
- **Trap:** one index for both static places and moving people, or ranking by distance alone.
