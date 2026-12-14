---
title: Design a Search Engine (Typeahead / Autocomplete)
summary: Suggest the top completions for every keystroke in a search box within ~100 ms, ranked by popularity and fresh enough to surface breaking trends within minutes.
level: Medium
topics: [Tries, Caching, Stream processing, Ranking, Replication]
---

## Clarify requirements

**Interviewer:** Let's design search autocomplete. As the user types into a search box, we show suggested completions.

**You:** OK. What are we completing: past search queries from all users, or entities like product names and people?

**Interviewer:** Popular search queries, like a web search engine does.

**You:** How many suggestions, and do they depend on who's typing, like their location, language or history?

**Interviewer:** Top 10. Language and country matter. Light personalization from the user's own recent searches would be nice but isn't required.

**You:** What's the latency budget? This runs on every keystroke, so it has to feel instant.

**Interviewer:** Under 100 ms end to end at p99, including the network.

**You:** How fresh? If something breaks in the news, how fast should it start appearing as a suggestion?

**Interviewer:** Within about 15 minutes for a real spike. Day-old ranking is fine for everything else.

**You:** Do we need typo tolerance, and do we need to filter suggestions?

**Interviewer:** Basic typo tolerance is a stretch goal. Filtering is required: no offensive or dangerous suggestions, and we must be able to remove one within minutes.

**You:** Scale?

**Interviewer:** About 2 billion searches a day.

**You:** So, to confirm:

- **Functional:** return the top 10 completions for a prefix, per language/country; ranked by popularity with time decay; trending queries appear within ~15 minutes; a blocklist that takes effect within minutes; optional light personalization and typo tolerance.
- **Non-functional:** p99 under 100 ms end to end, so the server gets maybe 10–20 ms; extremely high read volume; eventual consistency is fine; highly available, since search works without suggestions but the box feels broken.

**Interviewer:** Correct.

> **Coach:** The freshness question splits the design into a slow, accurate batch layer and a fast, small trending layer. If you don't ask it, you'll either rebuild a giant index every minute or miss breaking news entirely.

## Estimate scale

**You:** The requests come from keystrokes, not searches.

| Quantity | Working | Result |
|----------|---------|--------|
| Searches | 2B / day | ~23k / sec |
| Suggest requests | ~8 keystroke requests per search (after debouncing) | ~185k / sec avg, ~400k peak |
| Corpus | queries seen at least ~10 times in 30 days | ~50M distinct queries |
| Prefix index | ~500M distinct prefixes × ~70 bytes (top-10 IDs + overhead) | ~35 GB |
| Query log | 2B × ~100 bytes | ~200 GB / day |

**You:** The key number is 35 GB. The whole index fits in RAM on one ordinary server, so I'd **replicate the full index** on every serving node rather than shard it. Then 400k requests a second is just a matter of adding replicas, with no scatter-gather. And since a lot of requests are for short, common prefixes, a cache in front will absorb a big fraction before anything reaches a server.

## API design

**You:** One read call on the hot path, plus logging.

```text
GET /v1/suggest?q=how%20to%20t&lang=en&country=US&limit=10
  200 -> { "q": "how to t", "suggestions": [
             { "text": "how to tie a tie", "type": "query" }, ... ] }
  Cache-Control: public, max-age=300     (not for personalized results)

POST /v1/search-log      (fired when a search is actually submitted)
  { "query": "how to tie a tie", "lang": "en", "country": "US",
    "fromSuggestion": true, "ts": ... }
```

**You:** The client debounces by about 50 ms, cancels in-flight requests when a newer keystroke arrives, and caches responses per prefix locally, so backspacing doesn't refetch. We log submitted searches, not keystrokes, because "how to t" isn't a query anyone wants suggested.

## Data model

**You:** Here are the data sets.

```text
query_stats   (lang, country, query, decayed_score, last_seen)   -- batch output
prefix_index  (lang, country, prefix) -> [query_id x 10]         -- served, in RAM
queries       (query_id) -> text                                 -- dictionary
trending      (lang, country, prefix) -> [query_id x 10]         -- small, per minute
blocklist     set of normalized queries/patterns                 -- pushed to servers
```

**You:** The query log lands in Kafka and then a data lake. The batch job writes `query_stats` and builds the serialized prefix index as an immutable file. Serving nodes load that file into memory. There's no database on the request path. Normalization (lowercase, Unicode NFKC, collapsed whitespace) happens identically at build time and query time, or nothing matches.

## High-level design

**You:** Here's the overall shape.

```text
 browser -- debounced GET --> CDN / edge cache (short prefixes, 5 min)
                                   | miss
                                   v
                          +------------------+   +----------------+
                          | Suggest servers  |<--| Index store    |
                          | full index + new |   | (S3, versioned |
                          | trending overlay |   |  index files)  |
                          +--------+---------+   +-------^--------+
                                   ^                     |
              trending overlay     |              hourly build
              (every minute)       |                     |
 search submits                    |                     |
      |      +-------+     +-------+-------+     +-------+--------+
      +----> | Kafka |---->| Stream job    |     | Batch job      |
             +---+---+     | (spike detect)|     | (Spark: counts,|
                 |         +---------------+     |  decay, top-K) |
                 +-------> data lake ----------->+----------------+
```

**You:** **Read path:** the browser sends the prefix. For one- to three-character prefixes, which are a large share of traffic, the CDN answers from cache. On a miss, a suggest server looks up the prefix in its in-memory index, merges in the trending overlay, drops anything in the blocklist, optionally boosts the user's recent searches, and returns 10 results. That's a hash lookup and a merge of two short lists, well under a millisecond.

**You:** **Write path:** submitted searches go to Kafka. A batch job aggregates them every hour into decayed scores and builds a new index file. A streaming job watches for spikes and publishes a small trending overlay every minute. Servers hot-swap both without restarting.

**Interviewer:** Why not update the trie in place on every search?

**You:** Because then every one of hundreds of replicas has to apply ~23k updates a second to a structure that's also serving 400k reads, with locking and recomputing top-10 lists up the tree on each update. It's far simpler to treat the main index as immutable, rebuild it in batch, and swap atomically. Only the trending signal needs to be fast, and that's a tiny data set.

> **Coach:** "Build offline, serve immutable, swap atomically" is the go-to pattern for read-heavy indexes. It removes concurrency from the hot path entirely.

## Deep dive: The prefix index

**Interviewer:** Let's go deeper on the index. How do you get the top 10 for a prefix that fast?

**You:** There are four ways to look up completions.

| Option | Lookup | Problem |
|--------|--------|---------|
| Trie, walk the subtree at query time | O(prefix) + O(subtree) | Prefix "a" has millions of descendants; too slow |
| Trie with top-K cached at each node | O(prefix length) | Memory for K IDs per node; must be precomputed |
| Flat hash map: prefix -> top-K | O(1) | More memory than a trie, since prefixes aren't shared |
| Sorted array + binary search (or FST) | O(log n) then scan | Compact, but ranking still needs a precomputed top-K |

**You:** I'd use the trie with the top 10 precomputed at every node, stored compactly. The build works bottom-up: each leaf's query has a score; each node's top 10 is the merge of its children's top 10 lists plus its own query, if it ends one. That's a single post-order pass over the trie, which Spark can do per language partition in minutes. Each node stores 10 four-byte query IDs, not strings, and the strings live once in a dictionary. To bound memory, I'd stop creating nodes beyond 30 characters; anything longer falls back to the deepest node's list filtered by full prefix match.

**Interviewer:** What is the score exactly?

**You:** A time-decayed count: score = sum over days of count(day) × 0.5^(age in days / 7). So a query's weight halves each week. That keeps "world cup final" from dominating suggestions six months later, while evergreen queries stay high because they keep getting fresh counts. We also drop queries searched by fewer than a threshold of distinct users, both for quality and so one person's private search never becomes a suggestion.

**Interviewer:** The index for English in the US is big. What if it grows past one machine?

**You:** First I'd split by language and country, since a query only needs its own locale. That already divides it a lot. If a single locale still outgrows RAM, I'd shard by prefix range, but not naively by first letter, because "s" gets far more traffic than "x". I'd pick range boundaries so each shard has equal traffic, from historical query logs, and keep a routing table. Every prefix maps to exactly one shard, so it's still a single lookup, with no scatter-gather.

**Interviewer:** And typo tolerance?

**You:** As a fallback only. If the exact prefix returns fewer than 10 results, we search the trie allowing one edit, meaning one insertion, deletion or substitution, with a bounded traversal, and fill the remaining slots, scored lower. Running fuzzy matching on every keystroke would cost far more than it adds.

## Deep dive: Freshness and trending

**Interviewer:** The hourly build is too slow for breaking news. How does the trending overlay work?

**You:** A Flink job consumes the search log. It keeps counts per normalized query in 5-minute tumbling windows, using a Count-Min Sketch plus a heavy-hitters heap, so memory stays bounded even with millions of distinct queries. A query is "trending" when its count in the latest window is, say, 10 times its baseline from the hourly stats and above an absolute minimum. Every minute, the job takes the trending queries, generates their prefixes, and publishes a small overlay: prefix to up to 10 trending query IDs, with scores. That's at most a few hundred thousand entries.

**You:** The suggest server merges the overlay with the main index by score, and a trending item can take a slot only if its boosted score beats the 10th main result. That gets a real spike from first searches to suggestion in about 5 to 10 minutes.

**Interviewer:** Couldn't someone game that with a bot?

**You:** Yes, so trending counts distinct users, not raw searches, deduplicated per user per window with a HyperLogLog or a per-user dedup key. Traffic flagged by abuse detection is excluded. And anything trending passes the same safety classifier and blocklist as everything else before it's eligible.

**Interviewer:** How does a blocklist removal take effect within minutes if the CDN cached it for 5 minutes?

**You:** The blocklist is a separate small file pushed to every suggest server within seconds, and they filter at serve time. For the CDN, we issue a purge for the affected prefixes. Since removing a suggestion invalidates at most its prefixes, that's a few dozen keys. If purging ever lags, the worst case is the 5-minute TTL, which fits the requirement.

> **Coach:** The interviewer is checking that you know caches and safety controls collide. Naming the purge and the bounded TTL worst case shows you thought through the whole path, not just the server.

## Bottlenecks and trade-offs

**You:** Where it strains:

- **Request volume:** 400k a second, mostly absorbed by client caches and the CDN for short prefixes; the rest spread across stateless replicas, each with the full index. Adding capacity is adding replicas.
- **Bad index build:** a bug could ship garbage suggestions everywhere. Each build is validated against a canary set of prefixes, compared with the previous build (top results shouldn't change by more than X%), and rolled out to a few servers first. Rollback is loading the previous file version.
- **Node restart:** loading 35 GB takes a minute or so, so nodes come up out of rotation, load, warm, then join.
- **10x spike:** reads only; CDN and replicas absorb it. If the trending job lags, suggestions are just less fresh.
- **Monitoring:** server and client-observed p99, CDN hit ratio, index build age, overlay age, suggestion click-through rate, and blocklist propagation time.

**You:** Trade-offs I chose: replicate the full index instead of sharding, using more RAM for simpler, faster serving; hourly batch for accuracy plus a minute-level overlay for trends, instead of real-time updates to the main index; and personalization only as a light re-rank, so responses stay mostly cacheable.

## Wrap-up

**Interviewer:** What would you add with more time?

**You:** To recap: submitted searches are aggregated hourly into a time-decayed score, compiled into a trie with precomputed top-10 lists, and served from memory on replicated nodes behind a CDN. A streaming job adds a trending overlay every minute, and a pushed blocklist filters at serve time. Next, I'd add context-aware suggestions using the previous query in the session, a learned ranking model trained on suggestion click-through, and entity suggestions like people or products with richer cards.

**Interviewer:** Good.

## Cheat sheet

- **Core idea:** a trie (or prefix map) with the top 10 precomputed at every node, built offline, served from RAM, swapped atomically.
- **Numbers:** ~185k suggest requests/sec avg (keystrokes, not searches); ~50M queries, ~35 GB index, so replicate rather than shard.
- **Ranking:** time-decayed counts (weekly half-life), minimum distinct-user threshold, locale-specific indexes.
- **Freshness:** hourly batch rebuild plus a per-minute trending overlay from a streaming job (Count-Min Sketch, spike over baseline).
- **Caching:** client cache per prefix, CDN for short prefixes with a 5-minute TTL; personalized results not edge-cached.
- **Safety:** blocklist pushed to servers and filtered at serve time, plus CDN purge.
- **Trap:** updating a shared trie in place on every search. That puts locks and recomputation on the hot path.
