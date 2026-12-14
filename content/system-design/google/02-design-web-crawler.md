---
title: Design a Web Crawler
summary: Fetch billions of web pages a month for a search index while staying polite to every host, skipping duplicates and escaping crawler traps.
level: Medium
topics: [Web crawling, Message queues, Rate limiting, Bloom filters, Deduplication]
---

## Clarify requirements

**Interviewer:** Design a web crawler. It starts from some seed URLs and discovers and downloads pages across the web.

**You:** What's it for? Feeding a search index, archiving, or something targeted like price monitoring?

**Interviewer:** Feeding a general web search index.

**You:** Then breadth and freshness both matter. How many pages a month, and do we also recrawl pages we've already seen?

**Interviewer:** About 10 billion fetches a month, and yes, that includes recrawls. Important pages should be refreshed often.

**You:** Content types: just HTML, or also PDFs, images, and pages that need JavaScript rendering?

**Interviewer:** HTML only for now. No JavaScript rendering.

**You:** Politeness: is there a target rate per host, and must we honor robots.txt strictly?

**Interviewer:** Strictly honor robots.txt, including crawl-delay. Default to no more than one request per second per host unless the site is known to handle more.

**You:** And what happens with what we fetch? Do we store raw pages for the indexer, and how long?

**Interviewer:** Store the latest copy of each page for the indexing pipeline. Old versions aren't needed.

**You:** Let me summarize.

- **Functional:** start from seeds; fetch HTML; extract and normalize links; add new URLs to a prioritized frontier; skip URLs and content we've already seen; recrawl based on importance and change rate; store the latest copy of each page.
- **Non-functional:** ~10B fetches a month; strict robots.txt and per-host rate limits; resistant to crawler traps; scales horizontally; tolerant of node failure without re-crawling everything; the URL-seen check can be approximate as long as it never causes us to skip an important page.

**Interviewer:** Yes.

> **Coach:** Asking about the purpose first is what lets you justify priority scheduling later. A search crawler wants important and fresh pages first; an archive crawler wants completeness. The frontier design is different for each.

## Estimate scale

**You:** Let me do the math.

| Quantity | Working | Result |
|----------|---------|--------|
| Fetch rate | 10B ÷ 2.6M s | ~4k pages / sec avg; design for 10k peak |
| Bandwidth | 4k × ~100 KB avg page | ~400 MB/s ≈ 3.2 Gbps |
| Raw storage per month | 10B × 100 KB | ~1 PB raw, ~250 TB compressed |
| Known URLs | assume ~50B in the URL-seen set | |
| URL-seen Bloom filter | 50B × ~10 bits (1% false positive) | ~60 GB |
| Hosts | ~100M+ distinct hosts | |

**You:** What this tells me: throughput isn't the hard part. If one fetcher machine runs ~1,000 concurrent connections and averages ~1 s per fetch, it does ~1,000 pages a second, so 10–20 machines handle the fetching. The hard parts are scheduling 4k fetches a second across 100 million hosts without ever exceeding one request per second on any host, and keeping the dedup structures fast at tens of billions of entries.

**Interviewer:** Why only 10–20 machines? That sounds small.

**You:** For fetching, yes; fetching is I/O-bound and async. I'd still run more, maybe 50–100 nodes, because parsing, link extraction and DNS also take CPU, and I want headroom to lose nodes. The point is that we scale by sharding hosts, not by adding fetch threads to one box.

## API design

**You:** This is an internal system, so the interfaces are between components.

```text
Frontier.Enqueue(urls[] { url, priority, discoveredFrom })   // batched
Frontier.Lease(workerId, n) -> [ { url, leaseId, leaseUntil } ]
Frontier.Complete(leaseId, { status, contentHash, nextCrawlAt })

Dedup.CheckAndAddUrls(urlHashes[]) -> [ isNew ]
Robots.Get(host) -> { rules, crawlDelay, fetchedAt }

POST /admin/seeds   { "urls": [...] }         // operators
```

**You:** `Lease` rather than `Dequeue`: if a worker dies holding URLs, the lease expires and they go back into the frontier. Enqueue and dedup calls are batched because links arrive dozens per page.

## Data model

**You:** Four stores.

```text
url_state (RocksDB per shard, key = hash(normalized URL))
  { url, host, priority, lastFetchAt, lastStatus, contentHash,
    changeRateEstimate, nextCrawlAt, depthFromSeed }

frontier queues (in memory + append-only log on local disk)
host_state  { host, nextAllowedAt, crawlDelay, robotsRules, errorCount }
page_store  (object store / Bigtable-style, key = reversed URL)
  { latest HTML, headers, fetchTime, contentHash }
```

**You:** Everything is sharded by **host**, hashed to a crawler node. That's the key decision: one node owns all of a host's URLs, its robots rules and its rate limit, so politeness is enforced locally with no distributed locks. The page store is keyed by reversed URL, `com.example.www/path`, so the indexer can scan a site's pages together.

## High-level design

**You:** Here's the overall shape. Each crawler node runs the full loop for the hosts it owns.

```text
 seeds / sitemaps
       |
       v
 +-----------+   lease   +------------+  resolve  +--------------+
 |  URL      |---------->| Fetcher    |---------->| DNS cache    |
 |  frontier |           | (async IO) |           | (per node)   |
 +-----+-----+           +-----+------+           +--------------+
       ^                       | HTML
       |                       v
       |                 +------------+  content hash  +-------------+
       |                 | Parser /   |--------------->| content     |
       |                 | link       |                | dedup       |
       |                 | extractor  |---> page store +-------------+
       |                 +-----+------+
       |                       | links (normalized)
       |                       v
       |   new URLs      +------------+   route to owning node by host
       +-----------------| URL-seen   |<--------------------------------
                         | filter     |---------------------------------->
                         +------------+
```

**You:** **Fetch loop:** the frontier hands a worker a URL whose host is allowed to be fetched now. The fetcher checks robots rules from host state, resolves DNS through a local cache, and downloads with a timeout of ~10 s and a size cap of a few MB. Then it updates `nextAllowedAt` for the host.

**You:** **Process loop:** the parser computes a content fingerprint, writes the page to the page store unless it's a duplicate, and extracts links. Links are normalized, such as lowercasing the host, dropping fragments, sorting query params and stripping session IDs. Each one is hashed to its owning node by host, batched, and sent there. The owner checks the URL-seen filter, and genuinely new URLs enter its frontier with a priority.

**Interviewer:** Why is DNS its own component? It's just a lookup.

**You:** At 4k fetches a second, using the OS resolver's blocking calls makes DNS the bottleneck; the Mercator crawler paper reported exactly that. Each node runs an async resolver with its own cache, honoring TTLs with a floor of a few minutes. Because nodes own hosts, a host's DNS entry is cached on exactly one node, so the hit rate is high.

> **Coach:** Sharding by host is the decision that makes the rest of the design simple. Say it early and refer back to it: politeness, robots caching and DNS caching all become local problems.

## Deep dive: URL frontier and politeness

**Interviewer:** Let's go deeper on the frontier. How do you combine priority with politeness?

**You:** Those two pull against each other. A single priority queue would hand out the top 1,000 URLs, and if 800 are from Wikipedia we'd hammer one host. So I'd use the two-layer design from Mercator.

- **Front queues (priority):** ~10 FIFO queues, one per priority band. Priority comes from estimated importance, such as PageRank from the last index build and inbound link count, plus how overdue a recrawl is. A selector picks from higher bands more often, with weighted random selection so low bands don't starve.
- **Back queues (politeness):** one FIFO queue per host currently active on this node. Each back queue holds only that host's URLs.
- **Ready heap:** a min-heap of `(nextAllowedAt, host)`. A worker pops the host whose time has come, takes one URL from its back queue, and pushes the host back with `nextAllowedAt = now + max(crawlDelay, k × lastFetchDuration)`.

**You:** When a back queue empties, the node refills it from the front queues. The "k × last fetch time" rule, with k around 10, means a slow server automatically gets crawled more gently.

**Interviewer:** What does a node do with its frontier when it crashes?

**You:** Front and back queues live in memory with an append-only log on local disk, checkpointed every minute or so. On restart, it replays the log. If the disk is lost too, the frontier is rebuilt from `url_state`: anything with `nextCrawlAt` in the past is due. We might fetch some URLs twice, which is harmless. Leased URLs that weren't completed expire and are re-queued. Host ownership moves via consistent hashing, so if a node is gone for good, its hosts spread across the others and only about 1/N of hosts move.

**Interviewer:** How do you decide when to recrawl?

**You:** Per URL, I keep a change-rate estimate. Each fetch compares the content hash with the previous one. If it changed, shorten the interval, for example by half; if it didn't, lengthen it by about 1.5×, bounded between an hour and a few months, then scale by importance. A news homepage converges to minutes; a static page drifts to months. Sitemaps with `lastmod` and HTTP `ETag`/`If-Modified-Since` cut the cost further: a `304 Not Modified` costs almost no bandwidth.

## Deep dive: Dedup and crawler traps

**Interviewer:** How do you avoid fetching the same thing twice, and how do you avoid infinite spaces?

**You:** Three kinds of duplicate, each with its own mechanism.

| What | Mechanism | Cost |
|------|-----------|------|
| Same URL, different spelling | normalization before hashing | CPU only |
| Same URL seen before | Bloom filter in RAM, then exact check in RocksDB | ~60 GB RAM total, sharded |
| Same content at different URLs | exact: SHA-256 of normalized text; near: 64-bit SimHash | lookup per page |

**You:** For URL-seen, the Bloom filter answers "definitely new" for most links without touching disk. If it says "maybe seen", we check the exact `url_state` store. So a false positive costs a disk read, not a skipped page. That matters because the requirement was never to miss an important page. Most extracted links are already known, so plenty of checks still reach RocksDB, but at ~200k links a second over 50+ nodes that's a few thousand point reads per node, which its block cache handles easily.

**You:** For near-duplicates, such as the same article with a different ad block, SimHash gives similar documents fingerprints that differ in only a few bits. Two pages within a Hamming distance of 3 out of 64 bits are treated as duplicates. To find matches quickly, we split the fingerprint into blocks and index each block in a table, so a lookup only compares against fingerprints that share at least one block exactly. A duplicate is still recorded, so its links count, but we don't store or index it again.

**Interviewer:** And traps? Say a calendar with a "next month" link that goes on forever.

**You:** Traps are any URL space that generates unbounded unique URLs. Defenses, from cheapest to smartest:

1. **Hard limits:** URL length under ~2,000 characters, path depth under ~15, and a cap on query parameters.
2. **Pattern detection:** repeated path segments, like `/a/b/a/b/a/b`, and session-ID-like params get stripped or the URL rejected.
3. **Per-host budget:** each host gets a crawl budget per cycle proportional to its importance. A low-value host that produces a million new URLs runs out of budget, so the calendar stops at a few hundred pages.
4. **Low-yield detection:** if the last N pages from a URL pattern were all near-duplicates or yielded only links that match the same pattern, we de-prioritize that pattern for the host.

**Interviewer:** Couldn't the per-host budget starve a big legitimate site?

**You:** The budget scales with the host's importance and the observed rate of new, non-duplicate content. Wikipedia earns a huge budget because most of its pages are unique and well linked. It's adaptive, not a fixed cap.

> **Coach:** "False positive costs a disk read, not a missed page" is the line to remember. A bare Bloom filter silently drops URLs, and interviewers like to probe whether you know that.

## Bottlenecks and trade-offs

**You:** Where it strains:

- **Hot hosts:** a giant host's URLs all live on one node. That's fine for politeness, since we only fetch it at a few requests a second anyway, but its back queue can grow huge, so back queues spill to disk past a size limit.
- **DNS and robots:** both cached per node; robots.txt cached for ~24 h. If robots.txt returns 5xx, we treat the whole host as disallowed until it's retried, which is the cautious reading of the standard.
- **Link routing traffic:** every page yields ~50 links, so ~200k link messages a second cross nodes. Batching by destination node every second makes this a few thousand RPCs.
- **10× spike:** more discovered URLs don't raise fetch load, because the frontier is the throttle. It just grows, and the disk-backed queues absorb it.
- **Monitoring:** fetches per second, error rate by status code, per-host 429/503 responses (which should trigger automatic backoff), frontier size, duplicate ratio and age of the most overdue important page.

**You:** The trade-offs: host-sharding gives up perfect global priority ordering for coordination-free politeness; a crash may cause duplicate fetches; near-duplicate detection occasionally merges pages that differ meaningfully, which we accept for the bandwidth saving.

## Wrap-up

**Interviewer:** What would you add?

**You:** To recap: nodes own hosts by consistent hashing, each running a Mercator-style frontier with priority front queues and per-host back queues, async fetchers with local DNS and robots caches, and a dedup layer of URL normalization, a Bloom filter backed by an exact store, and SimHash for content. Traps are contained by limits, pattern checks and adaptive per-host budgets. Next I'd add a separate rendering tier with headless browsers for JavaScript-heavy pages, run only on hosts where plain HTML yields little. I'd also add geo-distributed fetchers so far-away hosts are crawled from nearby, and a learned model to predict change rate from page features for brand-new URLs.

**Interviewer:** Good.

## Cheat sheet

- **Core idea:** shard everything by host; each node runs its own frontier, politeness, DNS and robots cache.
- **Numbers:** 10B fetches a month ≈ 4k/sec; ~3 Gbps; ~1 PB raw a month; Bloom filter at 10 bits per URL ≈ 60 GB for 50B URLs.
- **Frontier:** priority front queues, per-host back queues, a heap keyed by next-allowed time; wait about 10× the last fetch time.
- **Dedup:** normalize URLs; Bloom filter, then exact check; exact hash plus 64-bit SimHash (Hamming ≤ 3) for content.
- **Traps:** length and depth limits, repeated-segment detection, adaptive per-host budgets, low-yield detection.
- **Recrawl:** per-URL change-rate estimate, plus conditional GET (304s are nearly free).
- **Trap:** a bare Bloom filter as the only URL-seen check, which silently drops pages on false positives.
