---
title: Design a CDN
summary: Serve customers' content from 150 edge locations at up to 10 Tbps, routing users to a nearby healthy edge, shielding origins, and purging content worldwide in seconds.
level: Easy
topics: [CDN, Caching, Anycast routing, Cache invalidation, Origin shielding]
---

## Clarify requirements

**Interviewer:** Design a content delivery network. Customers point their domains at us, and we serve their content to users around the world from servers close to them.

**You:** OK. What content are we serving? Static assets like images, JS and CSS, video segments, or also dynamic API responses?

**Interviewer:** Static assets and video segments. Dynamic content passes through to the origin, but you don't need to optimize it.

**You:** How quickly must content change when a customer updates it? Is relying on TTLs enough, or do they need an explicit purge, and how fast?

**Interviewer:** Both. TTLs from `Cache-Control`, plus a purge API that should take effect globally within a few seconds.

**You:** What scale are we targeting?

**Interviewer:** About 10,000 customers, 150 points of presence, peak around 5 million requests a second and 10 Tbps of egress.

**You:** Do we terminate TLS for customers' own domains, like `static.shop.com`?

**Interviewer:** Yes. Customers upload certificates or we issue them.

**You:** And when a customer's origin is slow or down, should we keep serving stale content?

**Interviewer:** If they've allowed it, yes.

**You:** Here's my summary.

- **Functional:** route each user to a nearby healthy edge; serve from cache, fetching from the customer's origin on miss; honor `Cache-Control`; purge by URL, by prefix and by tag within seconds; TLS for custom domains; per-customer caching rules; serve stale on origin errors when allowed; logs and analytics per customer.
- **Non-functional:** 5M req/sec and 10 Tbps peak; low added latency, so most users are within ~20–30 ms of an edge; high availability, so a whole POP can fail without users noticing; origin traffic kept to a small fraction of requests.

**Interviewer:** That's it.

> **Coach:** Asking about purge speed and stale-on-error up front tells the interviewer you know a CDN's hard parts are freshness and protecting the origin, not just "put a cache near users".

## Estimate scale

**You:** Let me check that the numbers hang together.

| Quantity | Working | Result |
|----------|---------|--------|
| Average object served | 10 Tbps ÷ 5M req/sec | ~250 KB (video segments pull this up) |
| Per POP | 10 Tbps ÷ 150, but skewed | ~70 Gbps avg; big metros ~500 Gbps |
| Servers in a big POP | 500 Gbps ÷ ~40 Gbps per server, 2× headroom | ~25 servers |
| Cache per server | 512 GB RAM + ~50 TB NVMe | big POP ≈ 1.2 PB of cache |
| Origin traffic | at 95% hit ratio | 250k req/sec spread over 10k origins |

**You:** What this tells me: each server is network-bound, so it should serve mostly from RAM and fast SSD, with zero-copy sends. A big POP has about a petabyte of cache, which holds most customers' hot sets but not their long tails. And at a 95% hit ratio, origins still see 250k requests a second in total. Some customers' origins are small, so origin shielding matters as much as edge caching.

## API design

**You:** The data plane is just HTTP. The customer-facing control plane looks like this:

```text
PUT  /v1/properties/{id}
  { "hostnames": ["static.shop.com"], "origin": "origin.shop.com",
    "rules": [ { "path": "/img/*", "ttlSec": 86400 },
               { "path": "/api/*", "cache": false } ],
    "staleIfErrorSec": 3600, "shield": "us-east" }    -> 200

POST /v1/purge   Idempotency-Key: ...
  { "propertyId": "p1", "urls": [...] }  | { "prefix": "/img/" }
                                         | { "tags": ["product-42"] }
  -> 202 { "purgeId": "pg_9", "status": "propagating" }
GET  /v1/purge/{purgeId} -> { "status": "done", "popsAcked": 150 }
```

**You:** Tag purge relies on the origin sending a header like `Surrogate-Key: product-42 category-7` with each response, so a customer can invalidate every page showing product 42 in one call.

## Data model

**You:** Two separate planes.

```text
control plane (Postgres, replicated; source of truth)
  properties(id, customer_id, hostnames, origin, rules_json, version)
  certificates(hostname, cert, encrypted_key, expires_at)
  purges(id, property_id, selector, seq, created_at)

edge cache entry (per server, RAM index + NVMe objects)
  key: property_id + normalized URL + Vary-relevant headers
  value: body, headers, fetched_at, ttl, etag, surrogate_keys
```

**You:** Configs and purges need strong ordering and are small, so a relational database with a replicated log is fine. They're pushed out to the edges, never read on the request path. Cache entries are big binary blobs with a hot subset, so each edge server keeps an in-memory index with the hottest bodies in RAM and the rest on NVMe. A shared store like Redis would add a network hop to every request and couldn't hold a petabyte.

## High-level design

**You:** Here's the overall shape.

```text
 user --DNS/anycast--> nearest healthy POP
                       +------------------------------------------+
                       | edge POP                                 |
                       |  L4 load balancer                        |
                       |    |                                     |
                       |    v                                     |
                       |  edge servers: TLS, rules, cache lookup  |
                       |    | miss: consistent hash on cache key  |
                       |    v                                     |
                       |  owning server in POP (RAM + NVMe)       |
                       +----+-------------------------------------+
                            | miss
                            v
                 +---------------------+   miss   +------------------+
                 | shield POP (one per |--------->| customer origin  |
                 | origin region)      |          +------------------+
                 +---------------------+
 control plane: configs, certs, purges --push--> every POP
 every POP --logs--> Kafka --> analytics, billing
```

**You:** **Request path:** the user resolves `static.shop.com`, which is a CNAME to our domain, and reaches a nearby POP. Any edge server terminates TLS and applies the property's rules. It builds the cache key and hashes it to find which server in the POP owns that key, so each object is stored once per POP instead of 25 times. On a hit, the owner serves it. On a miss, the request goes to the customer's **shield POP**, and only if the shield also misses does it reach the origin. The response is cached at the shield and at the edge on the way back.

**You:** **Control path:** config changes and purges are written to the control plane and pushed to every POP, which I'll cover in the invalidation deep dive.

**Interviewer:** Why hash within a POP? Why not let every server cache what it serves?

**You:** With 25 servers each caching independently, the POP's effective capacity is one server's worth, and the long tail would miss constantly. Hashing makes the POP act as one big cache. The cost is an extra hop inside the POP, under a millisecond. For the few hottest objects, every server also keeps a small local copy, so one viral object doesn't overload the server that owns it.

## Deep dive: Routing users to the right edge

**Interviewer:** How does a user reach the nearest healthy POP?

**You:** Two main options.

| Approach | How | Strength | Weakness |
|----------|-----|----------|----------|
| GeoDNS | DNS answers with the IP of a POP near the resolver | fine-grained control; can steer for load | sees the resolver's location, not the user's; failover waits for DNS TTL |
| Anycast | every POP announces the same IP prefix via BGP; the internet routes to the nearest | instant failover when a POP withdraws its route; absorbs DDoS across POPs | less control; BGP's "nearest" is by network hops, not latency |

**You:** I'd use **anycast as the base**, with DNS steering on top. Anycast means if a POP fails, it stops announcing the route and traffic moves to the next nearest POP within seconds, with no DNS caches to wait out. It also spreads a DDoS across all POPs instead of concentrating it. Where anycast routes badly, such as a user in one country being sent across an ocean because of an ISP's peering, DNS can hand out POP-specific addresses, using the EDNS Client Subnet hint for the user's real location and real latency measurements from clients.

**Interviewer:** Anycast and TCP: what if routes change mid-connection and packets land at a different POP?

**You:** That's the known risk. In practice BGP routes are stable for minutes to hours, and most HTTP requests and video segments finish in seconds, so broken connections are rare. Clients retry on reset. For very long downloads, a POP can redirect to its own unicast address. Within a POP, the L4 load balancer uses consistent hashing on the connection's 5-tuple, so server changes inside a POP don't break connections either.

**You:** Health: each POP monitors its servers and withdraws its anycast route if capacity falls below a threshold. A central system watches POP load and can shift traffic by changing BGP announcements or DNS answers before a POP saturates.

## Deep dive: Origin shielding and cache efficiency

**Interviewer:** A customer's origin is two small servers. How do you protect it?

**You:** Three layers.

1. **Shield tier:** every edge miss for that customer goes to a single shield POP near the origin, not directly to the origin. Without it, 150 POPs each miss on a new object, so the origin sees 150 requests. With it, the origin sees one.
2. **Request collapsing:** if 1,000 users ask the same POP for an uncached object at once, only the first request goes upstream; the rest wait on that fetch. The shield does the same across POPs. A new video segment for a live stream is exactly this case.
3. **Stale serving:** with `stale-while-revalidate`, an expired object is served immediately while one background request refreshes it. With `stale-if-error`, if the origin returns 5xx or times out, we keep serving the stale copy for the allowed window, up to an hour here. The origin going down becomes invisible to users for cached content.

**You:** For hit ratio I'd also **normalize cache keys**: sort query parameters, drop ones the customer marks as irrelevant like tracking IDs, and only include headers named in `Vary`. A `Vary: User-Agent` from the origin would otherwise create thousands of copies of one file, so we normalize it to a few device classes. And I'd use an **admission policy**: an object is written to SSD only on its second request within a time window. Roughly half of objects are requested once and never again, and writing them would wear SSDs and evict useful content.

**Interviewer:** What if the shield POP itself fails?

**You:** Each shield has a designated backup shield in a nearby region. Edges fall back to it, and if both are down, they go to origin directly with collapsing still on. That's degraded, not broken.

> **Coach:** Request collapsing is the detail that turns "we have a cache" into "we protect the origin". Mention it whenever an interviewer asks about cache misses under load.

## Deep dive: Purging in seconds

**Interviewer:** A customer published a wrong price image. How does the purge reach 150 POPs in a few seconds?

**You:** The control plane writes the purge with a global, monotonically increasing sequence number and publishes it on a fan-out bus to every POP, through a few regional relays, so it's not 150 direct connections from one place. Each POP applies the purge to all of its servers and acknowledges with the sequence number. The purge API reports "done" when all POPs have acknowledged, typically in 1–3 seconds.

**You:** How a POP applies it depends on the selector. A URL purge deletes one key. Prefix and tag purges can't scan a petabyte, so each server keeps an index from surrogate key to cache keys, and for prefixes it records a rule "anything under `/img/` fetched before sequence 9123 is stale" and checks it lazily at lookup time. I'd default to **soft purge**: mark entries stale rather than deleting them, so we can still serve them under `stale-if-error` if the origin breaks right after a deploy.

**Interviewer:** A POP was partitioned from the control plane for 10 minutes. Then what?

**You:** That's why the sequence number matters. A POP that reconnects asks for every purge after its last acknowledged sequence and applies them all before it rejoins anycast. If it was gone too long to catch up, longer than the purge log's retention, it flushes its cache and comes back cold, with shields absorbing the refill. A POP that can't confirm it's current must not serve, or it could serve the wrong price for hours.

**You:** I'd also tell customers that the best invalidation is not needing one: versioned asset URLs like `app.3f9a1c.js` with a one-year TTL, keeping purges for mistakes.

## Bottlenecks and trade-offs

**You:** Here's what could hurt.

- **Hot objects:** a viral object goes to one owning server per POP; local replication of the top objects on every server spreads it.
- **Origin overload after a mass purge:** a purge of a whole site turns 150 POPs cold at once. Soft purge plus collapsing plus shields keep the origin's load at roughly one request per object.
- **DDoS:** anycast spreads it across POPs; rate limits per client IP and per property, plus SYN cookies, handle the rest at the edge.
- **10× spike:** a big live event. Pre-position content at shields, and anycast plus DNS steering spread load across neighboring POPs.
- **Certificates:** 10,000 customers' certificates loaded per POP, selected by SNI, with automated renewal well before expiry.
- **Monitoring:** hit ratio per customer and POP, origin request rate and errors, purge propagation time, p99 time to first byte, and POP capacity headroom.

**You:** Trade-offs I chose: anycast's fast failover over DNS's precise control, with DNS as the correction; soft purge with eventual global convergence in seconds, instead of synchronous purge; refusing to serve from a POP that's behind on purges, which costs availability in that POP for correctness.

## Wrap-up

**Interviewer:** What would you add with more time?

**You:** To recap: users reach the nearest healthy POP by anycast, with DNS steering where routing is poor. Inside a POP, consistent hashing makes the servers act as one RAM-plus-NVMe cache. Misses go through a per-origin shield tier with request collapsing and stale serving, so origins see a tiny fraction of traffic. Purges fan out with sequence numbers, so lagging POPs catch up before serving. Next, I'd add edge compute so customers can run small functions at the POP for things like A/B tests and auth checks. I'd add image optimization at the edge, resizing and converting to WebP or AVIF per device. And I'd add real-user latency measurements to steer routing automatically.

**Interviewer:** Good. Thanks.

## Cheat sheet

- **Core idea:** anycast to a nearby POP; the POP acts as one big cache via consistent hashing; a shield tier protects origins.
- **Numbers:** 5M req/sec, 10 Tbps, ~250 KB average object; big POP ≈ 25 servers, ~1 PB cache; at 95% hits, origins see ~250k req/sec in total.
- **Routing:** anycast for fast failover and DDoS absorption; DNS steering with EDNS Client Subnet to fix bad routes.
- **Origin protection:** shield POP, request collapsing, `stale-while-revalidate` and `stale-if-error`.
- **Hit ratio:** normalize cache keys and `Vary`; admit objects to SSD on the second request.
- **Purge:** sequence-numbered fan-out, acknowledged by every POP in 1–3 s; soft purge; tags via `Surrogate-Key`; a lagging POP catches up before serving.
- **Best practice:** versioned URLs with long TTLs, so purges are for mistakes.
- **Trap:** a central cache store like Redis for edge content; it adds a hop and can't hold a petabyte per POP.
