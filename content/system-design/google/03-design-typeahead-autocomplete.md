---
title: Design Typeahead / Autocomplete
summary: Suggest the top completions for every keystroke of a search query in well under 100 ms, with trending and personal queries blended in.
level: Medium
topics: [Tries, Caching, Stream processing, Sharding, Personalization]
---

## Clarify requirements

**Interviewer:** Let's design search autocomplete. As the user types into the search box, we show suggested completions.

**You:** OK. How many suggestions per keystroke, and is it pure prefix matching? For example, does "york new" suggest "new york"?

**Interviewer:** Up to 10 suggestions, prefix matching only. Spelling tolerance is a nice-to-have.

**You:** Where do suggestions come from: past queries from all users, a fixed catalog, or both?

**Interviewer:** Past queries from all users, ranked by popularity.

**You:** What's the scale? Searches per day, and how many keystrokes do we actually send?

**Interviewer:** Assume about 5 billion searches a day. You decide how many requests each one generates.

**You:** Latency budget: is 100 ms the end-to-end figure, keystroke to rendered suggestions?

**Interviewer:** Yes, 100 ms at p99 end to end. Suggestions that arrive after the next keystroke are useless.

**You:** How fresh? If a celebrity news story breaks, should their name show up within minutes?

**Interviewer:** Within about 15 minutes for trending topics. Normal popularity can update daily.

**You:** Personalization: should my own past searches rank higher for me? And do we need to filter offensive or harmful suggestions?

**Interviewer:** Yes to both. Your own recent searches should appear, and we need a policy filter with fast takedown.

**You:** Here's the summary.

- **Functional:** return up to 10 completions for a prefix, ranked by popularity with time decay; blend in trending queries within ~15 minutes; blend in the user's own recent searches; filter policy-violating suggestions, with takedowns live in minutes.
- **Non-functional:** p99 under 100 ms end to end, so the server gets ~20 ms; very high read QPS; availability matters more than consistency, since slightly stale suggestions are fine; graceful degradation, so if personalization fails we still show global suggestions.

**Interviewer:** That's right.

> **Coach:** Pinning down that 100 ms is end to end, not server time, is what lets you argue later for edge caching and client tricks. Over a mobile network, the round trip alone can eat half the budget.

## Estimate scale

**You:** Let me size it.

| Quantity | Working | Result |
|----------|---------|--------|
| Searches | 5B / day ÷ 86,400 | ~58k / sec |
| Suggest requests | ~6 per search after a 50 ms debounce | ~350k / sec avg, ~700k peak |
| Candidate queries | unique queries above a privacy threshold, last 30 days | ~200M |
| Prefixes | 200M queries, shared prefixes, capped at 30 chars | ~1B prefix entries |
| Serving table | 1B prefixes × ~120 B (top-10 ids + scores) | ~120 GB |

**You:** Two takeaways. First, this is a read-heavy, latency-critical lookup at ~700k QPS, so it must be served from memory and cached as close to the user as possible. Second, the whole serving table is ~120 GB, which fits in RAM across a handful of machines per replica. The challenge isn't storage; it's precomputing rankings so a request does almost no work, and keeping them fresh.

**Interviewer:** What's the privacy threshold you mentioned?

**You:** A query only becomes a global suggestion if it was issued by at least, say, a few hundred distinct users. Otherwise someone's private search, like their own name and address, could be suggested to strangers. That also shrinks the corpus a lot.

## API design

**You:** One read endpoint, plus the internal feed.

```text
GET /complete?q=new+yo&hl=en&gl=us&cp=6
  headers: session cookie (optional, for personalization)
  200 -> { "q": "new yo",
           "suggestions": [ { "text": "new york times", "type": "global" },
                            { "text": "new york weather", "type": "personal" } ] }
  Cache-Control: public, max-age=300     (non-personalized responses only)

internal: search-log events -> stream { query, userId?, lang, region, ts }
POST /admin/blocklist   { "pattern": "...", "scope": "global" }
```

**You:** The global part of the response is identical for everyone in a language and region, so it can be cached publicly at the edge. The personal part is merged in a separate, uncached path so we never cache one user's history for another.

## Data model

**You:** Three datasets.

```text
query_stats   (batch, columnar)    query, lang, region, count_by_day[30]
serving_table (in memory, shard)   (lang, region, prefix) -> [ (queryId, score) x 10 ]
query_strings (in memory)          queryId -> text
user_history  (KV, by userId)      userId -> last 200 queries with timestamps
trending      (in memory, node)    small trie of ~100k trending queries
```

**You:** The serving table is a flat map from prefix to precomputed top-10. It's built offline from a trie but served as a hash map, because at request time we only ever ask "top 10 for exactly this prefix". User history goes in a key-value store like Bigtable or Cassandra keyed by `userId`, since it's a single-key read per session.

**You:** The serving table is sharded by **hash of the full prefix**. Sharding by first letter is a classic mistake: "s" gets dozens of times the traffic of "x". Since each prefix is an independent lookup, hashing the whole prefix spreads load evenly.

## High-level design

**You:** Here's the overall shape.

```text
 browser (debounce, local cache)
     |
     v
 +-----------+  hit  +-------------------+
 | CDN edge  |------>| cached global top |
 +-----+-----+       +-------------------+
       | miss
       v
 +-------------+   prefix hash   +-----------------------+
 | suggest     |---------------->| serving table shards  |
 | frontend    |                 | (prefix -> top 10)    |
 |             |---------------->| trending trie (local) |
 |             |---------------->| user history KV       |
 +-------------+                 +-----------+-----------+
                                             ^ hourly / daily load
 search logs --> Kafka --+--> batch builder -+  (MapReduce / Spark)
                         |
                         +--> streaming counter --> trending updates
                                (Flink, 1-min windows)       (every minute)
```

**You:** **Read path:** the browser waits ~50 ms after the last keystroke, then sends the prefix. Short, popular prefixes like "w" or "new" are answered from the CDN edge. On a miss, the frontend fetches in parallel: the top 10 from the owning shard, matches from the local trending trie, and, if signed in, the user's history, which it caches per session. It merges, applies the blocklist, and returns in ~10–20 ms.

**You:** **Write path:** every search goes to Kafka. A batch job builds the serving table from 30 days of counts with time decay and loads it daily. A streaming job counts queries per minute and pushes trending ones to every frontend node.

**Interviewer:** Why not query a trie directly at request time? That's the textbook answer.

**You:** A trie lookup is O(prefix length) to find the node, but then you'd still need the top 10 beneath it, which can mean walking millions of descendants for "a". The standard fix is to store the top-k at every trie node. Once you've done that, the trie's structure isn't used at query time, so I flatten it into a hash map of prefix to top-k. That's simpler to shard, replicate and load.

> **Coach:** Explaining why you flattened the trie scores better than drawing one. It shows you understand what work the trie saves and where that work actually moved: into the offline build.

## Deep dive: Building and serving the prefix index

**Interviewer:** Let's go deeper. How do you build and roll out the serving table?

**You:** First, the options.

| Option | Query cost | Update cost | Fit |
|--------|-----------|-------------|-----|
| Trie, compute top-k at query time | walks the subtree, unbounded | cheap | too slow for short prefixes |
| Trie with top-k cached per node | O(prefix length) | each count change updates up to 30 ancestors | good, but online updates are contended |
| Flat prefix → top-k, rebuilt offline | one hash lookup | full rebuild, batch | best for serving |
| Search engine completion suggester | fast | near real time | works at small scale; less control over ranking |

**You:** I'd build offline and serve flat. The batch job:

1. Aggregates counts per `(query, lang, region)` over 30 days, weighting each day by `0.9^age`, so last week dominates.
2. Drops queries below the distinct-user threshold and ones matching the policy blocklist.
3. For each query, emits `(prefix, query, score)` for every prefix up to 30 characters.
4. Groups by prefix and keeps the top 10, using a bounded min-heap of size 10.
5. Writes immutable sorted files per shard.

**You:** Rollout: each serving node downloads its shard's new file, loads it into a fresh hash map alongside the old one, then swaps a pointer atomically. No downtime, and rollback is swapping back. I'd canary the new table on 1% of traffic and compare click-through on suggestions before going to 100%.

**Interviewer:** What happens if a serving shard dies?

**You:** Each shard has 3 or more replicas behind the frontend's client-side load balancer, and a replica rebuilds itself by downloading the latest file, which takes a minute or two. If all replicas of a shard are unavailable, the frontend returns trending and personal suggestions only, or nothing. Autocomplete is a helper; an empty dropdown is better than a slow search box.

**Interviewer:** And spelling tolerance?

**You:** Cheapest version: also index common misspellings. The batch job maps queries users frequently rewrite, like "new yrok" followed by "new york", to the corrected query's prefixes. A fuzzy trie search within edit distance 1 is possible, but it multiplies lookup cost, so I'd only fall back to it when an exact prefix returns nothing.

## Deep dive: Freshness and personalization

**Interviewer:** The daily build misses breaking news. How do you get to 15 minutes?

**You:** A streaming layer next to the batch layer. A Flink job reads the search log stream and counts queries in 1-minute tumbling windows. For each query it compares the last 10–15 minutes with its baseline from the batch counts. A query becomes "trending" when its recent rate is, say, 5× its baseline and above an absolute floor, so noise doesn't qualify. Exact counting of every query is expensive, so the job keeps a count-min sketch plus a heavy-hitters list per region, which tracks the top queries in fixed memory.

**You:** Every minute, the trending set, at most ~100k queries, is pushed to all frontend nodes, which each hold it in a small in-memory trie. At request time the frontend merges trending matches into the global top 10 using the trending score. Trending suggestions also go through the policy filter, and anything trending that's never been seen before gets a stricter check, since abuse often shows up as sudden spikes.

**Interviewer:** Someone could spam a query to make it trend. What stops that?

**You:** We count distinct users, not raw requests: the heavy-hitter job keys on a hashed user or device ID and uses a HyperLogLog per candidate query to estimate distinct issuers. Traffic from known bots and abusive IP ranges is excluded upstream. Newly trending entries also need a minimum distinct-user count before they're eligible.

**You:** **Personalization:** when a signed-in session starts, the frontend loads the user's last ~200 searches from the history store and caches them for the session. For each keystroke it prefix-matches that small list in memory, which takes microseconds. Merging: personal matches that are recent get a boost, and I cap them at 2–3 of the 10 slots so the list doesn't become an echo chamber. If the history store is slow, we skip it after a 10 ms timeout.

> **Coach:** Splitting the response into a cacheable global part and an uncached personal part is the move that reconciles personalization with edge caching. Without it, personalization quietly kills your cache hit rate.

## Bottlenecks and trade-offs

**You:** Where it strains:

- **Request volume:** 700k QPS at peak, but the browser's debounce and local cache, plus the CDN, absorb most short prefixes. Requests that reach the frontends are spread across shards by prefix hash.
- **10× spike:** a breaking event concentrates traffic on a few prefixes. Those are exactly the ones the CDN has cached, and frontends can cache hot prefix results in-process for a few seconds.
- **Takedowns:** a blocklist update goes to all frontends within a minute and is applied at serve time, so we don't wait for the daily rebuild. CDN entries for affected prefixes are purged.
- **Monitoring:** p99 latency by region, CDN hit rate, suggestion click-through rate, trending pipeline lag, and alerts on table load failures.

**You:** The trade-offs: global suggestions can be up to a day stale except for trending ones; the serving table is rebuilt wholesale rather than updated in place, which costs compute but keeps serving trivially simple; and I cap personalization to protect cacheability and diversity.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: a batch job turns 30 days of decayed query counts into a flat prefix-to-top-10 table, sharded by prefix hash and served from memory; a streaming job pushes trending queries to frontends every minute; personal history is merged per session; and caching at the browser, edge and frontend keeps latency far below 100 ms. Next I'd add a learned ranker that scores candidates by predicted click probability using context like time of day and location. I'd also support infix matching, so "york" finds "new york", with a second index keyed by word starts, and per-locale models for languages where prefix typing works differently, such as Japanese input methods.

**Interviewer:** Good.

## Cheat sheet

- **Core idea:** precompute top-10 per prefix offline, serve it as a flat in-memory hash map, and cache at the edge.
- **Numbers:** 5B searches/day ≈ 58k/s; ~6 requests per search ≈ 350k–700k QPS; serving table ~120 GB.
- **Trie:** use it to build, not to serve; store top-k per node, then flatten.
- **Sharding:** hash the full prefix; sharding by first letter creates hot shards.
- **Freshness:** daily batch with decay plus streaming trending (1-min windows, count-min sketch, distinct-user check) merged at serve time.
- **Personalization:** session-cached recent history, capped at 2–3 slots, never in the edge cache.
- **Trap:** suggesting rare queries, which leaks private searches; require a distinct-user threshold.
