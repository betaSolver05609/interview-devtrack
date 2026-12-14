---
title: Design a Web Crawler
summary: Crawl a billion pages a month for a search index while staying polite to every website, skipping duplicates, and spreading the work across many machines.
level: Easy
topics: [URL frontier, Politeness, Deduplication, Bloom filters, Distributed scheduling]
---

## Clarify requirements

**Interviewer:** Design a web crawler. Start from some seed URLs, download pages, follow links, and keep going.

**You:** OK. What's the crawl for? A search engine index, an archive, or a targeted scrape of specific sites? That changes what we store and how often we revisit.

**Interviewer:** A general web search index.

**You:** Then we need fresh content, and we revisit pages. How many pages, and how often should we recrawl?

**Interviewer:** About 1 billion pages a month. Popular, frequently changing pages should be recrawled within a day; most pages monthly.

**You:** Content types: HTML only, or images, PDFs, and pages that need JavaScript to render?

**Interviewer:** HTML only for now. Treat JavaScript rendering as out of scope.

**You:** Politeness: do we follow `robots.txt` and crawl-delay strictly? And is there a default per-site rate if a site doesn't say?

**Interviewer:** Yes, strictly. You decide the default.

**You:** I'd say at most one request per second per host by default, and slower if the site responds slowly. Last question: should we detect duplicate content, like the same article at ten URLs, or only duplicate URLs?

**Interviewer:** Both. Exact and near-duplicate content shouldn't be indexed twice.

**You:** Here's my summary.

- **Functional:** start from seeds; fetch HTML, extract links, add new URLs; obey `robots.txt` and crawl-delay; never fetch the same URL twice in a crawl cycle; detect exact and near-duplicate content; recrawl pages on a schedule based on how often they change; store raw pages for the indexer.
- **Non-functional:** 1B pages/month; at most 1 req/sec per host by default; robust to crawler traps and malicious pages; fault-tolerant, so a node crash doesn't lose the frontier; horizontally scalable.

**Interviewer:** Yes.

> **Coach:** Asking about politeness early is important. It's the constraint that shapes the frontier design. A crawler that's fast but hammers sites gets blocked, and interviewers want to see you treat that as a requirement, not an afterthought.

## Estimate scale

**You:** Let me run the numbers.

| Quantity | Working | Result |
|----------|---------|--------|
| Fetch rate | 1B ÷ 2.6M seconds | ~400 pages / sec avg, plan for ~1,000 peak |
| Bandwidth | 1,000 × ~100 KB average page | ~100 MB/s, ~0.8 Gbps |
| Storage | 1B × 100 KB, compressed ~4× | ~25 TB / month |
| Links seen | 1B × ~50 links per page | ~50B / month, ~20k / sec dedup checks |
| Concurrent hosts | at 1 req/sec/host, 1,000 pages/sec | ≥ 1,000 hosts being crawled at any moment |

**You:** A few things stand out. Bandwidth and parsing are modest: a handful of machines with async I/O can each hold thousands of open connections. The dedup check rate, about 20k a second against billions of known URLs, is the heavier data problem. And the politeness math says we must always have at least a thousand different hosts in flight. So the frontier has to interleave hosts well, rather than draining one site's queue. That's the real design challenge.

## API design

**You:** The crawler is mostly an internal pipeline, but it has a small control API.

```text
POST /v1/seeds          { "urls": ["https://example.com/", ...],
                          "priority": "high" }               -> 202
GET  /v1/hosts/{host}   -> { "robots": {...}, "crawlDelaySec": 1,
                             "queued": 1200, "lastFetch": "...",
                             "errorRate": 0.02 }
PUT  /v1/hosts/{host}/policy  { "maxRps": 0.2 }  (manual override)

Output to the indexer: a stream of
  { url, finalUrl, status, fetchedAt, contentHash, simhash,
    blobKey, outLinks: [...] }
```

**You:** The host policy override matters in practice: when a site owner complains, operators need a way to slow or block us immediately.

## Data model

**You:** Four stores, each matched to its access pattern.

```text
url_state (RocksDB/Cassandra, keyed by hash(normalized URL))
  url, host, lastFetched, lastChanged, changeRate, nextFetchAt,
  status, contentHash, simhash, depth

host_state (in memory on the owning crawler node, checkpointed)
  host, robotsRules, robotsFetchedAt, crawlDelay, nextAllowedAt,
  avgResponseMs, errorCount

frontier (on-disk queues per crawler node; see deep dive)
pages (object storage, e.g. S3): compressed WARC files, ~1 GB each
```

**You:** `url_state` is a huge key-value lookup, about 10 billion URLs including ones we've seen but not fetched, so it's a key-value store, not SQL. Raw pages are write-once blobs read in bulk by the indexer, so they go to object storage in large WARC files rather than one object per page. The partition key for everything is the **host**, for a reason I'll explain in the scheduling part.

## High-level design

**You:** Here's the overall shape, per crawler node. There are about 20 of these.

```text
 seeds + recrawl scheduler
        |
        v
 +----------------+  owns hosts where hash(host) maps to this node
 | URL frontier   |<----------------------------------------+
 | (priority +    |                                         |
 |  per-host qs)  |                                         |
 +-------+--------+                                         |
         | URL whose host is allowed now                    |
         v                                                  |
 +----------------+    +--------------+                     |
 | fetchers       |--->| DNS cache    |                     |
 | (async HTTP,   |    +--------------+                     |
 |  robots check) |                                         |
 +-------+--------+                                         |
         | HTML                                             |
         v                                                  |
 +----------------+  content   +--------------+             |
 | parser +       |--dedup---->| object store |             |
 | link extractor |            | (WARC)       |-->indexer   |
 +-------+--------+            +--------------+             |
         | new URLs: normalize, filter, URL-seen check      |
         +--> route by hash(host) to owning node -----------+
```

**You:** **The fetch loop:** the frontier hands a fetcher a URL whose host is allowed to be hit now. The fetcher resolves DNS from a local cache, checks the host's cached `robots.txt` rules, and fetches with a 10-second timeout and a 10 MB size cap. The parser computes content hashes, writes the page to the current WARC file, and extracts links.

**You:** **The discovery loop:** each extracted link is normalized: lowercase the host, strip the fragment, sort query parameters, drop tracking parameters like `utm_*`, resolve relative paths. Then it's filtered for depth and URL length, checked against the URL-seen filter, and sent to the node that owns its host. That node adds it to its frontier.

**Interviewer:** Why does DNS get its own cache?

**You:** At 1,000 fetches a second, DNS can be a surprising bottleneck. Public resolvers add 10–100 ms each and may rate-limit us. Since we revisit the same hosts constantly, a local caching resolver on each node, honoring TTLs, removes nearly all of that latency.

## Deep dive: URL frontier and politeness

**Interviewer:** Let's go deeper on the frontier. How do you decide what to fetch next while staying polite?

**You:** A single FIFO queue fails both ways: it's not prioritized, and a page with 500 links to the same site fills the queue with that host, so fetchers either hammer it or sit idle waiting for its delay. I'd use the two-stage design from the Mercator crawler.

1. **Front queues for priority.** About 10 queues, one per priority level. Priority comes from page importance (a PageRank-like score or inbound link count) and freshness: how overdue the page is for its recrawl.
2. **Back queues for politeness.** One queue per host, and each node has a few thousand active. A host's queue only contains that host's URLs.
3. **A min-heap keyed by `nextAllowedAt`**, one entry per back queue. A fetcher pops the heap's top. If that host's time has come, it takes the head URL, fetches, and pushes the host back with `nextAllowedAt = now + delay`.
4. When a back queue empties, it's refilled from the front queues, choosing higher-priority queues more often, so important URLs flow through without starving the rest.

**You:** The **delay** per host is the maximum of the `robots.txt` crawl-delay, our 1-second default, and about 10 times the host's last response time. So if a small site starts taking 2 seconds to respond, we automatically slow to one request every 20 seconds. On 429 or 503 responses we back off exponentially and respect `Retry-After`.

**You:** `robots.txt` is fetched once per host and cached for 24 hours. If it returns 5xx, we treat the whole site as disallowed until it recovers; if it's 404, everything is allowed. Both are standard conventions.

**Interviewer:** The frontier holds billions of URLs. Does it fit in memory?

**You:** No. Each node's frontier is about 500 million URLs, roughly 50 GB. So queues live on disk, in RocksDB or append-only files, with only the heads of active back queues, a few hundred URLs each, buffered in memory. Reads and writes are sequential per queue, which disks handle well.

> **Coach:** The front-queue/back-queue split with a heap of next-allowed times is the answer interviewers hope for. It solves priority and politeness at the same time, and you can explain it in under a minute.

## Deep dive: Deduplication and traps

**Interviewer:** How do you know a URL has been seen, at 20k checks a second against billions?

**You:** Options:

| Approach | Memory for 10B URLs | Trade-off |
|----------|---------------------|-----------|
| Exact set of 8-byte URL hashes | ~80 GB, plus overhead | accurate but large |
| Bloom filter, 1% false positives | ~12 GB (about 10 bits per URL) | small, but skips ~1% of new URLs |
| Bloom filter in front of `url_state` | ~12 GB plus disk lookups | accurate, few disk reads |

**You:** I'd use the third, with one more layer in front. Because URLs are partitioned by host, each of 20 nodes checks only its own 500 million URLs.

1. **An in-memory LRU of recently seen URLs,** a few million entries. Most links on a page are navigation links to the same site, repeated on every page, so this catches the bulk of checks.
2. **A Bloom filter,** about 600 MB per node. "Not seen" is definite, so a genuinely new URL is added with no disk read.
3. **`url_state` on disk,** only for "maybe seen" answers that missed the LRU. This confirms them, so we never silently lose 1% of the web to false positives.

**Interviewer:** And duplicate content at different URLs?

**You:** Two layers. **Exact duplicates:** a SHA-256 of the normalized page body; if we've stored that hash already, we record the URL as an alias and don't index it again. **Near duplicates,** like the same article with a different ad block or date: a **SimHash** fingerprint, a 64-bit hash where similar documents differ in only a few bits. Two pages within a Hamming distance of 3 are treated as near-duplicates. To find them without comparing against every page, we split the 64 bits into 4 blocks and index on each, so any match within 3 bits shares at least one identical block.

**Interviewer:** What about crawler traps, like a calendar with infinite "next month" links?

**You:** Several cheap limits together: a maximum URL length (about 2,000 characters), a maximum path depth, a cap on pages per host per crawl cycle that scales with the host's importance, and a check for repeating path segments like `/a/b/a/b/a/b`. If a host produces many new URLs whose content is near-duplicate, we lower its budget automatically. No single rule catches everything, but together they bound the damage of any trap to one host's budget.

## Deep dive: Distributed scheduling and failure

**Interviewer:** How do you split work across 20 nodes, and what if one dies?

**You:** **Partition by host**: `hash(host)` on a consistent hash ring decides which node owns a host. That's the key decision, because it makes politeness local. Only one node ever fetches from `example.com`, so its per-host timer is the single source of truth, with no distributed rate limiter. It also keeps `robots.txt` caching and DNS caching local. Links found on node A pointing to hosts owned by node B are batched and sent to B every few hundred milliseconds.

**You:** For failure, each node checkpoints its frontier state and host state every few minutes, and its on-disk queues are replicated, or written to a shared log like Kafka partitioned the same way. A coordinator, using leases in etcd, detects a dead node. Its ring segment moves to neighbors, which load the checkpoint and resume. The worst case is re-fetching a few minutes' worth of URLs, which is harmless because fetches are idempotent.

**Interviewer:** Doesn't host partitioning make load uneven? Some hosts have millions of pages.

**You:** It does, so a big host like a major news site is still limited by politeness, at maybe one request a second, about 2.6 million pages a month. That's per host, not per node, so one node holding a few big hosts isn't overloaded. It's just waiting on their timers while it serves thousands of others. Imbalance in *queue size* is handled by virtual nodes on the ring. For very large sites that publish a higher allowed rate, the rate goes up, but it's still one owner.

## Bottlenecks and trade-offs

**You:** Here's where it's tight.

- **Politeness limits throughput:** we can't crawl faster than the number of distinct hosts allows. Keeping enough hosts active is the frontier's job.
- **Recrawl scheduling:** estimate each page's change rate from how often its content hash changed in past visits, and schedule `nextFetchAt` accordingly. Send `If-Modified-Since` and ETags, so unchanged pages return a cheap 304.
- **Storage growth:** about 25 TB a month compressed; keep only the latest few versions per URL.
- **Malicious content:** size and time caps, no JavaScript execution, and the parser runs sandboxed.
- **10× spike:** fetchers and parsers scale horizontally; the limit becomes distinct hosts, not machines.
- **Monitoring:** pages per second, fetch error rate by status, per-host backoff counts, frontier size, Bloom-filter fill level, duplicate rate, and complaints from site owners.

**You:** What I traded: Bloom filters with a disk fallback for exact accuracy, in exchange for memory; a static host-to-node assignment, which makes politeness simple at the cost of some imbalance; and no JavaScript rendering, which misses some content.

## Wrap-up

**Interviewer:** What would you add with more time?

**You:** To recap: hosts are partitioned across crawler nodes by consistent hashing, so each node owns politeness for its hosts. A Mercator-style frontier with priority front queues, per-host back queues and a heap of next-allowed times feeds async fetchers, which obey `robots.txt` and adaptive delays. URLs are normalized and deduplicated with a Bloom filter backed by a URL store, and content is deduplicated with SHA-256 and SimHash. Next, I'd add a headless-browser rendering tier for JavaScript-heavy sites, used only on hosts where the plain HTML lacks content. I'd use sitemaps and change feeds to discover new pages without crawling. And I'd learn recrawl rates with a model instead of a heuristic.

**Interviewer:** Good, that's time.

> **Coach:** Recrawl scheduling is easy to forget. Mentioning that freshness, not first discovery, is most of a search crawler's work is a good closing signal.

## Cheat sheet

- **Core idea:** a frontier that balances priority and per-host politeness, feeding async fetchers, with URL and content dedup.
- **Numbers:** 1B pages/month ≈ 400/sec avg, 1,000 peak; ~100 KB/page; ~25 TB/month compressed; ~20k URL-seen checks/sec.
- **Frontier:** Mercator design: priority front queues, one back queue per host, min-heap on `nextAllowedAt`.
- **Politeness:** delay = max(crawl-delay, 1 s, 10 × response time); back off on 429/503; cache `robots.txt` for 24 h.
- **Partitioning:** by host, so politeness is local to one node and needs no distributed coordination.
- **Dedup:** URL normalization, then a Bloom filter backed by a URL store; SHA-256 for exact and SimHash for near-duplicate content.
- **Traps:** URL length, depth, per-host page budgets, repeating path segments.
- **Trap to avoid:** a single global FIFO queue, which either hammers hosts or leaves fetchers idle.
