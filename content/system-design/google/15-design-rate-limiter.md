---
title: Design a Rate Limiter
summary: Cap API calls per user, IP or key across hundreds of gateway servers at a million checks a second, adding about a millisecond, without a single point of failure.
level: Medium
topics: [Rate limiting, In-memory stores, Distributed counters, Clock skew, Availability]
---

## Clarify requirements

**Interviewer:** Design a rate limiter for a public API platform. Clients get a quota, like 100 requests a minute, and we reject anything over it.

**You:** OK. Where does it run? As a component in our API gateway fleet in front of all services, or as something each service calls?

**Interviewer:** In the gateway. Hundreds of gateway servers, across several regions.

**You:** What are we limiting by? Per API key, per user, per IP, per endpoint, or combinations?

**Interviewer:** Mostly per API key per API, like "key K may call the Translate API 600 times a minute". Also per IP for unauthenticated traffic, to stop abuse.

**You:** Should short bursts be allowed? For example, a client that's idle for 50 seconds then sends 100 requests at once?

**Interviewer:** Yes, within reason. A client should be able to burst a bit above its steady rate.

**You:** How exact does the limit have to be? If the limit is 600 a minute and we occasionally let 610 through, is that a problem?

**Interviewer:** A few percent over is fine for most APIs. But some limits protect expensive backends or are tied to billing, and those should be tight.

**You:** And when the limiter itself is broken, say its store is unreachable, should we let traffic through or block it?

**Interviewer:** You decide.

**You:** I'd fail open for most limits, because blocking all API traffic because a counter store is down is a self-inflicted outage. The backends still have their own load shedding. For the few billing-critical limits, I'd fall back to a conservative local limit per gateway instead of fully open. Last thing: scale and latency budget?

**Interviewer:** About a million requests a second at peak, tens of millions of distinct keys, and the check should add at most a couple of milliseconds.

**You:** So:

- **Functional:** limit requests per (key, API), per IP and per user with configurable rate and burst; return 429 with `Retry-After` and remaining-quota headers; change limits without redeploying.
- **Non-functional:** ~1M checks/sec; p99 added latency under 2 ms; approximate accuracy (a few percent) by default, tight for flagged limits; the limiter must never take down the API, so it fails open; works across regions.

**Interviewer:** Right.

> **Coach:** "Fail open or closed?" is the question that separates people who have operated a rate limiter from people who have read about one. It forces a decision you'll rely on in every failure discussion later.

## Estimate scale

**You:** Let me size the counter store.

| Quantity | Working | Result |
|----------|---------|--------|
| Checks | given | ~1M / sec peak |
| Active keys at once | assume 20M (key, API) and IP pairs in a minute | 20M |
| State per key | token count + timestamp + key name ~ 100 B with overhead | ~100 B |
| Memory | 20M × 100 B | ~2 GB |
| Store ops | one atomic script per check | ~1M / sec |

**You:** Memory is trivial: 2 GB fits in one Redis node. The problem is operations. A Redis shard running a small Lua script handles maybe 50–100k calls a second, so a million checks a second needs about 15–20 primary shards, which is a normal Redis Cluster. The other number that matters is the network round trip: within a zone it's 0.2–0.5 ms, so a remote check fits the 2 ms budget, but a cross-region round trip of 30–100 ms does not. So counters must be **regional**.

**Interviewer:** So a global limit can't be checked synchronously?

**You:** Right, and I'll come back to how to split a global quota across regions.

## API design

**You:** The limiter is mostly a library inside the gateway, but I'd still define its interface and the config API.

```text
// internal, called by the gateway per request
CheckAndConsume(keys: [ "apikey:K:translate", "ip:203.0.113.9" ], cost: 1)
  -> { allowed: bool, remaining: int, retryAfterMs: int, limitId: string }

// admin API for quota configuration
PUT /v1/limits/{limitId}
  { "match": { "apiKey": "*", "api": "translate" },
    "ratePerSec": 10, "burst": 100, "mode": "approximate" | "strict" }

// what the client sees on rejection
HTTP 429  Retry-After: 3
          RateLimit-Limit: 600   RateLimit-Remaining: 0   RateLimit-Reset: 3
```

**You:** One request can match several limits, per key and per IP, so the check takes a list and returns the most restrictive result. `cost` lets expensive calls, like a batch request, consume more than one token.

## Data model

**You:** Two kinds of data with different needs.

```text
limit config (Spanner or Postgres, cached in every gateway, pushed on change)
  limit_id, match_rule, rate_per_sec, burst, mode, updated_at

bucket state (Redis Cluster, key = "rl:{limit_id}:{subject}")
  tokens      float
  last_ts_ms  int
  TTL         burst / rate + a margin, so idle buckets disappear
```

**You:** Config is small, read constantly and changed rarely, so I keep it in a durable database and push it to every gateway, which holds it in memory. Bucket state is hot, tiny, short-lived and loss-tolerant, which is exactly Redis: in memory, atomic scripts, TTLs. It's sharded by hash of the bucket key, and the curly-brace hash tag isn't needed since each check touches independent keys.

## High-level design

**You:** Here's the overall shape.

```text
  clients
     |
     v
 +-----------------------+   config push   +-------------------+
 | API gateway (x N)     |<----------------| Limit config svc  |
 |  +-----------------+  |                 | (Spanner/Postgres)|
 |  | limiter library |  |                 +-------------------+
 |  | local cache of  |  |
 |  | rejections      |  |
 |  +--------+--------+  |
 +-----------|-----------+
             | EVALSHA token_bucket (~0.5 ms)
             v
 +--------------------------------------+    +----------------------+
 | Regional Redis Cluster               |    | Quota allocator      |
 | ~20 shards, 1 replica each           |<-->| (global limits split |
 +--------------------------------------+    |  across regions)     |
             |                               +----------------------+
             +--> metrics: allowed / rejected / errors per limit
```

**You:** **Request path:** the gateway authenticates the request, works out which limits apply from its in-memory config, and calls the limiter library. The library sends one Lua script call per bucket to the right Redis shard, pipelined when there are several. The script refills and consumes atomically and returns allowed or not. If any bucket rejects, the gateway returns 429 with the headers; otherwise it forwards to the backend.

**You:** **Config path:** an operator changes a limit through the admin API. The config service writes it and pushes it to all gateways, which swap in the new rules within seconds. Existing buckets keep their tokens; only rate and burst change.

**Interviewer:** If a client is already over its limit and keeps hammering, you're still paying a Redis call per rejected request?

**You:** Not necessarily. When the script rejects, it returns `retryAfterMs`. The gateway caches "rejected until T" for that bucket locally, so further requests from that client to that gateway get a 429 without touching Redis until T. An abusive client sending 50k requests a second then costs almost nothing. The risk is slight under-admission if tokens refill earlier than predicted, but the script computes the exact refill time, so it's accurate.

> **Coach:** Caching negative answers locally is a small idea with a big effect, because abusive traffic is exactly the traffic a rate limiter sees the most of. Interviewers like seeing that you thought about the attacker's load, not just the well-behaved client's.

## Deep dive: Algorithm and atomicity

**Interviewer:** Which algorithm, and why?

**You:** The four standard options:

| Algorithm | State per key | Bursts | Accuracy |
|-----------|---------------|--------|----------|
| Fixed window counter | 1 integer | Up to 2× limit at a window boundary | Poor at edges |
| Sliding window log | A timestamp per request | Exact | Exact, but 600 timestamps per key is costly |
| Sliding window counter | 2 integers | Smoothed | Approximate: `curr + prev × (1 - elapsed / window)` |
| Token bucket | Tokens + last timestamp | Explicit `burst` parameter | Exact for its model |

**You:** I'd use a **token bucket** as the default because the requirement explicitly asks for controlled bursts, and the bucket has a parameter for exactly that: `burst` is the bucket size and `rate` is the refill. "600 per minute with a burst of 100" means a client can send 100 at once, then sustains 10 a second. The sliding window counter is a good alternative when product wants "N per window" semantics; its error assumes requests in the previous window were evenly spread, and in practice it's very small.

**Interviewer:** Walk me through the check.

**You:** It's a Lua script so the read-modify-write is atomic on the Redis shard.

```text
-- KEYS[1] = bucket key; ARGV = rate (per sec), burst, cost
local rate, burst, cost = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
local now = redis.call('TIME')             -- Redis clock, not the gateway's
local now_ms = now[1] * 1000 + math.floor(now[2] / 1000)
local b = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(b[1]) or burst
local ts = tonumber(b[2]) or now_ms
local elapsed = math.max(0, now_ms - ts)   -- clamp if the clock moved back
tokens = math.min(burst, tokens + elapsed * rate / 1000)
local allowed, retry_ms = 0, 0
if tokens >= cost then
  tokens, allowed = tokens - cost, 1
else
  retry_ms = math.ceil((cost - tokens) * 1000 / rate)
end
redis.call('HSET', KEYS[1], 'tokens', tokens, 'ts', now_ms)
redis.call('PEXPIRE', KEYS[1], math.ceil(burst / rate * 1000) + 1000)
return { allowed, math.floor(tokens), retry_ms }
```

**You:** Without the script, two gateways could both read "1 token left", both decrement and both allow. With it, Redis runs the script serially per shard, so there's no race.

**Interviewer:** You call `TIME` inside the script. Why does that matter?

**You:** That's the clock skew answer. If each gateway passed its own timestamp, a gateway whose clock is 2 seconds fast would refill buckets early and one that's slow would make `now - ts` negative. Using the Redis server's clock means every check on a bucket uses one clock, because a bucket lives on exactly one shard. Skew between shards doesn't matter, since buckets never span shards. On a failover the replica's clock may differ slightly, so I clamp negative elapsed time to zero.

## Deep dive: Distributed consistency and failure

**Interviewer:** You have regions. How do you enforce a global limit of 600 a minute for a key used from three regions?

**You:** Three options:

| Option | Accuracy | Latency | Problem |
|--------|----------|---------|---------|
| One global counter store | Exact | +30–100 ms cross-region | Blows the budget, global SPOF |
| Independent per-region limit of 600 | Up to 3× over | Local | Too loose |
| Split quota per region, rebalanced | Close | Local | Needs an allocator |

**You:** I'd split. A quota allocator, a small replicated service, gives each region a share of the global rate, starting evenly at 200 a minute each. Every few seconds, each region reports its demand for that key, and the allocator re-divides proportionally: if 90% of traffic comes from Europe, Europe gets ~540. Regions enforce their share locally in Redis. The error is bounded by how fast demand shifts compared to the rebalance interval, which is a few percent for normal clients. Google's open-source Doorman project took a similar approach to cooperative, client-side rate limiting, with a central server handing out capacity.

**Interviewer:** What happens when a Redis shard dies?

**You:** Each shard has a replica, and Redis Cluster promotes it within a few seconds. Replication is asynchronous, so the replica might be missing the last few milliseconds of decrements, meaning a few clients get a little extra quota. That's within "a few percent". During those seconds, checks to that shard time out after a 5 ms budget, and the library fails open for approximate limits. For `strict` limits it falls back to a local bucket on each gateway with `rate / number_of_gateways`, which under-admits rather than over-admits.

**Interviewer:** What about one hot key, a huge customer doing 50k requests a second on one bucket?

**You:** One bucket lives on one shard, so 50k script calls a second would eat most of that shard. For keys over a threshold, I'd switch to local batching: each gateway takes tokens from Redis in chunks of, say, 100, by calling the script with `cost = 100`, and spends them locally. That cuts Redis calls 100×. The worst-case over-admission is 100 tokens per gateway that held a chunk when the client stopped, which is negligible against a 50k/s limit.

> **Coach:** "Lease a batch of tokens locally" is the general answer to both hot keys and cross-region limits. Recognizing that both problems have the same shape, trading a bounded amount of accuracy for far fewer remote calls, is a strong senior signal.

## Bottlenecks and trade-offs

**You:** Here's the stress map.

- **Redis throughput:** ~20 shards at 1M checks/sec. Under a 10× spike, much of the extra traffic is usually abusive and is absorbed by the local rejection cache; the rest is handled by adding shards, since buckets rehash cleanly.
- **Gateway memory:** the rejection cache is bounded with an LRU, around 100k entries per gateway.
- **SPOF:** the limiter never sits on the critical path in a way that can fail closed for normal limits. Timeouts are short (5 ms) and the default is allow.
- **Clock skew:** solved by using the Redis clock per bucket; the allocator uses intervals, not wall-clock agreement.
- **Monitoring:** per-limit allowed and rejected rates, Redis script latency p99, timeout and fail-open counts (a fail-open spike pages on-call), and top-N keys by rejection rate to catch misconfigured limits before customers do.

**You:** The trade-offs I chose on purpose: approximate global limits instead of a synchronous global counter; fail-open availability over strict enforcement; and Redis replication that can lose a few milliseconds of decrements, because counters aren't worth a synchronous quorum write.

**Interviewer:** Would you ever use a consensus store for counters?

**You:** Only for a limit that's really a hard financial cap, like a prepaid balance. At that point it's billing, not rate limiting, and a few milliseconds of consensus latency on a much lower request rate is acceptable.

## Wrap-up

**Interviewer:** What would you add with more time?

**You:** To recap: the gateway runs a limiter library that checks token buckets in a regional Redis Cluster with an atomic Lua script using Redis's own clock, caches rejections locally, and fails open. Global limits are split across regions by an allocator that rebalances every few seconds, and hot keys lease tokens in batches. With more time I'd add adaptive limits that tighten automatically when a backend's error rate or latency climbs, which turns the limiter into load shedding. I'd also add priority classes, so that under pressure we shed free-tier traffic before paid traffic, and a self-serve dashboard where customers see their usage against quota.

**Interviewer:** Good.

## Cheat sheet

- **Core idea:** token bucket per (subject, limit) in regional Redis, updated by one atomic Lua script per check.
- **Numbers:** 1M checks/sec, ~20M active buckets × 100 B ≈ 2 GB; Redis ~50–100k scripts/sec per shard, so ~20 shards; in-zone RTT ~0.5 ms.
- **Algorithm choice:** token bucket for explicit `rate` and `burst`; sliding window counter `curr + prev × (1 - elapsed/window)` if you need per-window semantics; fixed windows allow 2× at edges.
- **Clock skew:** take time from the Redis server inside the script; one bucket, one clock.
- **Global limits:** split quota per region and rebalance by demand every few seconds; never a synchronous cross-region check.
- **Hot keys and abuse:** cache rejections locally until `retryAfter`; lease tokens in batches for very hot keys.
- **Failure:** short timeout, fail open by default, conservative local fallback for strict limits.
- **Trap:** demanding strong consistency for counters. It costs latency and availability to protect a few percent of accuracy nobody needs.
