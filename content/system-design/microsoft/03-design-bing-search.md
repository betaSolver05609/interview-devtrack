---
title: Design Bing Search
summary: Crawl and index tens of billions of web pages and return the ten most relevant, fresh, spam-free results in a few hundred milliseconds.
level: Hard
topics: [Search indexing, Web crawling, Learning to rank, Sharding, Tail latency, Caching]
---

## Clarify requirements

**Interviewer:** Let's design a web search engine like Bing: crawl the web, build an index, and answer queries with ranked results.

**You:** That's a big surface, so let me scope it. Should I cover the whole pipeline from crawling to the results page, or focus on query serving?

**Interviewer:** The whole pipeline, but serving and ranking are what I care most about.

**You:** Are we doing the ten blue links only, or also verticals like news, images, maps and answer cards?

**Interviewer:** Web results. Mention how verticals plug in, but don't design them.

**You:** What size of index and query load should I assume?

**Interviewer:** About 50 billion documents in the serving index, and 50,000 queries a second at peak.

**You:** Latency target?

**Interviewer:** The whole results page under 500 ms at p99 for the user.

**You:** Then I'd give the backend about 200–250 ms, since rendering and the network take the rest. How fresh does the index need to be? For breaking news, minutes matter; for a recipe page, a week is fine.

**Interviewer:** Breaking news should be searchable within minutes. Most of the web within days.

**You:** And spam: I assume we need to defend against people actively gaming the ranking, like link farms and keyword stuffing?

**Interviewer:** Yes, that's a real requirement.

**You:** So, to confirm:

- **Functional:** crawl the web politely; build an inverted index; parse and understand queries, including spelling correction; rank results with ML; return the top 10 with titles and snippets.
- **Non-functional:** p99 backend under ~250 ms at 50k QPS; fresh content searchable in minutes, the long tail within days; resistant to spam; highly available, so losing a machine degrades results slightly rather than failing queries.

**Interviewer:** Yes.

> **Coach:** Splitting freshness into "minutes for news, days for the rest" is the question that unlocks the tiered-index design later. A single freshness target for 50 billion pages would be either impossibly expensive or too stale.

## Estimate scale

**You:** Let me size the index and the serving fleet.

| Quantity | Working | Result |
|----------|---------|--------|
| Raw text | 50B docs × ~10 KB compressed | ~500 TB |
| Inverted index | roughly the size of the compressed text | ~500 TB |
| Index shards | 50B ÷ ~10M docs per shard | ~5,000 shards |
| Crawl rate | ~5B fetches/day ÷ 86,400 | ~60k pages/sec, ~50 Gbps |
| Query fan-out | 50k QPS × 5,000 shards | 250M shard lookups/sec |

**You:** The last line is the important one. If every query touches every shard, each shard answers 50,000 lookups a second, so each shard needs several replicas, and the slowest of 5,000 shards decides query latency. So the serving design is mostly about **tail latency**, and about cutting work early with a cheap first-stage ranker. Also, 500 TB of index only fits in memory across thousands of machines, so we lean on SSD with hot posting lists in RAM.

## API design

**You:** One public call, and an internal one per shard.

```text
GET /search?q=...&mkt=en-US&offset=0&count=10&safe=moderate
  -> 200 { results: [ {url, title, snippet, rank} ], spellSuggestion?,
           verticals: [...], queryId }

internal: ShardSearch(queryPlan, topK=1000, deadlineMs=80)
  -> [ {docId, l1Score, features} ]        (partial results allowed)
```

**You:** The `deadlineMs` in the shard call is deliberate: each shard returns what it has when the deadline hits, rather than making the whole query wait.

## Data model

**You:** Three main structures.

```text
posting list:  term -> [docId, tf, positions...]   (sorted by docId,
                                                    delta + varint compressed)
forward index: docId -> url, title, body tokens, static features
               (static rank, spam score, language, last crawled)
url store:     url_hash -> last_fetch, change_rate, importance, etag, status
```

**You:** The index is **partitioned by document**: each shard owns a slice of the documents and holds the complete posting lists for that slice. Partitioning by term looks attractive, but a multi-word query would have to ship long posting lists between machines to intersect them, and a common term like "the" would make one shard extremely hot. Document partitioning keeps every query's intersection local to a shard. The forward index sits on the same shard, because snippets and features need the document. The URL store for crawling is a separate large key-value store keyed by URL hash.

## High-level design

**You:** Here's the overall shape.

```text
 Web <-- Crawlers <-- Frontier (priority, politeness)
             |                     ^ new links
             v                     |
       Raw page store --> Processing: parse, dedup, spam, links
                                   |
             +---------------------+---------------------+
             v                     v                     v
        Fresh index           Daily index           Base index
        (minutes)             (hours)               (weeks)
             ^                     ^                     ^
             +----------+----------+----------+----------+
                        |  fan out to all shards (replicas)
 user --> Front end --> Query understanding --> Aggregators --> L2/L3 rank
              |  ^                                        |
              v  |                                        v
           Results cache                         Snippets -> response
```

**You:** **Indexing path:** crawlers fetch pages from the frontier, store the raw page, and send it to processing. Processing parses HTML, extracts links back to the frontier, computes a near-duplicate fingerprint, runs spam classifiers and computes static features like link-based importance. It then builds index segments. Most pages go into the big base index, rebuilt over days; frequently changing and news pages go into a small fresh index that's updated in minutes.

**You:** **Query path:** the front end checks the results cache. On a miss, query understanding spell-corrects, rewrites and classifies the query. Aggregators fan it out to one replica of every shard in each index tier. Each shard returns its top ~1,000 by a cheap score, aggregators merge and pass the top few hundred to heavier ML rankers, then fetch snippets for the final 10.

**Interviewer:** What does query understanding actually do, and why before retrieval?

**You:** It decides what we retrieve, so it has to come first. It does:

- **Spelling correction:** a noisy-channel model from query logs. "recieve" is corrected because users who typed it usually retyped "receive".
- **Rewriting:** adding synonyms and variants, like "NYC" to "New York City", as OR'd terms in the query plan.
- **Segmentation and entities:** "new york times square" splits differently from "new york times".
- **Intent:** navigational, local or newsy queries trigger verticals and a stronger freshness boost.

**You:** All of it has to run in about 20–30 ms, so these are compact models with heavy caching for frequent queries.

> **Coach:** Explaining why term-partitioning fails is worth the time. Interviewers often hear "shard by term hash" and want to see whether you know about cross-shard intersection and hot terms.

## Deep dive: Ranking within the latency budget

**Interviewer:** Let's go deeper on ranking. You have 250 ms. How do you apply a heavy ML model to 50 billion documents?

**You:** You don't. You use a **cascade**, where each stage sees fewer documents and can afford to be more expensive.

| Stage | Where | Candidates | Model | Budget |
|-------|-------|------------|-------|--------|
| L0 match | each shard | all matching docs | boolean match with WAND top-k pruning | ~10 ms |
| L1 | each shard | top ~1,000 per shard | BM25 + static rank + few features, linear | ~20 ms |
| L2 | aggregator | top ~1,000 overall | gradient-boosted trees (LambdaMART) on hundreds of features | ~30 ms |
| L3 | ranker fleet | top ~50 | transformer cross-encoder on query + passage | ~40 ms |

**You:** WAND keeps an upper bound on each term's score, so a shard can skip posting-list entries that can't make the top k. L2 uses features like BM25 per field, proximity of query terms, anchor text, static rank, click signals for the query and freshness. L3 is the expensive one, a transformer reading the query and the passage together, which is where most of the recent quality gains come from. It only sees 50 documents, so it fits the budget on GPUs or FPGAs. Microsoft has published work on using FPGAs to accelerate Bing ranking, though I wouldn't assume the exact current setup.

**Interviewer:** How do you train these?

**You:** From human relevance judgments and from clicks. Clicks are biased by position, since people click result 1 more just because it's first, so we correct with position-bias models or small randomized interleaving experiments. Every model change ships through an A/B test on online metrics, like successful clicks and quick back-button returns.

**Interviewer:** And with 5,000 shards, how do you stop one slow shard ruining p99?

**You:** Three things. Each shard has several replicas, and the aggregator sends a **hedged request** to a second replica if the first hasn't answered by its p95 time. Each shard has a hard deadline, and the aggregator returns with whatever arrived, so missing 0.1% of shards loses a tiny fraction of candidates instead of delaying the page. And replicas that are consistently slow are taken out of rotation. Without these, if each shard had a 1% chance of being slow, nearly every query would hit a slow shard.

> **Coach:** The "1% slow per shard means every query is slow at 5,000 shards" argument is the core tail-at-scale insight. Say it explicitly before proposing hedging.

## Deep dive: Freshness and spam

**Interviewer:** How do you get breaking news into results in minutes?

**You:** Crawling and indexing both have to be fast for that slice of the web.

- **Crawl scheduling:** each URL has a priority from its importance and its estimated change rate, learned from how often past fetches found new content. News homepages get fetched every minute or two; a stable page once a month. Sites can also push changes: sitemaps, RSS, and the IndexNow protocol that Bing supports, where a site notifies the engine when a URL changes.
- **Politeness:** the frontier keeps one queue per host, honors robots.txt and crawl-delay, and limits concurrent connections, so priority never turns into hammering one site.
- **Tiered index:** new pages go into the fresh tier, a small in-memory index rebuilt every few minutes. Queries search all tiers and merge, and a document in several tiers uses its newest copy. Periodically the fresh content is folded into the larger tiers.

**Interviewer:** Now spam. What are people doing, and how do you catch it?

**You:** Three main families:

1. **Link spam:** link farms and paid links to inflate importance. We propagate trust from a hand-picked seed set of good sites, in the style of TrustRank, so links from a cluster nobody trusted carry little weight. Graph features like unusual densely interlinked clusters feed a classifier.
2. **Content spam:** keyword stuffing, auto-generated or scraped pages. Text classifiers catch stuffing and generated text; near-duplicate detection with SimHash catches scraped copies, and we keep the original.
3. **Cloaking:** showing the crawler different content from users. We occasionally fetch with a browser-like client and compare.

**You:** Each page gets a spam score at indexing time, used as an L1 feature and as a hard filter above a threshold. Spammers adapt, so the classifiers retrain continuously on fresh labels from reviewers and user reports.

**Interviewer:** What if a spam classifier has a bad release and drops a big legitimate site?

**You:** That's why the spam filter ships like a ranking change: through an A/B test, with alerts on sudden drops in traffic to high-importance domains. And the score is applied at query time from a separate table, so a bad model can be rolled back in minutes without re-indexing.

## Bottlenecks and trade-offs

**You:** Where it strains:

- **Query spikes:** a news event can multiply query volume. The results cache absorbs the repeated head queries, with a short TTL for news-like queries so cached results don't go stale. Beyond that, we shed load by trimming L3 depth before dropping queries.
- **Index rebuilds:** rolling a new base index across 5,000 shards is done one replica set at a time, so serving capacity never drops below what's needed.
- **Datacenter loss:** each region holds a full copy of the serving index, and DNS or anycast moves users to the next region.
- **Crawl bandwidth:** about 50 Gbps sustained, spread across regions near the sites being crawled.
- **Monitoring:** p50/p99 latency per stage, shard timeout rate, fresh-tier lag (from publish to searchable), spam-filter hit rate, and online relevance metrics.

**You:** The trade-offs: document partitioning means fanning out to every shard, in exchange for local intersection; partial results on deadline, trading a little recall for predictable latency; a tiered index, adding merge complexity for cheap freshness.

## Wrap-up

**Interviewer:** What would you do with more time?

**You:** To recap: a priority- and politeness-aware crawler feeds processing that dedups, scores spam and builds tiered indexes; serving is document-partitioned with replicated shards, hedged requests and deadlines; and ranking is a cascade from WAND through gradient-boosted trees to a transformer on the final few dozen. With more time I'd add dense vector retrieval alongside the inverted index, to catch matches with no shared words; generated answers on top of the top results, with citations; and better personalization, like location and language, as a late-stage re-ranking feature.

**Interviewer:** Good.

> **Coach:** Hybrid retrieval, combining lexical and vector search, is the natural modern extension. It slots into L0 without changing the rest of the cascade, which is why it's a good wrap-up point.

## Cheat sheet

- **Core idea:** crawl, process, tiered inverted index, query understanding, ranking cascade.
- **Numbers:** 50B docs, ~500 TB index, ~5,000 shards; 50k QPS means each shard sees every query; ~60k crawled pages/sec.
- **Partition by document, not term:** intersections stay local; no super-hot "the" shard.
- **Ranking cascade:** WAND, then BM25 + static, then LambdaMART, then a transformer on top ~50.
- **Tail latency:** replicas, hedged requests, per-shard deadlines and partial results.
- **Freshness:** priority by importance × change rate, IndexNow and sitemaps, and a minutes-old fresh tier merged at query time.
- **Spam:** trust propagation for links, classifiers for content, SimHash for duplicates, compare fetches for cloaking.
- **Trap:** running one expensive model over every match, or waiting for all 5,000 shards.
