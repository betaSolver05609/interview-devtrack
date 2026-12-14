---
title: Design a Rate Limiter
summary: Cap how many requests each client can make per time window across a fleet of 100 gateways, adding under a millisecond and never becoming the outage itself.
level: Easy
topics: [Rate limiting, Token bucket, Distributed counting, Redis, Fail-open design]
---

## Clarify requirements

**Interviewer:** Let's design a rate limiter for our public API. Clients that send too many requests should get throttled.

**You:** OK. First, who are we limiting, and by what key? Per authenticated user or API key, per IP for anonymous traffic, per endpoint, or some combination?

**Interviewer:** Per API key for authenticated calls, per IP for unauthenticated ones. Some endpoints, like uploads, have their own tighter limit.

**You:** What do the limits look like? A single "100 per minute", or tiers that customers pay for?

**Interviewer:** Default is 100 requests per minute per key. Paid tiers get more, and a handful of enterprise customers have custom limits, up to 50,000 per minute.

**You:** How exact does the limit have to be? If the limit is 100 and we occasionally let through 103 under a race, is that a bug or acceptable?

**Interviewer:** A few percent over is fine. Letting through double is not.

**You:** That's useful, because it lets me avoid a strongly consistent global counter. Next: where does this run? Inside the API gateway, or as a separate service the gateway calls? And what's the deployment?

**Interviewer:** About 100 gateway instances across 3 regions, 100k requests a second at peak in total. You decide where the limiter lives.

**You:** Last one: if the rate limiter's own storage is down, do we reject traffic or let it through?

**Interviewer:** What would you do?

**You:** Fail open. The limiter exists to protect the backend from abuse, but if it starts rejecting every request because Redis is down, it has caused a full outage by itself. I'd fall back to a coarse local limit per gateway instance rather than either extreme. For a security-sensitive endpoint like login, I might fail closed instead.

**Interviewer:** Agreed.

**You:** So here's what I have:

- **Functional:** limit requests per API key, per IP, and per (key, endpoint); configurable rules with tiers and per-customer overrides; reject over-limit requests with HTTP 429 and a `Retry-After` header; expose remaining quota in response headers; emit metrics on throttling.
- **Non-functional:** under 1 ms added latency at p99; accurate within a few percent; works across 100 gateways in 3 regions; highly available, and failing open on storage loss; 100k checks/sec at peak.

**Interviewer:** That's right.

> **Coach:** The fail-open question is the one that separates candidates. Most people design the happy path; asking what the limiter does when its own dependency dies shows you know it sits on every request's critical path.

## Estimate scale

**You:** Let me size it.

| Quantity | Working | Result |
|----------|---------|--------|
| Checks | one per request | ~100k / sec peak |
| Per gateway | 100k ÷ 100 instances | ~1k / sec each |
| Active keys | assume 10M users, ~1M active in any minute | ~1M live counters |
| Memory | 1M × ~100 bytes (key, tokens, timestamp) | ~100 MB |
| Redis ops | 1 script call per check | ~100k ops / sec |

**You:** A single Redis node does roughly 100k simple ops a second, but a Lua script is heavier, so I'd plan on a cluster of 3–6 shards per region, which also gives headroom. State is only about 100 MB, so memory isn't a concern. The real constraint is latency: an in-AZ Redis round trip is about 0.3–0.5 ms, which fits the 1 ms budget only if we do exactly one round trip per request.

**Interviewer:** So one round trip is a hard requirement?

**You:** Yes. That rules out "GET the counter, decide, then SET it". The read, decision and write have to happen in one atomic call.

## API design

**You:** The limiter is a library inside the gateway, so its "API" is a function call, plus an admin API for rules and the headers clients see.

```text
check(key: "apikey:k_81", rule: "default", cost: 1)
  -> { allowed: true, remaining: 42, resetMs: 15000 }

Response headers on every request:
  X-RateLimit-Limit: 100
  X-RateLimit-Remaining: 42
  X-RateLimit-Reset: 15            (seconds)
On rejection:
  429 Too Many Requests, Retry-After: 15

PUT /admin/v1/rules/{ruleId}
  { "match": { "tier": "pro", "endpoint": "/v1/upload" },
    "limit": 20, "windowSec": 60, "burst": 20 }
  -> 200
```

**You:** `cost` lets an expensive endpoint consume more than one token. The headers matter because well-behaved clients use `Retry-After` to back off instead of hammering us.

## Data model

**You:** There are two kinds of data with very different access patterns.

```text
rules (Postgres, source of truth; cached in every gateway)
  rule_id, match (tier / api_key / endpoint), limit, window_sec,
  burst, updated_at

bucket state (Redis, one hash per key+rule, TTL = 2 x window)
  rl:{apikey:k_81}:default -> { tokens: 42.5, ts_ms: 1765612800123 }
```

**You:** Rules change rarely and are read on every request, so each gateway keeps them in memory and refreshes on a change notification, plus a full reload every 30 seconds as a safety net. Bucket state is tiny, hot, and disposable. If we lose it, the worst case is that clients get a fresh allowance, so in-memory Redis without strong durability is the right fit. Redis Cluster shards by the hash of the key, so different API keys spread evenly across shards.

## High-level design

**You:** Here's the overall shape, per region.

```text
 clients
    |
    v
 +-------------+      +----------------------------------+
 | Load        |----->| API gateway instances (x ~33)    |
 | balancer    |      |  - rate limit library            |
 +-------------+      |  - in-memory rule cache          |
                      |  - local fallback limiter        |
                      +----+---------------+-------------+
                           | Lua script    | allowed
                           v               v
                  +----------------+   +-----------------+
                  | Redis Cluster  |   | Backend         |
                  | (3-6 shards,   |   | services        |
                  |  replicas)     |   +-----------------+
                  +----------------+
   +--------------+   change events   +---------------------+
   | Rules admin  |------------------>| gateways reload     |
   | + Postgres   |                   | rule cache          |
   +--------------+                   +---------------------+
   gateways --> metrics (throttled count per key/rule) --> alerts
```

**You:** The **request path**: the gateway authenticates the request, so it knows the API key or IP. It looks up the matching rules in its in-memory cache, usually one or two (per-key and per-endpoint). It runs one Lua script on Redis that refills and decrements the bucket atomically. If allowed, it forwards the request and sets the headers. If not, it returns 429 with `Retry-After`. If there are two rules, the script checks both in one call, as long as their keys hash to the same slot. I'd use a hash tag like `rl:{apikey:k_81}:...` so all of one key's buckets live on the same shard.

**You:** The **rule update path**: an admin writes a rule to Postgres, the rules service publishes a change event, and every gateway reloads. Rules apply within a few seconds, which is fine.

**Interviewer:** Why a library in the gateway rather than a separate rate-limiting service?

**You:** A separate service adds a network hop and a second thing to scale and keep available, on every request. The library talks straight to Redis, so the total cost is one Redis round trip. A service makes sense when many different gateways or languages need the same logic. Envoy's global rate limit service is an example of that model. Here we own one gateway, so the library wins on latency.

> **Coach:** When you're asked "why not a separate service", give the concrete cost (an extra hop on every request) and the condition under which you'd change your mind. That's more convincing than a list of pros and cons.

## Deep dive: Choosing the algorithm

**Interviewer:** Which algorithm, and why?

**You:** There are four standard ones.

| Algorithm | State per key | Behavior | Problem |
|-----------|---------------|----------|---------|
| Fixed window counter | 1 integer | `INCR` a counter per minute | Allows 2× the limit across a window boundary |
| Sliding window log | every timestamp | exact | Memory grows with the limit: 50k/min means 50k entries per key |
| Sliding window counter | 2 integers | weights the previous window's count | Approximate, but within a few percent |
| Token bucket | 2 numbers | refills at a steady rate, allows bursts up to bucket size | Slightly more math per call |

**You:** The fixed window problem is concrete: with 100 per minute, a client can send 100 at 0:59 and another 100 at 1:00, so 200 in two seconds. That breaks the "not double" requirement. The sliding log is exact but too expensive for an enterprise key allowed 50,000 a minute.

**You:** I'd pick the **token bucket**. Each key has a bucket of capacity `burst` that refills at `limit / window` tokens per second. A request takes `cost` tokens if available. It stores two numbers, it handles bursts explicitly, which product teams like, and it's what most API platforms expose. The sliding window counter would also be fine. It's a close second.

**You:** The Lua script is short:

```text
-- KEYS[1] = bucket key; ARGV = rate/sec, burst, cost
now    = redis.call('TIME')   -- Redis server time, not gateway time
b      = HMGET key tokens ts  (default: tokens=burst, ts=now)
tokens = min(burst, b.tokens + (now - b.ts) * rate)
if tokens >= cost then tokens -= cost; allowed = 1 else allowed = 0
HSET key tokens <tokens> ts <now>; PEXPIRE key 2*window
return { allowed, tokens, ms until cost tokens available }
```

**Interviewer:** Why use Redis time instead of the gateway's clock?

**You:** Gateways' clocks drift by milliseconds or more. If gateway A thinks it's later than gateway B, B's next call computes a negative elapsed time or double-refills. Using one clock, the shard's, removes that whole class of bug. Since a key always lives on one shard, there's exactly one clock per bucket.

**Interviewer:** And concurrency? Two gateways hit the same key at the same instant.

**You:** Redis runs a Lua script atomically: no other command runs on that shard mid-script. So the read-refill-decrement can't interleave. That's the reason for a script rather than separate GET and SET calls, which would let both gateways read "1 token left" and both allow.

> **Coach:** Explaining the fixed-window boundary burst with actual numbers (100 at 0:59, 100 at 1:00) is what makes the interviewer believe you understand it, not just that you've memorized the name.

## Deep dive: Hot keys, multiple regions and failure

**Interviewer:** An enterprise customer at 50,000 a minute sends all of it through one key. Does that hurt?

**You:** 50k a minute is about 830 a second on one Redis key. A shard handles that easily, so one big customer is fine. The real hot-key danger is an abusive client or a bug firing, say, 100k requests a second at one key. Every one of those is a script call on the same shard, which would slow down every other key on that shard.

**You:** Two defenses. First, a **local deny cache**: once Redis says a key is out of tokens with `Retry-After: 15`, the gateway remembers that in memory and rejects that key locally until then, without calling Redis. An attacker then costs us one Redis call per gateway per window, not one per request. Second, for legitimately huge keys, **token leasing**: the gateway takes, say, 50 tokens at a time from Redis and spends them locally. That cuts Redis calls 50× at the cost of a little inaccuracy, which our "few percent" requirement allows.

**Interviewer:** You have three regions. Is the limit global or per region?

**You:** A synchronous cross-region counter would add 50–100 ms per request, which blows our budget, so I wouldn't do that. Two practical options:

1. **Split the limit:** each region enforces `limit / 3`. It's simple, but a client whose traffic all goes to one region gets only a third of its allowance.
2. **Local enforcement plus async sync:** each region enforces the full limit locally and publishes its per-key consumption every second or so to the others, which subtract it. The client can overshoot by at most about one second of traffic in other regions.

**You:** Most clients are pinned to one region by geo-DNS anyway, so I'd start with per-region enforcement of the full limit and add async sync only for keys that actually spread across regions. That's a deliberate accuracy trade.

**Interviewer:** And when a Redis shard dies?

**You:** Each shard has a replica, and Redis Cluster fails over in a few seconds. Async replication means the replica may be slightly behind, so some clients get a few extra tokens. That's harmless. During the failover window, the gateway's Redis call times out. I'd set the timeout aggressively, around 5 ms, and on failure switch to the **local fallback limiter**: an in-memory token bucket per key at `limit / number of gateways in the region`. With a load balancer spreading traffic, that's roughly right. A circuit breaker stops us retrying a dead shard on every request, and we alert. Login and password-reset endpoints are the exception: there I'd fail closed, because a brute-force window is worse than a few seconds of failed logins.

## Bottlenecks and trade-offs

**You:** Here's what I'd watch.

- **Redis latency:** the limiter is on every request, so a slow shard slows the whole API. Keep Redis in the same AZ, pipeline connections, and alert on p99 script latency above 1 ms.
- **10× spike:** 1M checks a second. The deny cache absorbs abusive traffic; legitimate growth means adding shards, which Redis Cluster supports with live slot migration.
- **Rule cache staleness:** a new rule applies within seconds, not instantly. That's acceptable for limits.
- **Memory:** buckets expire after twice their window, so idle keys disappear on their own.
- **Monitoring:** throttled requests per key and rule, Redis errors and fallback activations, and the share of traffic getting 429s. A sudden jump in 429s across many keys usually means a bad rule was deployed, not an attack.

**You:** Trade-offs I chose: approximate accuracy (a few percent, more during failover) for one round trip and no cross-region coordination; fail open for availability, except on auth endpoints; a library rather than a service, which means a gateway deploy to change the algorithm.

## Wrap-up

**Interviewer:** What would you add with more time?

**You:** To recap: the limiter is a library in each gateway that runs one atomic token-bucket Lua script per request against a regional Redis Cluster, using Redis time, with rules cached in memory. A local deny cache and token leasing protect against hot keys, and a local fallback limiter keeps us up when Redis isn't. Next, I'd add adaptive limits that tighten automatically when a backend's error rate or latency rises, so the limiter protects services as well as enforcing quotas. I'd also add per-customer dashboards showing their usage against their limit, and cost-based limits where a heavy search query costs ten tokens.

**Interviewer:** Good, that's time.

> **Coach:** Adaptive limits that tie throttling to backend health are a strong extension: they turn a quota system into load protection, which is what rate limiting is often really for.

## Cheat sheet

- **Core idea:** a token bucket per (key, rule) in Redis, updated by one atomic Lua script per request, called from a library in the gateway.
- **Numbers:** 100k checks/sec, ~1M live buckets ≈ 100 MB; in-AZ Redis round trip ~0.3–0.5 ms, so exactly one round trip fits a 1 ms budget.
- **Algorithm choice:** token bucket or sliding window counter; fixed window allows 2× at boundaries, and a sliding log costs memory proportional to the limit.
- **Atomicity:** Lua script, not GET then SET; use `redis.call('TIME')` so gateway clock skew doesn't matter.
- **Hot keys:** a local deny cache until `Retry-After`, plus token leasing for very large keys.
- **Failure:** fail open to a local per-instance limit (limit ÷ instances); fail closed only on auth endpoints.
- **Multi-region:** enforce per region; never do a synchronous global counter.
- **Trap:** a limiter that becomes a single point of failure for the whole API.
