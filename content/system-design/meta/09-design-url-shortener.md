---
title: Design a URL Shortener
summary: Mint short links at thousands per second across regions and redirect at 100k/sec, with no code collisions, clean expiry and trustworthy click analytics.
level: Easy
topics: [Unique ID generation, Key-value storage, Caching, Stream processing, Analytics]
---

## Clarify requirements

**Interviewer:** Design a URL shortener. Generate short URLs, redirect them, and track analytics on the clicks.

**You:** Sure. Who creates links? Is this a public service where anyone pastes a URL, or are links created mostly by our own products, say when someone shares a link in a post or a message?

**Interviewer:** Both. Most volume comes from our apps auto-shortening shared links, but advertisers and creators also make links by hand, sometimes with custom aliases.

**You:** That changes the write rate a lot. What volume should I assume for creates and redirects?

**Interviewer:** About 1,000 creates per second on average and 10,000 redirects per second, with viral spikes to 100k redirects per second.

**You:** Do links expire? And once a link expires, can its code ever point somewhere else?

**Interviewer:** Auto-generated links don't expire by default. Users can set an expiry. You decide on reuse.

**You:** Then I'd never reuse a code. A shared link lives in old posts, chats and screenshots, so recycling it would silently send people to someone else's page. That decision will matter later when I talk about deleting expired rows.

**Interviewer:** Fine.

**You:** What analytics do creators expect: just a total count, or breakdowns? And how fresh?

**Interviewer:** Total clicks, unique visitors, country and referrer breakdowns, per day. Within a few minutes is fine, but advertisers get billed off some of these numbers, so they have to be right eventually.

**You:** Last one: do we serve from multiple regions, with creates allowed in any region?

**Interviewer:** Yes. Users create links from wherever they are.

**You:** Here's what I have.

- **Functional:** create a short link with an optional custom alias and expiry; redirect; per-link daily stats for clicks, unique visitors, country and referrer.
- **Non-functional:** redirect p99 under ~20 ms server-side and highly available; codes globally unique and never reused; creates work in every region; stats can lag by minutes but must converge to accurate numbers.

**Interviewer:** That's right.

> **Coach:** "Advertisers get billed off it" is the detail that turns analytics from an afterthought into a deep dive. Asking how the numbers are used, not just how fresh they are, is what surfaced it.

## Estimate scale

**You:** Let me size it.

| Quantity | Working | Result |
|----------|---------|--------|
| Creates | 1k/sec × 86,400 | ~86M links/day, peak ~3k/sec |
| Links over 5 years | 86M × 365 × 5 | ~160B |
| Link storage | 160B × ~250 bytes | ~40 TB, ~120 TB with 3 replicas |
| Redirects | 10k/sec avg, 100k/sec peak | ~860M/day |
| Click events | 860M × ~200 bytes | ~170 GB/day raw |

**You:** Three things follow. First, 120 TB means a horizontally sharded key-value store, not one Postgres box. Second, the code length: Base62 with 7 characters is 62⁷, about 3.5 trillion. After five years we'd have used 160B of that, about 4.5%. Third, the click stream is big enough that analytics needs its own pipeline, but small for Kafka at a few MB per second.

**Interviewer:** Why does the 4.5% matter?

**You:** Because it decides whether random codes are viable. I'll come back to it in code generation.

## API design

**You:** Three endpoints.

```text
POST /v1/links
  headers: Authorization, Idempotency-Key
  body:    { "url": "https://...", "alias": "spring-sale"?, "expiresAt": ts? }
  201 ->   { "code": "k3Fq9Za", "shortUrl": "https://sho.rt/k3Fq9Za" }
  409 ->   alias taken

GET /{code}
  302 ->   Location: <url>      404 unknown, 410 expired or blocked

GET /v1/links/{code}/stats?from=2026-12-01&to=2026-12-07
  200 ->   { "days": [ { "day": "...", "clicks": 9120, "uniques": 7340,
                         "byCountry": {...}, "byReferrer": {...} } ] }
```

**You:** The idempotency key matters because our apps auto-shorten on share and retry on flaky networks. Without it, one share could mint three codes. I'd use 302 rather than 301, because a permanent 301 gets cached by browsers and we'd never see repeat clicks or be able to expire the link.

## Data model

**You:** Two stores with very different shapes.

```text
links  (KV store, partition key = code)
  code        string     "k3Fq9Za" or "spring-sale"
  url         string
  owner_id    int64
  created_at  timestamp
  expires_at  timestamp | null
  status      active | expired | blocked

click_stats  (OLAP, partitioned by day, sorted by code)
  code, day, clicks, uniques_hll, country, referrer_domain, count
```

**You:** Redirects are a point lookup by `code` and nothing else, so a KV store like Cassandra or DynamoDB partitioned by code spreads load evenly; random codes make hot-partition skew from key ranges impossible. Stats are scans over many rows filtered by code and date, which is exactly what a columnar store like ClickHouse or Druid is built for. Raw click events also land in a data lake as the source of truth for recomputing stats.

## High-level design

**You:** Here's the overall shape.

```text
 client --> CDN edge --(miss)--> regional LB
                                  |           |
                        GET /{code}           POST /v1/links
                                  v           v
                        +-----------+    +-----------+
                        | Redirect  |    | Create    |
                        | service   |    | service   |
                        +--+-----+--+    +-----+-----+
                           |     |             |
              click events |     v             v
                           |  +-------+   +-----------+
                           |  | Redis |-->| KV store  |
                           |  +-------+   | (by code) |
                           v              +-----------+
                      +-------+    +-------+    +------------+
                      | Kafka |--->| Flink |--->| OLAP stats |
                      +-------+    +-------+    +------------+
                           |
                           +--> data lake (raw) --> nightly batch
```

**You:** **Create path:** the create service checks the URL against a malware and phishing list, generates a candidate code, and does a conditional insert, "put if not exists", into the KV store. On success it returns the short URL. The idempotency key is stored with the result for 24 hours so a retry returns the same code.

**You:** **Redirect path:** the edge or regional load balancer routes to a stateless redirect service. It checks Redis, falls back to the KV store, checks `status` and `expires_at`, returns a 302, and hands a click event to a local async producer for Kafka. The redirect never waits on Kafka.

**Interviewer:** 100k redirects a second on one viral link. Where does that land?

**You:** Mostly in the cache. One link means one Redis key, and a single Redis shard does well over 100k simple GETs a second, but I wouldn't lean on that. Each redirect server keeps a tiny in-process LRU with a 5-second TTL, so a viral link is served from local memory on every box, and Redis sees one request per server every five seconds. I can't cache the 302 at the CDN for long without losing clicks, but even a 1-second edge cache would cut origin load substantially if we ever needed it, and the edge can log clicks itself.

> **Coach:** Naming the layer that absorbs the spike, and why it's safe, is the answer. "Add more cache" without saying which cache and how stale it can be doesn't score.

## Deep dive: Collision-free codes across regions

**Interviewer:** Let's go deeper on code generation. You need uniqueness, and creates happen in every region.

**You:** The options:

| Approach | Uniqueness | Downside here |
|----------|------------|---------------|
| Hash of the URL | Collides; also same URL gives same code | Shares from different users would merge their stats |
| Counter ranges + Base62 | Guaranteed | Sequential, so guessable; ranges need a global allocator |
| Snowflake-style 64-bit ID | Guaranteed | ~11 Base62 characters, too long for a short link |
| Random 7 chars + conditional insert | Checked by the store | A retry when the code is taken |

**You:** I'd pick random codes. They aren't guessable, need no allocator, and the 4.5% fill means that at worst about 1 in 22 inserts collides and retries once; the expected number of attempts is about 1.05. If fill ever passed ~20%, I'd move new links to 8 characters, which is 218 trillion codes, without touching existing ones.

**Interviewer:** "Put if not exists" in a multi-region store isn't free. Cassandra's lightweight transactions use Paxos. Doing that across regions adds 100+ ms per create.

**You:** Right, so I'd avoid cross-region coordination by giving each region a disjoint slice of the code space. The first character of a generated code is drawn from that region's slice, say 10 of the 62 values for each of six regions. Two regions can then never mint the same code, so the conditional insert only needs `LOCAL_SERIAL`, which is Paxos among replicas in one region, a few milliseconds. The row still replicates asynchronously everywhere for reads.

**Interviewer:** What about a redirect in Europe for a code created in the US a second ago?

**You:** Replication lag is usually under a second. On a KV miss, the redirect service looks at the first character, knows the home region, and does one cross-region read before returning 404. That costs ~100 ms only for brand-new links clicked immediately elsewhere, which is rare, and it means we never 404 a valid link.

**You:** Custom aliases don't have a home region, since "spring-sale" could be requested in two regions at once. Those are rare, a few per second, so I'd route all alias creates to one designated region and use a full `SERIAL` conditional insert there. Aliases are normalized to lowercase from `[a-z0-9-]`, 4 to 30 characters, checked against a reserved list (`api`, `login`, brand names), and share the same keyspace as codes so one conditional insert covers both.

> **Coach:** Partitioning the ID space by region is a reusable trick: it turns a global uniqueness problem into a local one. Interviewers like it because it removes coordination rather than speeding it up.

## Deep dive: Expiry without reuse

**Interviewer:** How do expired links actually go away?

**You:** Two separate questions: when does a redirect stop working, and when do we free storage.

**You:** The redirect stops at exactly `expires_at`, enforced at read time. Cached entries carry their expiry, and the cache TTL is the smaller of the normal TTL and the time remaining, so a cache can't serve a link past its expiry. The service returns 410 Gone.

**You:** Storage is where there's a trap. The obvious move is a database TTL, like DynamoDB TTL or Cassandra's per-row TTL. But if the row disappears, the code looks free, and the next random insert can claim it. That would violate "never reuse". So expiry doesn't delete the row. A background job rewrites expired rows to a tombstone: `{code, status: expired}`, dropping the URL and metadata. That's about 30 bytes instead of 250, so even billions of tombstones cost little, and the conditional insert still sees the code as taken.

**Interviewer:** Isn't the cleanup job itself expensive across 160B rows?

**You:** It doesn't scan everything. When a link with an expiry is created, we also write it into an `expiry_by_hour` bucket. The job processes one hour's bucket at a time, and it's idempotent, so a crash just means rerunning that hour. DynamoDB's own TTL deletion can lag by a day or two, which is another reason correctness lives at read time, not in the cleanup.

**You:** Blocking abuse uses the same mechanism: setting `status = blocked` and purging the code from Redis and the in-process caches through a small invalidation pub/sub. The in-process caches' 5-second TTL bounds the worst case even if a purge message is lost.

## Deep dive: Click analytics you can bill on

**Interviewer:** Advertisers are billed on these counts. How do you make them trustworthy?

**You:** Three problems: losing events, counting junk, and counting uniques cheaply.

**You:** **Losing events.** The redirect service produces to Kafka with `acks=all` and an in-memory buffer of a few seconds. Each event carries a UUID. Flink consumes with checkpointing and writes per-minute aggregates keyed by `(code, minute, country, referrer)` as idempotent upserts, so a replay after a crash overwrites rather than double-counts.

**Interviewer:** And if Kafka is down for ten minutes?

**You:** Redirects keep working; that's non-negotiable. The producer spills to a bounded local disk buffer, about 1 GB per host, which covers tens of minutes at our rates, and drains when Kafka returns. If the buffer fills, we drop and count what we dropped, so the stats page can say "partial data" for that window. Raw access logs from the load balancers are a second record we can backfill from in the nightly job.

**You:** **Counting junk.** Link-preview crawlers fetch every shared URL, and bots inflate counts. Flink tags events using a user-agent list for known crawlers, a per-IP rate threshold, and repeat clicks from the same visitor on the same code within 30 seconds. Tagged events are kept but excluded from billable counts.

**You:** **Uniques.** Exact distinct counts per link per day would need a set of visitor IDs per link. Instead each `(code, day)` keeps a HyperLogLog sketch: with 4,096 registers it's about 3 KB and has around 1.6% standard error. Sketches merge, so weekly uniques are the union of daily sketches, which exact daily counts can't give you. Visitor IDs are a hash of IP and user agent with a daily rotating salt, so we never store raw IPs in the stats tables.

**You:** Finally, the streaming numbers are provisional. A nightly batch job recomputes each day from raw events in the data lake, with late-arriving events included, and overwrites that day's aggregates. Billing reads only finalized days.

> **Coach:** Splitting "fast and approximate" from "slow and final", and saying which one billing reads, is the key move. Claiming exactly-once streaming solves it all is a common mistake.

## Bottlenecks and trade-offs

**You:** Where it strains:

- **Viral links:** absorbed by in-process caches; Kafka partitions keyed by code would get hot, so I'd key click events by a random event ID and aggregate by code in Flink.
- **Region loss:** redirects fail over to another region, which has the replicated data. Creates for the dead region's code slice pause, but the user's create is rerouted to a healthy region with its own slice, so nothing blocks.
- **10× create spike:** conditional inserts are local and the KV store scales by adding nodes; the URL safety check is the slowest step, so it's cached per domain.
- **Monitoring:** redirect p99 and 5xx rate by region, cache hit ratio, conditional-insert retry rate as a fill-rate alarm, Kafka producer buffer depth, and the gap between streaming and batch counts.

**You:** Deliberate trade-offs: random codes cost an occasional retry in exchange for no allocator and no guessability; tombstones cost storage forever in exchange for never reusing a code; streaming stats are approximate until the nightly batch.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: random 7-character codes with region-partitioned prefixes and local conditional inserts; a sharded KV store behind Redis and in-process caches for redirects; expiry enforced at read time with tombstones instead of deletes; and click analytics through Kafka and Flink, with HyperLogLog uniques and a nightly batch that produces the billable numbers. Next, I'd add an interstitial warning page for links that get flagged after creation, per-link QR codes, and per-campaign rollups for advertisers.

**Interviewer:** Good.

## Cheat sheet

- **Core idea:** a point lookup `code -> url` behind layered caches; the interesting parts are uniqueness across regions, expiry and analytics.
- **Numbers:** 1k creates/sec, 160B links and ~120 TB replicated over 5 years; 62⁷ ≈ 3.5T, so random codes fill only ~4.5%.
- **Code generation:** random Base62 plus a conditional insert; give each region a slice of the first character so the insert stays region-local.
- **Expiry:** enforce at read time, then shrink rows to tombstones; deleting rows would let codes be reused.
- **Hot links:** per-host in-process cache with a 5-second TTL, so the shared cache sees one request per host.
- **Analytics:** idempotent per-minute upserts, bot filtering, HyperLogLog uniques, nightly batch as the billable truth.
- **Trap:** using a DB TTL to delete expired links. It silently frees codes for reuse.
