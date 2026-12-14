---
title: Design a CDN (Content Delivery Network)
summary: Serve customers' content from hundreds of edge locations with a high hit ratio, shield origins from miss storms, and purge content worldwide in seconds.
level: Medium
topics: [CDN, Caching, Anycast routing, Cache invalidation, Consistent hashing]
---

## Clarify requirements

**Interviewer:** Design a content delivery network: edge servers around the world that cache and serve content so users don't go all the way to the origin.

**You:** First, whose content? Are we a multi-tenant CDN provider serving many customers' origins, or an internal CDN for one company's own content?

**Interviewer:** Multi-tenant, like a commercial CDN. Customers point their domains at us.

**You:** What kind of content: static assets and video segments, or also dynamic, uncacheable API responses?

**Interviewer:** Mostly cacheable content: images, JS and CSS, downloads and video segments. Dynamic acceleration is out of scope.

**You:** What's the footprint and scale?

**Interviewer:** About 200 PoPs worldwide. Peak around 20 million requests a second and 50 Tbps.

**You:** How fast must a purge take effect? If a customer publishes a broken file and purges it, when must every PoP stop serving it?

**Interviewer:** p99 under 10 seconds globally.

**You:** And when the origin is down or slow, may we serve stale content?

**Interviewer:** Yes, if the customer allows it via headers.

**You:** Then here's the summary.

- **Functional:** route each user to a good nearby PoP; serve from cache; fetch from origin on a miss; honor HTTP caching headers; purge by URL, by tag and everything for a customer; TLS for customer domains; logs and analytics.
- **Non-functional:** low latency, ideally edge time to first byte under ~50 ms for hits; high byte hit ratio, aiming for 95%+, to protect origins and our backbone; survive the loss of a server or a whole PoP; purge visible everywhere within 10 s at p99; stale-on-error when allowed.

**Interviewer:** Yes.

> **Coach:** The purge SLA question is the one that matters most. "Invalidate the cache" without a number is hand-wavy; a 10-second global target forces you to design a real propagation system with acknowledgments.

## Estimate scale

**You:** Let me size it.

| Quantity | Working | Result |
|----------|---------|--------|
| Requests per PoP | 20M rps ÷ 200, skewed | ~100k avg, ~1M in the biggest PoPs |
| Bandwidth per big PoP | 50 Tbps, top PoPs carry ~3% each | ~1.5 Tbps |
| Servers per big PoP | ~100 Gbps each → 1.5 Tbps ÷ 100 Gbps, plus headroom | ~20–30 servers |
| Cache per big PoP | 30 servers × ~50 TB SSD + RAM for the hot set | ~1.5 PB |
| Origin traffic at 95% byte hit ratio | 5% × 50 Tbps | ~2.5 Tbps |

**You:** The last line is the important one. Even at a 95% hit ratio, 2.5 Tbps of misses would crush customers' origins. So we need a second cache tier, an origin shield, so misses from 200 PoPs are collapsed before they reach the origin. And inside a PoP, we can't let 30 servers each cache their own copy of everything, or the effective cache is 50 TB instead of 1.5 PB. So objects must be partitioned across servers in a PoP.

## API design

**You:** Three interfaces: the data path is plain HTTP, plus a control API for customers.

```text
GET https://cdn.customer.com/img/logo.png        (user -> edge)
  edge -> origin on miss, with If-None-Match / If-Modified-Since
  response headers honored: Cache-Control (max-age, s-maxage, no-store,
    stale-while-revalidate, stale-if-error), ETag, Vary, Surrogate-Key

POST /api/v1/purge                                (customer -> control plane)
  { "type": "url" | "tag" | "all", "values": [ ... ], "soft": true }
  202 -> { "purgeId": "p_8812" }
GET  /api/v1/purge/{purgeId}  -> { "status": "complete", "popsAcked": 200 }

PUT  /api/v1/config/{hostname} { origin, cacheKeyRules, tls cert ref, ttlOverrides }
```

**You:** "Soft" purge marks objects stale instead of deleting them, so the next request revalidates with the origin and can fall back to the stale copy if the origin is down. That's usually what customers want.

## Data model

**You:** Most state is local to each edge server.

```text
cache index (per server, in RAM)
  cacheKey = hash(host + path + normalized query + Vary values)
    -> { disk location, size, storedAt, expiresAt, etag, tags[], stale? }

tag index (per server)        tag -> set of cacheKeys          (for purge by tag)
customer config (replicated to every PoP, versioned)
  hostname -> { origin, rules, certificate, shieldPop }
purge log (control plane, ordered)   seq, customerId, type, values, createdAt
```

**You:** The cache index is in RAM, the objects on SSD, with the hottest objects also in RAM. Config is small, a few GB for all customers, and read on every request, so every PoP has a full replica, versioned so we can roll back a bad config. The purge log is an ordered, durable log in the control plane, which is what lets a PoP catch up after being disconnected.

## High-level design

**You:** Here's the overall shape.

```text
 user
  |  DNS / anycast picks a PoP
  v
 +---------------------- edge PoP --------------------------+
 |  router / L4 LB (ECMP)                                   |
 |     |                                                    |
 |     v                                                    |
 |  any server: TLS, parse, hash(cacheKey) -> owner server  |
 |     |                                                    |
 |     v                                                    |
 |  owner server: RAM -> SSD -> (miss)                      |
 +-----------------------------+----------------------------+
                               | miss
                               v
                     +-------------------+  miss   +-----------------+
                     | shield PoP        |-------->| customer origin |
                     | (per customer or  |         +-----------------+
                     |  per region)      |
                     +-------------------+
 control plane: config + purge log --> fan-out --> every PoP
```

**You:** **Request path:** the user's DNS lookup or anycast routing lands them at a nearby PoP. The PoP's routers spread connections across servers with ECMP. The server that terminates TLS hashes the cache key and, using consistent hashing over the PoP's servers, forwards the request to the owner of that object. The owner serves from RAM or SSD. On a miss, it fetches from the customer's shield PoP, which serves from its cache or goes to the origin. The response is cached on the way back at both tiers.

**You:** Very hot objects are the exception: once an object exceeds a request-rate threshold, every server in the PoP caches its own copy, so no single owner becomes a hotspot.

**Interviewer:** How do you choose between DNS-based routing and anycast?

**You:** Both, for different reasons.

| | GeoDNS | Anycast |
|--|--|--|
| How | DNS answers with the IP of a PoP chosen for the resolver's location | every PoP announces the same IP; BGP routes to the nearest one |
| Precision | depends on resolver location, improved by EDNS Client Subnet | follows network topology, which usually tracks latency well |
| Failover | waits for DNS TTL, and some resolvers ignore TTLs | seconds: withdraw the BGP route and traffic shifts |
| Load control | fine-grained: send 30% elsewhere | coarse, since BGP doesn't know load |

**You:** I'd run anycast for the DNS servers and for HTTP, because failover in seconds is the property I value most, and use DNS steering on top when a PoP is overloaded, to shift a share of customers' hostnames to a different anycast group or a unicast IP elsewhere.

> **Coach:** Partitioning by consistent hashing inside the PoP is the detail that separates a strong answer. Without it, adding servers to a PoP doesn't add cache capacity, it just duplicates it.

## Deep dive: Cache misses and the thundering herd

**Interviewer:** A popular file expires, and 50,000 requests arrive at once across the PoP. What happens?

**You:** Without protection, all 50,000 go to the origin, which is the thundering herd. I'd stack four defenses.

1. **Request collapsing:** because of consistent hashing, all requests for that key reach the same owner server. The first miss takes a per-key lock and fetches; everyone else waits on that fetch and gets the same response. 50,000 requests become one upstream fetch per PoP.
2. **Origin shield:** the 200 PoPs' single fetches go to one shield PoP, which collapses them again. The origin sees about one request.
3. **Stale-while-revalidate:** if the customer allows it, we serve the expired copy immediately and refresh it in the background. Users never wait on the origin for a popular object.
4. **TTL jitter and early refresh:** objects cached at the same moment don't all expire at the same moment; we add a few percent of random jitter, and objects with high request rates are refreshed slightly before expiry.

**Interviewer:** What if the request that's doing the fetch hangs? Everyone is waiting on it.

**You:** The collapsed waiters have a timeout, say 2–5 seconds, shorter than the user's patience. On timeout, if we hold a stale copy and the customer allows `stale-if-error`, we serve it. If not, one waiter is promoted to retry the fetch, not all of them, so we don't release the herd. The original fetch also has a timeout and counts toward a per-origin circuit breaker: if an origin is failing, we stop sending it traffic for a few seconds and serve stale or errors fast.

**Interviewer:** And the shield PoP itself fails?

**You:** Each customer has a primary and a secondary shield in a different region. Edge servers health-check them and fail over. During failover the secondary's cache is cold for that customer, so origin load briefly rises, which is a reason to pick the secondary in a region that already serves the customer's traffic.

**You:** One more miss-related thing: negative caching. A `404` from the origin is cached for a short time, like 10–60 seconds, so a burst of requests for a missing file doesn't hammer the origin.

## Deep dive: Purge propagation

**Interviewer:** Now the 10-second purge. How does it reach every server in 200 PoPs?

**You:** First, I'd tell customers the best purge is not needing one: versioned URLs like `app.3f9a2c.js` with a one-year TTL never need purging. But for HTML, images that change in place and mistakes, we need a real mechanism.

**You:** Propagation:

1. The control plane validates the purge, assigns it the next sequence number in the customer's purge log, and writes it durably, replicated across regions.
2. It pushes the purge over a fan-out tree: control plane to a few regional relays, relays to PoPs, using persistent streaming connections, not polling.
3. Each PoP's purge agent broadcasts to all its servers. Each server applies it: for a URL, compute the cache key and mark it stale or deleted; for a tag, look up the tag index and mark every key; for "purge all", bump the customer's cache generation number, which makes every existing entry for that customer a miss without touching them one by one.
4. Servers ack to the PoP agent; the agent acks to the control plane with the highest sequence number applied.
5. The purge status turns `complete` when all PoPs have acked.

**You:** In normal conditions that takes well under a couple of seconds, dominated by long-distance network hops.

**Interviewer:** What about a PoP that's partitioned off and misses purges?

**You:** That's the real consistency problem. Two rules:

- **Catch-up by sequence number:** every PoP tracks the last purge sequence it applied. On reconnect, it asks for everything after that number and applies it before it continues as normal. If the gap is too large, older than the log's retention, it bumps the generation for all affected customers, so everything is revalidated.
- **Don't serve if you can't confirm:** if a PoP hasn't heard from the control plane, including heartbeats, for longer than the purge SLA, it withdraws its anycast routes and drains traffic to neighbors. A PoP that might be serving purged content shouldn't be serving at all. This turns a consistency problem into a small capacity loss.

**Interviewer:** Isn't withdrawing a whole PoP drastic?

**You:** It only triggers when the PoP is cut off from our control plane for more than ~10 s, which is rare, and its neighbors have headroom for it. The alternative is silently serving content the customer explicitly removed, which might be a legal takedown. I'd let customers with relaxed needs opt out, but default to safety.

> **Coach:** Turning "this PoP might be stale" into "this PoP stops serving" is a strong move. Interviewers want to see you name the failure mode precisely and pick a side, rather than assume purges always arrive.

## Bottlenecks and trade-offs

**You:** Where it strains:

- **Hot objects:** replicated to all servers in the PoP above a request-rate threshold.
- **Capacity spikes:** a 10× event, like a big game launch download, is dominated by a few objects, which the edge serves well. If a PoP saturates its links, DNS steering shifts some hostnames to neighbors.
- **Cache pollution:** a crawler requesting millions of one-off URLs can evict useful objects. I'd only admit an object to SSD on its second request within a time window, or use an admission policy like TinyLFU, so one-hit wonders stay out.
- **Config pushes:** a bad config can break every PoP at once, so configs roll out gradually by PoP, with automatic rollback on error-rate increases.
- **Monitoring:** hit ratio by request and by byte, origin fetch rate per customer, time to first byte, purge completion latency, per-PoP link utilization and 5xx rates.

**You:** The trade-offs: consistent hashing inside a PoP costs an extra internal hop but multiplies effective cache size; purges are eventually consistent within a strict SLA, enforced by withdrawing PoPs that can't confirm; and serving stale is the default when the origin fails, because availability usually matters more than freshness for static content.

## Wrap-up

**Interviewer:** What would you add?

**You:** To recap: anycast routes users to a nearby PoP; within the PoP, consistent hashing partitions objects across servers; misses go through request collapsing and a shield tier, so the origin sees roughly one request per object; and purges flow through an ordered, acknowledged log with catch-up and a fail-closed rule. Next I'd add edge compute for things like header rewriting and image resizing, tiered storage across PoPs so the long tail is cached once per region, and real-user latency measurements to tune routing beyond what BGP knows.

**Interviewer:** Good.

## Cheat sheet

- **Core idea:** a two-tier cache, edge PoPs plus an origin shield, with anycast routing and consistent hashing within each PoP.
- **Numbers:** 20M rps, 50 Tbps, 200 PoPs; even at a 95% hit ratio, 5% misses is 2.5 Tbps, hence the shield.
- **Thundering herd:** request collapsing per key, shield, stale-while-revalidate, TTL jitter, negative caching.
- **Routing:** anycast for fast failover; GeoDNS steering for load shifting.
- **Purge:** sequenced log, fan-out tree, acks; tags via a per-server tag index; "purge all" via a generation bump.
- **Partition rule:** a PoP that can't confirm purges within the SLA withdraws itself from serving.
- **Trap:** letting every server in a PoP cache everything independently, which wastes capacity and multiplies origin fetches.
