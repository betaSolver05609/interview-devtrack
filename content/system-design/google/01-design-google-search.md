---
title: Design Google Search / Web Search Engine
summary: Crawl, index and rank tens of billions of web pages, then answer 100k+ queries a second in under 200 ms while keeping the index fresh.
level: Hard
topics: [Search indexing, Sharding, Web crawling, ML serving, Caching]
---

## Clarify requirements

**Interviewer:** Let's design a web search engine like Google Search. A user types a query and gets back the most relevant web pages.

**You:** That's a big surface, so let me scope it. Do you want the whole pipeline, meaning crawl, index, rank and serve, or should I focus on one part?

**Interviewer:** Cover the whole pipeline at a high level, but I care most about serving and ranking.

**You:** What does a result page contain? Ten links with titles and snippets, or also images, ads, knowledge panels and so on?

**Interviewer:** Ten organic results with title, URL and snippet. Ignore ads and the other verticals.

**You:** How big is the index, and how many queries do we serve?

**Interviewer:** Assume the crawler knows about trillions of URLs, but we index around 50 billion pages. Around 8 billion searches a day.

**You:** What's the latency target, and is that server-side?

**Interviewer:** p99 under 200 ms server-side.

**You:** How fresh must results be? If a big news story breaks, should it be searchable in minutes, or is daily OK?

**Interviewer:** News and fast-changing sites within minutes. The long tail of the web can be days or weeks behind.

**You:** Last one: do we personalize, or is it the same results for everyone given a query, language and location?

**Interviewer:** Language and coarse location only. No per-user personalization.

**You:** Then here's the scope.

- **Functional:** crawl the web and pick which pages to index; build an inverted index; parse queries (tokenize, spell-correct, expand synonyms); return the top 10 results with snippets, ranked by relevance and quality.
- **Non-functional:** p99 under 200 ms; ~100k QPS average and twice that at peak; serving highly available, so a degraded answer beats an error; index freshness of minutes for news and days for the long tail; indexing can be eventually consistent.

**Interviewer:** Good.

> **Coach:** The freshness question earns its place: it's what forces a two-tier index later. Without it you'd design one big batch-built index and have no answer when the interviewer asks about breaking news.

## Estimate scale

**You:** Let me size serving and storage.

| Quantity | Working | Result |
|----------|---------|--------|
| Query QPS | 8B / day ÷ 86,400 s | ~100k / sec avg, ~200k peak |
| Extracted text | 50B pages × ~10 KB after stripping HTML | ~500 TB |
| Inverted index | ~30% of text size after compression | ~150 TB |
| Doc store (for snippets) | text compressed ~3× | ~170 TB |
| Shards | 50B docs ÷ ~50M docs per shard | ~1,000 shards |

**You:** The number that shapes the design is the fan-out. If every query must touch all 1,000 shards, then 200k peak QPS becomes 200 million shard lookups a second. If a leaf server handles a couple of thousand lookups a second, that's on the order of 100 replicas per shard and around 100k machines just for leaves. So I need two things: a results cache to cut queries before fan-out, and index tiering so most queries only touch a small, high-quality slice.

**Interviewer:** How much does a cache help for search? Queries are long-tail.

**You:** Less than for most products, but still a lot. Published studies of search logs show a large share of queries repeat within hours, so a results cache keyed by normalized query, language and region typically hits in the 30–50% range. Even 30% removes 60 million shard lookups a second at peak.

## API design

**You:** One public endpoint and a few internal RPCs.

```text
GET /search?q=best+pizza+nyc&start=0&hl=en&gl=us
  200 -> { "results": [ { "url", "title", "snippet" } ],
           "spellCorrection": "...", "estimatedTotal": 120000000 }

rpc LeafSearch(ParsedQuery q, int k=1000, Deadline d)
  -> [ { docId, score, features } ]          // per shard, top k

rpc GetSnippets(docIds[], ParsedQuery q)
  -> [ { docId, url, title, snippet } ]

rpc SubmitUrl(url)                            // sitemaps, site owners
```

**You:** `LeafSearch` carries a deadline so a slow shard can give up rather than hold the whole query. `start` is fine for pagination here, because almost nobody goes past page two.

## Data model

**You:** Three stores, each matched to its access pattern.

```text
URL table (Bigtable-style, row key = reversed host + path)
  com.example.www/news/1 -> { fetch status, last crawled, content hash,
                              outlinks, change-rate estimate }

Inverted index shard (immutable files, mostly in RAM / SSD)
  term -> posting list [ docId (delta + varint), tf, positions ]

Doc store shard (keyed by docId)
  docId -> { url, title, compressed text, static rank, language }
```

**You:** The URL table is a wide, sparse table with huge write volume from the crawler, which is the workload Bigtable was published for; reversing the host groups a site's pages together for per-site scans. The index is immutable segment files built offline and loaded onto leaves, because a read-only structure is far easier to compress and serve. I partition both the index and the doc store by **docId**, so a shard holds the complete posting lists for its 50 million documents.

## High-level design

**You:** Here's the overall shape.

```text
 user --> frontend --> results cache --(miss)--> query parser
                                                    |
                                                    v
                                             +-------------+
                                             | root mixer  |
                                             +------+------+
                                    +---------------+------------+
                                    v               v            v
                              +----------+   +----------+  +----------+
                              | mid-level|   | mid-level|  | realtime |
                              | agg      |   | agg      |  | tier     |
                              +----+-----+   +----+-----+  +----+-----+
                                   v              v             ^
                            leaf shards 1..500  leaf 501..1000  | fresh docs
                                   ^ base segments (days)       | (minutes)
                                   |                            |
 crawler --> URL table --> indexing pipeline -------------------+
       ^                        |
       +---- scheduler <--------+--> link graph --> PageRank job
```

**You:** **Query path:** the frontend normalizes the query and checks the results cache. On a miss, the query parser tokenizes, fixes spelling from a model trained on query logs, and adds synonyms. The root mixer sends it to mid-level aggregators, each fanning out to a few dozen leaf shards. Each leaf intersects posting lists for its documents, scores candidates cheaply, and returns its top few hundred with features. Aggregators merge, the root runs the expensive ML ranker on the top ~1,000, then fetches snippets for the final 10 from the doc servers.

**You:** **Indexing path:** crawlers fetch pages and write to the URL table. The indexing pipeline parses, dedupes near-identical pages, extracts text and links, and builds new index segments. Links feed an offline link graph used for PageRank and anchor text, which is one of the strongest relevance signals.

**Interviewer:** Why the mid-level aggregator? Why not have the root call 1,000 leaves directly?

**You:** Fan-in. One process merging 1,000 responses within a few milliseconds runs into network incast and CPU limits. A two-level tree means the root merges ~20 responses, each aggregator merges ~50. It also lets me place aggregators in the same rack as their leaves.

> **Coach:** The fan-out arithmetic from the estimate should drive the diagram. Interviewers notice when the tree of aggregators appears because of a number you computed, not because it's what search diagrams usually look like.

## Deep dive: Index partitioning and tail latency

**Interviewer:** Why shard by document and not by term? Sharding by term means a query only touches the shards for its terms.

**You:** Let me compare them.

| | Document-partitioned | Term-partitioned |
|--|--|--|
| Query fan-out | every shard | only shards holding the query's terms |
| Intersecting "pizza" AND "nyc" | local on each shard | ship long posting lists between machines |
| Load balance | even, since docs are spread randomly | hot terms like "news" overload one shard |
| Adding a document | touches one shard | touches every term's shard |
| Shard failure | lose ~0.1% of docs, still answer | lose whole terms, query broken |

**You:** Term partitioning looks cheaper on paper, but a common term's posting list is billions of entries, and intersecting it across machines is far more network than a broadcast. Document partitioning keeps every operation local and degrades gracefully, which is why large engines use it. I'd pay for the broadcast with replication, caching and tiering.

**Interviewer:** With a fan-out of 1,000, one slow machine makes every query slow. How do you hit p99?

**You:** That's the core problem: if each leaf has a 1% chance of being slow, nearly every query hits a slow one. Four mechanisms:

1. **Hedged requests.** The aggregator sends to one replica, and if it hasn't answered by that shard's p95, sends to a second replica and takes whichever answers first. This costs a few percent extra load and cuts the tail sharply. Google published this technique in "The Tail at Scale".
2. **Deadlines and partial results.** Each leaf gets a budget of ~60 ms. If a shard misses it, the aggregator returns without it. Losing 0.1% of the corpus for one query is invisible to users; a timeout is not.
3. **Tiering.** Shards are split into a top tier of the ~10–20% highest-quality documents and a lower tier. Most queries get 10 good results from the top tier alone. We only query the lower tier when the top tier returns too few matches, for example rare queries.
4. **Early termination in the leaf.** Posting lists are ordered by static rank, and the leaf uses a top-k algorithm like WAND, which skips documents that can't beat the current k-th best score. A leaf rarely scans a whole posting list.

**Interviewer:** What if a whole leaf rack goes down?

**You:** Replicas of each shard are spread across racks and across at least two data centers, and the load balancer routes a query to a whole data center. Losing a rack drops a few replicas of many shards; the survivors absorb the load. If a whole cluster fails, the frontend routes queries to another region at the cost of 30–80 ms more latency, which still fits in 200 ms for most users.

> **Coach:** "Return partial results" is the senior answer. Candidates often insist on complete answers, but a search engine trades completeness for latency deliberately, and saying so shows you understand the product.

## Deep dive: Ranking

**Interviewer:** How do you rank? Walk me through it.

**You:** Ranking is a funnel, because the expensive models can only afford to look at a few thousand documents.

| Stage | Where | Candidates | Signals |
|-------|-------|------------|---------|
| Retrieval | leaf | millions → ~500 per shard | term match (BM25), static rank, title/anchor hits |
| First-pass score | aggregator | ~10k → ~1,000 | above plus proximity and freshness |
| ML ranker | root | ~1,000 → 10 | hundreds of features: click-derived signals, query-doc embeddings, spam, page quality |

**You:** **Static rank** is computed offline per document: PageRank from the link graph, a spam score, and page quality signals. PageRank is a power iteration over the link graph: each page's score is 0.15 plus 0.85 times the sum of its in-linkers' scores divided by their out-degree. On a graph with hundreds of billions of edges it's a batch job, for example in MapReduce or a graph-processing framework, converging in ~50 iterations. It runs every few days and the result is baked into the index, so serving pays nothing for it.

**You:** The **ML ranker** is a learning-to-rank model, gradient-boosted trees or a neural model, trained on human relevance ratings plus click logs. It runs at the root on ~1,000 candidates, so even at 1 µs per doc per feature group it fits in ~10 ms. I'd serve it on dedicated ranking servers so a model change doesn't require redeploying leaves.

**Interviewer:** PageRank can be gamed with link farms. What then?

**You:** True; raw PageRank is easy to inflate with thousands of pages linking to each other. Defenses: compute a trust-propagated variant seeded from known-good sites, so farms with no good inbound links get little score; train spam classifiers on link patterns and content; and down-weight links from the same host or IP block. PageRank today is one feature among hundreds, so manipulating it alone moves little.

## Deep dive: Freshness

**Interviewer:** You said news in minutes. A batch-built index of 50 billion docs can't rebuild in minutes.

**You:** Right, so I'd split the index into tiers by update rate.

- **Base index:** the bulk of the corpus, rebuilt or re-merged in the background over days. Immutable segments, heavily compressed.
- **Realtime tier:** a small index, tens of millions of docs, for pages crawled in the last day or so. A streaming pipeline parses a fetched page and makes it searchable in seconds to minutes, with in-memory segments that are merged every few minutes.

**You:** The root queries both tiers in parallel and merges. When the base index catches up, those docs are dropped from the realtime tier. A changed page gets a new version in the realtime tier, and the base tier's copy is hidden by a tombstone in a small deleted-docs bitmap that each leaf checks. Google publicly described moving from batch MapReduce indexing to incremental processing with Percolator, the Caffeine update, for exactly this reason.

**You:** The crawl side matters just as much. The scheduler estimates each URL's change rate from past fetches and its importance, then recrawls in proportion: a news homepage every few minutes, a static docs page every few weeks. Sitemaps and ping APIs let publishers tell us directly. The crawler respects robots.txt and per-host rate limits, which caps how fresh we can be for any one site.

## Bottlenecks and trade-offs

**You:** Here's where it strains.

- **Fan-out cost:** handled with the results cache, tiering and two-level aggregation. A 10× spike, for example a world event, is mostly repeat queries, so the cache absorbs much of it. Beyond that we shed load by skipping the lower tier.
- **Hot queries:** a breaking story makes one query hugely popular, but it should also change fast. I'd cache with a short TTL of ~1 minute for news-like queries and longer for stable ones.
- **Index build:** rebuilding 150 TB of postings is a large batch job. We roll new segments out shard by shard, with a canary on a few percent of traffic to catch quality regressions.
- **Monitoring:** p50/p99 per stage, the fraction of queries with missing shards, cache hit rate, index freshness lag per tier, and offline quality metrics from rater evaluations on a fixed query set.

**You:** The trade-offs I made deliberately: document partitioning, accepting full fan-out for simple local work and graceful failure; partial results over timeouts; a two-tier index, which adds merge logic in exchange for minute-level freshness; and expensive ranking only on the top ~1,000.

## Wrap-up

**Interviewer:** What would you do with more time?

**You:** To recap: a crawler feeding a Bigtable-style URL table, an indexing pipeline building document-partitioned, compressed shards in a base tier plus a realtime tier, and a serving tree of root, aggregators and leaves with hedged requests, deadlines and a results cache. Ranking is a funnel from cheap per-shard retrieval to an ML ranker on the top thousand. Next I'd add semantic retrieval with dense embeddings and an approximate nearest-neighbor index alongside the inverted index, since keyword matching misses paraphrased queries. I'd also add query-dependent caching of posting-list intersections, and an experiment framework so every ranking change ships behind an A/B test.

**Interviewer:** OK, that's time.

> **Coach:** Embedding retrieval is a strong extension because it shows you know where keyword search falls short, and it slots into the same funnel as one more candidate source.

## Cheat sheet

- **Core idea:** document-partitioned inverted index, served by a fan-out tree (root, aggregators, leaves), with ranking as a funnel.
- **Numbers:** ~100k QPS avg, 200k peak; 50B docs; ~150 TB index; ~1,000 shards, so every uncached query hits about 1,000 leaves.
- **Why doc-partitioning:** local intersections, even load, graceful loss of a shard; term-partitioning ships huge posting lists and breaks on hot terms.
- **Tail latency:** hedged requests, per-leaf deadlines, partial results, tiering, early termination with WAND.
- **Ranking:** static rank (PageRank, spam, quality) offline; BM25-style retrieval at leaves; ML ranker on top ~1,000 at the root.
- **Freshness:** base index rebuilt over days, plus a realtime tier for minutes; crawl rate per URL follows its change rate.
- **Trap:** claiming term-sharding "balances load" or that ranking runs an ML model over millions of docs per query.
