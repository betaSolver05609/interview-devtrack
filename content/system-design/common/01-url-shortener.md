---
title: Design a URL Shortener (TinyURL / bit.ly)
summary: Turn long URLs into short codes and redirect at very high read volume, with codes that never collide and redirects that almost never fail.
level: Easy
topics: [Key-value storage, Caching, Unique ID generation, Base62 encoding, Analytics]
---

## Clarify requirements

**Interviewer:** Let's design a URL shortener like bit.ly. A user gives us a long URL, we give back a short one, and anyone visiting the short one lands on the original.

**You:** OK. Let me pin down scope first. Beyond create and redirect, do we need custom aliases, like `bit.ly/my-launch`, or link expiry?

**Interviewer:** Custom aliases yes. Expiry is optional: links last forever unless the user sets an expiry.

**You:** Do users need click analytics, like counts per link, referrers and countries? And if so, does it have to be real-time?

**Interviewer:** Basic click counts per link. A few minutes of delay is fine.

**You:** What's the scale? How many new links per month, and roughly how many redirects per link?

**Interviewer:** Assume 100 million new links a month, and reads outnumber writes about 100 to 1.

**You:** Can a short code ever be reused, say after a link expires?

**Interviewer:** What do you think?

**You:** I'd say no. Short links live in emails, PDFs and printed QR codes forever. If we recycle a code, an old link silently goes somewhere new, which is a security problem. So codes are never reused, even after expiry.

**Interviewer:** Agreed.

**You:** Last one: do we need to stop abuse, like phishing links or someone creating millions of links with a script?

**Interviewer:** Mention it, but don't spend long on it.

**You:** Then here's what I've got.

- **Functional:** create a short URL from a long one, with an optional custom alias and expiry; redirect a short URL to the long one; count clicks per link.
- **Non-functional:** redirects are highly available and fast (p99 under ~50 ms server-side); codes are unique and never reused; analytics can lag by minutes; the system is read-heavy at about 100:1.

**Interviewer:** That's right.

> **Coach:** The reuse question is the one that impresses. It shows you're thinking about how the product is actually used, and it settles a design question (no recycling) before it can trip you up later.

## Estimate scale

**You:** Let me size it quickly.

| Quantity | Working | Result |
|----------|---------|--------|
| Writes | 100M / month ÷ ~2.6M seconds | ~40 / sec avg, ~400 / sec peak |
| Reads | 40 × 100 | ~4,000 / sec avg, ~40k / sec peak |
| Records over 5 years | 100M × 12 × 5 | 6 billion |
| Storage | 6B × ~500 bytes | ~3 TB |

**You:** What these numbers tell me is that scale isn't the hard part. Forty writes a second is trivial. Four thousand reads a second is easily served by a cache in front of a database, and 3 TB fits on a few machines. So the interesting parts are how we generate codes and how we keep redirects available.

**Interviewer:** How long does the code have to be?

**You:** With Base62, meaning `a-z`, `A-Z` and `0-9`, six characters give 62⁶, about 56.8 billion codes. That's roughly nine times the 6 billion we need. Seven characters give about 3.5 trillion. If codes are assigned sequentially, six is plenty. If they're random, I'd use seven so collisions stay rare as the space fills up.

> **Coach:** Always say what an estimate rules in or out. Numbers that don't lead to a decision are wasted minutes.

## API design

**You:** Two endpoints carry the product, plus one for stats.

```text
POST /api/v1/urls
  body:    { "longUrl": "https://...",
             "customAlias": "my-launch"?, "expiresAt": "2027-01-01"? }
  headers: Authorization, Idempotency-Key
  201 ->   { "shortUrl": "https://sho.rt/aZ3kP9q", "code": "aZ3kP9q" }
  409 ->   alias already taken

GET /{code}
  302 ->   Location: <longUrl>
  404 ->   unknown code, 410 -> expired

GET /api/v1/urls/{code}/stats
  200 ->   { "clicks": 1234, "byDay": [...] }
```

**Interviewer:** Why 302 rather than 301?

**You:** A 301 is cached permanently by browsers, so repeat visits never reach us. That's cheaper, but we'd lose click counts and couldn't change or expire the link. Since we need analytics, I'd use 302, or 301 with a short `Cache-Control` max-age if load ever becomes a problem.

## Data model

**You:** There's one core entity.

```text
links
  code        varchar(10)   primary key
  long_url    text
  owner_id    bigint        nullable
  created_at  timestamp
  expires_at  timestamp     nullable
```

**You:** The hot path is a single key lookup by `code`: no joins, no range scans. That points to a key-value store such as DynamoDB or Cassandra, partitioned by `code`. Postgres with a primary key would also work fine at 3 TB if the team prefers SQL. Click events go somewhere else, into an append-only stream, and get aggregated into a `link_stats(code, day, clicks)` table.

**Interviewer:** Would you dedupe, so the same long URL always gets the same code?

**You:** Not by default. Two users shortening the same URL may want separate stats and separate expiries. Deduping also needs a second index on `long_url`, which adds cost on every write. It could be an option for anonymous users.

## High-level design

**You:** Here's the overall shape.

```text
 client --> CDN / edge cache --(miss)--> load balancer
                                           |        |
                                 GET /{code}        POST /urls
                                           v        v
                               +----------+--+    +--+-----------+
                               |  Redirect   |    |   Create     |
                               |  service    |    |   service    |
                               +--+-------+--+    +--+--------+--+
                                  |       |          |        |
                       click event|       v          v        v
                                  |   +-------+  +-------+ +-------------+
                                  |   | Redis |->|  KV   | | Key service |
                                  |   | cache |  | store | | (ranges)    |
                                  v   +-------+  +-------+ +-------------+
                               +-------+    +------------+
                               | Kafka |--> | Aggregator |--> link_stats
                               +-------+    +------------+
```

**You:** The **create path**: the client calls the create service. It takes a code, either the custom alias or one from the key service, and writes `code -> long_url` to the KV store with a conditional "insert if not exists". Then it returns the short URL.

**You:** The **redirect path**: the request hits the edge first. On a miss it reaches a stateless redirect service, which checks Redis, then the KV store on a cache miss, and returns a 302. It also emits a click event to Kafka without waiting for it, so analytics never slow the redirect down.

**Interviewer:** What does the cache hit rate look like?

**You:** Link traffic is heavily skewed: a small fraction of links gets most of the clicks, and most clicks come soon after a link is shared. An LRU cache holding the top 20% of active links should hit well above 90%. At about 500 bytes per entry, even 100 million cached links is about 50 GB, which is a small Redis cluster.

> **Coach:** Walking the read path and the write path separately, out loud, is what interviewers look for at this point. It proves the diagram actually works.

## Deep dive: Generating short codes

**Interviewer:** Let's go deeper on code generation. What are the options?

**You:** There are three common ones.

| Approach | How it works | Problem |
|----------|--------------|---------|
| Hash the URL | Base62 of the first bits of MD5/SHA-256 of the long URL | Collisions; every write has to read first to check |
| Random code | 7 random Base62 characters | Also collides as the space fills; needs a check-and-retry |
| Counter + Base62 | A unique integer, Base62-encoded | Needs a counter that is unique across servers |

**You:** I'd go with a counter, issued in ranges. A small **key service** backed by a strongly consistent store (a single Postgres row, or ZooKeeper/etcd) hands out ranges: server A gets 1,000,000–1,000,999, server B gets the next thousand, and so on. Each create server then encodes numbers from its range in memory. There's no coordination per write and no collision is possible.

**Interviewer:** What if a server crashes halfway through its range?

**You:** Those unused numbers are lost. With 56 billion codes and ranges of a thousand, losing a few thousand per crash is irrelevant, and I'd say that's an accepted trade-off. The key service itself is tiny and can run as a replicated pair, and since each range lasts a server a while, a short outage doesn't block creates.

**Interviewer:** Sequential codes are guessable. Does that matter?

**You:** It can: someone can enumerate `aZ3kP9q`, `aZ3kP9r`, and so on, and find private links. If that matters, I'd run the counter through a reversible permutation, for example a Feistel cipher or a multiply-by-a-large-prime modulo 62⁷, before encoding. Codes still never collide, but they look random. I'd also rate-limit 404s per IP.

**You:** Custom aliases skip the counter. We do a conditional insert of the alias, and if it already exists we return 409. Aliases share the code namespace, so the insert itself is the uniqueness check.

> **Coach:** The crash answer, "we lose a few codes and that's fine", is the right instinct. Saying out loud what you're deliberately giving up scores better than designing an elaborate way to avoid losing anything.

## Deep dive: Click analytics

**Interviewer:** How do click counts work without slowing redirects down?

**You:** The redirect service publishes a small event, `{code, ts, referrer, country, userAgentHash}`, to Kafka without blocking, partitioned by `code`. A stream processor (Flink, or even a simple consumer) does tumbling one-minute aggregations and upserts into `link_stats`. Kafka absorbs spikes, and if the aggregator falls behind, counts are just late, which the requirements allow.

**Interviewer:** What if a link goes viral and one partition gets hot?

**You:** The aggregator pre-aggregates in memory per minute, so a million clicks on one code becomes one counter increment per minute downstream, not a million writes. If the partition itself saturates, I'd add a random suffix to the key for known-hot codes and merge the partial counts at read time.

## Bottlenecks and trade-offs

**You:** Here's what could break.

- **Cache or DB outage:** the redirect service runs on many stateless instances in several regions. The KV store is replicated, and redirects can read from replicas, since a link that's a second stale is fine. Redirects are the thing that must not fail, so they don't depend on Kafka or the key service.
- **Hot links:** the CDN/edge cache absorbs them. Even with 302s, we can cache at the edge for a few seconds.
- **Abuse:** rate-limit creates per user and IP, check long URLs against a malware/phishing list like Google Safe Browsing asynchronously, and add a kill switch that marks a code as blocked.
- **Expiry:** we check `expires_at` at read time, plus a lazy cleanup job. We don't need precise deletion.

**You:** The trade-offs I made deliberately: 302 over 301, giving up some cacheability to get analytics; eventual consistency for stats; possibly lost codes on crashes, in exchange for coordination-free writes.

**Interviewer:** How would you know it's healthy?

**You:** I'd watch redirect p99 latency and error rate per region, cache hit ratio, key-service range-allocation latency and Kafka consumer lag. I'd alert on redirect 5xx rates above 0.1%.

## Wrap-up

**Interviewer:** What would you add with more time?

**You:** To recap: stateless redirect servers in front of a Redis cache and a key-value store partitioned by code, codes from range-allocated counters encoded in Base62 and optionally scrambled, and analytics sent off the hot path through Kafka. With more time I'd add multi-region active-active writes, by giving each region its own counter ranges so there's no cross-region coordination. I'd also add per-link dashboards with unique-visitor estimates using HyperLogLog, and a link-preview page for links flagged as suspicious.

**Interviewer:** Good. That's time.

> **Coach:** A good wrap-up is a 20-second recap plus extensions that follow from the design you just built. Don't introduce brand-new components here.

## Cheat sheet

- **Core idea:** a key-value lookup `code -> long_url`, behind a cache, with code generation as the interesting part.
- **Numbers:** 40 writes/sec, 4k reads/sec, 6B links, ~3 TB over 5 years; Base62: 6 chars ≈ 56.8B, 7 chars ≈ 3.5T.
- **Code generation:** a counter handed out in ranges by a key service, then Base62; no collisions and no per-write coordination; scramble it if guessability matters.
- **Redirect:** use 302 when you need analytics or editable links, 301 when you want maximum caching.
- **Analytics:** fire-and-forget events to Kafka, aggregated per minute; never on the redirect's critical path.
- **Never reuse codes:** old links live forever in emails and QR codes.
- **Trap:** spending the round on scale. It's small, so spend it on code generation and availability.
