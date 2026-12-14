---
title: Design a CDN for Video Delivery
summary: Serve well over 100 Tbps of evening-peak video from caches inside ISP networks, placing content before it's requested so nearly every byte is a local hit.
level: Hard
topics: [CDN, Caching, Consistent hashing, Prefetching, Traffic steering]
---

## Clarify requirements

**Interviewer:** Let's design the CDN that delivers video for a streaming service like Netflix. Assume the videos are already encoded and sitting in cloud storage.

**You:** OK. Is this a general-purpose CDN serving many customers' content, or a CDN dedicated to our own catalog? That changes almost everything about caching.

**Interviewer:** Dedicated to our own catalog. Think of Netflix's Open Connect.

**You:** Then the catalog is finite and known ahead of time, which a general CDN never gets. How big is it, and how often does it change?

**Interviewer:** Assume about 5 PB of encoded files globally across all codecs and bitrates. A country's catalog is a subset, a few PB. Maybe a few hundred new titles a week.

**You:** What's the traffic shape? Peak bandwidth, and how peaky is it?

**Interviewer:** About 200 Tbps at the global peak. Each region peaks in the evening, from roughly 7 p.m. to 11 p.m. local time, at about 3× its early-morning trough.

**You:** Where can we put servers? Only our own data centers, or inside ISPs?

**Interviewer:** You decide. Assume ISPs are open to hosting servers if it helps them.

**You:** It helps them a lot: Netflix traffic is a big share of their evening traffic, and if it comes from a box inside their network, it doesn't cross their paid transit links. So I'll design for servers embedded in ISPs, plus our own sites at internet exchange points. Who decides which server a client uses: DNS, anycast, or our application?

**Interviewer:** That's for you to propose.

**You:** And what does the client expect? I'll assume it fetches byte ranges or segments over HTTPS and can fail over between several URLs.

**Interviewer:** Yes.

**You:** So, to confirm:

- **Functional:** serve encoded video files over HTTPS to players; place content close to members before it's requested; steer each playback to a server that has the files and has capacity; fall back cleanly when a server or site fails; protect ISP links from our fill traffic at peak.
- **Non-functional:** ~200 Tbps peak; the large majority of bytes served from inside or next to the member's ISP; startup and rebuffering are the user-facing metrics; a single server or site failure is invisible to viewers.

**Interviewer:** Correct.

> **Coach:** "Dedicated or general-purpose?" is the question that unlocks this design. A known, finite catalog means you can push content proactively and treat a cache miss as a planning failure, not a normal event.

## Estimate scale

**You:** Let me size servers and storage.

| Quantity | Working | Result |
|----------|---------|--------|
| Peak egress | given | ~200 Tbps |
| Per-server throughput | modern flash server with 100–400 Gbps NICs, run at ~70% | ~100 Gbps realistic average |
| Servers at peak | 200 Tbps ÷ 100 Gbps | ~2,000 busy, ~4,000+ with headroom and N+1 |
| Concurrent streams | 200 Tbps ÷ ~5 Mbps | ~40M |
| Daily new content | a few hundred titles/week × ~50 GB per title | ~2–3 TB / day of fill per server |

**You:** What these tell me: throughput per server, not storage, is the hard constraint for the hottest content, so popular files must be spread across many servers. Netflix has presented publicly on pushing a single FreeBSD server to hundreds of Gbps, including TLS, using kernel TLS and careful memory bandwidth tuning, which is the kind of engineering this needs. Storage is the constraint for the long tail: a few PB can't fit in one ISP closet, so the tail lives at larger exchange-point sites. And fill traffic is small compared with serving traffic, so a nightly fill window is plenty.

**Interviewer:** Why does popularity matter so much?

**You:** Viewing is heavily skewed. A small fraction of the catalog's bytes, new releases and popular series, accounts for most of the streaming. If an embedded site holds the top 10–20% of bytes for its region, it can serve most of that region's traffic. The goal is to compute exactly which 10–20%.

## API design

**You:** Three interfaces: client to cache, control plane to cache, and cache health back to the control plane.

```text
Client -> cache (data plane):
  GET https://c17.isp-a.oca.example/v/{fileId}?o=...&e=...&sig=...
      Range: bytes=1048576-3145727
  -> 206 Partial Content (encrypted media bytes)

Control plane -> client (inside playback start):
  { "fileId": "f_88", "urls": [ "https://c17...", "https://c4...",
                                 "https://ix-ams-2..." ] }

Cache -> control plane (every ~10 s):
  { "cacheId": "c17", "egressGbps": 71, "cpu": 0.55, "health": "ok",
    "prefixes": [...BGP-learned...], "inventoryVersion": 3812 }
```

**You:** URLs are signed with an expiry, so a cache serves only requests our control plane authorized. The cache checks the signature locally with a shared key; there's no per-request call home.

## Data model

**You:** The control plane holds the map of who has what.

```text
caches       cacheId, siteId, tier (embedded | ix), ispAsn, capacityGbps,
             diskTB, flashTB, health, lastReportAt
prefix_map   ipPrefix -> [cacheId...]          (learned via BGP from ISPs)
popularity   region, fileId -> predicted bytes served tomorrow
placement    siteId -> {fileId -> [cacheIds]}   (desired state, versioned)
inventory    cacheId -> {fileId}               (actual state, reported)
```

**You:** This is small, tens of thousands of caches and millions of files, so it lives in a replicated database with the hot parts in memory in every steering instance. The key split is desired placement versus actual inventory: the steering service only sends clients to caches whose reported inventory contains the file.

## High-level design

**You:** Here's the overall shape: three tiers, filled top-down at night and read bottom-up all day.

```text
                     +---------------------------------+
                     | Cloud control plane             |
                     | popularity -> placement ->      |
                     | fill manifests; steering        |
                     +----+-------------------+--------+
                 fill     |                   | ranked URLs
              manifests   v                   v
 +--------------+   +--------------+    +-----------+
 | Origin       |-->| IX sites     |    |  Client   |
 | (object      |   | full regional|<---+  player   |
 |  storage)    |   | catalog, HDD |    +-----+-----+
 +--------------+   +------+-------+          |
                           | fill (off-peak)  | HTTPS range GETs
                           v                  v
                    +-----------------------------+
                    | Embedded caches in ISPs     |
                    | popular head, flash + HDD   |
                    +-----------------------------+
```

**You:** **Fill path:** every day the control plane predicts per-region popularity, computes the desired placement per site, and sends each cache a fill manifest. During that region's off-peak window, caches download what they're missing: exchange-point sites from origin storage, embedded caches from the exchange-point sites. Caches at the same site fill from each other, so a file crosses the ISP's upstream link once, not once per server.

**You:** **Serve path:** at playback start, the client's IP is matched against the BGP-learned prefixes to find the caches allowed to serve that network. Steering keeps those with the file in inventory and healthy, ranks them by proximity and load, and returns several URLs: usually two embedded caches and one exchange-point site. The client streams from the first and fails over down the list.

**Interviewer:** Why not just use DNS-based routing or anycast like other CDNs?

**You:** DNS sees the resolver, not the client, and knows nothing about which server holds which file. Anycast routes to the nearest site by network topology but can't balance on load or inventory, and TCP sessions can break when routes shift. Our steering knows the client's actual IP, the ISP's own routing via BGP, each cache's file inventory and its live load. Since we already have an API call at playback start, steering there costs nothing extra.

> **Coach:** Note how the client's prefix comes from BGP sessions with the ISP. That's how an embedded cache serves exactly the ISP's customers and nobody else, and interviewers like hearing that you know the routing layer, not only HTTP.

## Deep dive: Placement, cache hierarchy and prefetching

**Interviewer:** Let's go deeper on what goes where. How does a site with 20 servers decide which files each server holds?

**You:** Two decisions: which files the site holds, and which servers within the site.

**You:** **Which files:** rank files by predicted bytes served in the region tomorrow. The prediction combines recent viewing, release schedules (a season premiere tomorrow is going to be hot even with zero views today), and device mix (no point holding a codec few devices in the region decode). Fill the site's capacity from the top of that list. Everything below the cutoff is served from the exchange-point tier.

**You:** **Which servers:** consistent hashing of `fileId` onto the servers at the site. Each file maps to one server by default, so the site's total storage holds as many distinct files as possible. Popular files get extra replicas, on the next servers clockwise on the ring, in proportion to their predicted traffic, so no single server needs more than its share of throughput for one title. Consistent hashing also means adding or removing a server moves only about 1/N of the files.

**Interviewer:** Why not just LRU? It works for every other CDN.

**You:** Here's how the options compare for us.

| Policy | Behavior | Problem here |
|--------|----------|--------------|
| Pull-through LRU | Fetch on miss, evict least recently used | Misses happen at peak, on the expensive links; one-off views of old titles evict useful files |
| LFU / admission filter | Only cache after N requests | Better, but still reactive; first viewers of a new release miss |
| Proactive placement | Predict, then fill off-peak | Needs a good forecast; a surprise hit is under-replicated for a day |

**You:** Proactive placement wins because both its downsides are manageable. The forecast is good because the catalog and the release calendar are ours. And for surprise hits we can run an intraday fill: if a file's actual traffic runs well above forecast, the control plane schedules extra replicas, preferably from a peer cache at the same site, which doesn't touch the ISP's upstream link at all.

**Interviewer:** What about prefetching within a stream, like the next episode?

**You:** At the site level it's already handled: if episode 1 is hot, episode 2 is placed too. At the client level, the player can fetch the first few seconds of the next episode near the end of the current one, so autoplay starts instantly. Both work because the hierarchy makes the next bytes a local hit.

**Interviewer:** How do flash and HDD fit in?

**You:** By heat. Spinning disks give around 200 MB/s each, so a server with 36 drives tops out around 50–60 Gbps, and seeks hurt that badly when many streams read different files. Flash does many times that. So the hottest few percent of files go on flash servers or flash tiers, and the long tail goes on high-capacity HDD servers, mostly at exchange-point sites. The placement algorithm assigns a file to flash when its predicted throughput per GB is high.

> **Coach:** Comparing LRU with proactive placement, and saying when each is right, is the core of this question. Defaulting to LRU because "that's what CDNs do" misses the advantage of owning the catalog.

## Deep dive: Evening peaks, failures and ISP peering

**Interviewer:** It's 9 p.m. on a Friday and a huge series just launched. What happens?

**You:** The season was placed everywhere the night before with extra replicas, because the forecast knew it was launching. Steering sees every cache's live egress, and once a cache passes about 80% of its capacity it stops getting new sessions, so new plays go to the next cache at the site, then to another site in the same ISP, then to the exchange point. Existing sessions are never moved by the server; their buffers keep them stable.

**Interviewer:** And if an embedded site loses power?

**You:** The clients streaming from it see connection errors, and each immediately moves to the next URL in its list, typically the exchange-point site. With tens of seconds of buffer, most viewers don't notice. Steering marks the site unhealthy within one missed heartbeat, about 10 seconds, so new plays avoid it. The cost is that traffic which was inside the ISP now crosses the peering link at the exchange point, so we size exchange-point capacity and peering links to absorb the loss of the largest embedded site in each region.

**Interviewer:** What's in it for the ISP, and what can go wrong for them?

**You:** The ISP gets most of our traffic served from inside its network, off its transit and backbone, at no hardware cost. What can go wrong is our fill traffic competing with customers' traffic, so fills run only in a window the ISP agrees to, typically overnight, and are rate-limited. At exchange points we peer settlement-free; if a peering link is near capacity at peak, steering prefers embedded caches more aggressively or another exchange point. We also share capacity forecasts with large ISPs so they can plan port upgrades before launches.

**Interviewer:** How do you know the cache hierarchy is working?

**You:** The key metric is the share of bytes served from embedded caches versus exchange-point sites versus origin, per ISP. A drop in the embedded share means our forecast or capacity is wrong. I'd also watch per-cache egress against capacity, client-reported throughput and rebuffers per cache, TLS handshake errors, and fill completion before each window closes.

## Bottlenecks and trade-offs

**You:** Here's where it strains.

- **Server throughput:** the hottest title can exceed one server's NIC, so replicas scale with predicted traffic, not with storage.
- **Forecast misses:** a surprise viral title is served from exchange points for a few hours until intraday fill catches up. That's slower and costs peering capacity, but it doesn't fail.
- **Control plane outage:** clients that already have URLs keep streaming; caches keep serving without the control plane. New plays need steering, so it runs active-active in several cloud regions.
- **Security:** signed URLs with expiry, TLS everywhere, and content that is already DRM-encrypted, so a stolen cache disk yields only ciphertext.
- **Monitoring:** bytes per tier, egress versus capacity, fill success, client QoE per cache.

**You:** The trade-offs I chose: proactive placement over reactive caching, which needs a forecast but keeps peak traffic local; application steering over DNS, which needs a control plane call but uses real inventory and load; and hardware inside other companies' networks, which means less control over the environment in exchange for the shortest path to viewers.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: three tiers (origin, exchange-point sites with the full regional catalog, and embedded caches with the popular head), filled off-peak from a daily popularity forecast, with files spread across servers by consistent hashing and replicated by heat. A steering service uses BGP prefixes, inventory and load to give each client a ranked list of URLs, and clients fail over on their own. With more time, I'd forecast per ISP rather than per country, feed client QoE back into steering so that a cache with poor real-world throughput is ranked lower, and add finer intraday fills for live-like events such as a big premiere.

**Interviewer:** Good. That's time.

> **Coach:** The best extension here is closing the loop with client QoE. It shows you treat the player, not the server, as the source of truth for delivery quality.

## Cheat sheet

- **Core idea:** a dedicated CDN for a known catalog, so you place content before it's requested instead of caching on miss.
- **Numbers:** ~200 Tbps peak, ~100 Gbps per flash server, so thousands of servers; evening peak about 3× trough.
- **Tiers:** origin, then exchange-point sites (full regional catalog, HDD), then embedded ISP caches (popular head, flash).
- **Placement:** rank files by predicted bytes per region; consistent hashing within a site; extra replicas for hot files; intraday fill for surprises.
- **Steering:** BGP-learned prefixes plus inventory, health and load give ranked URLs; clients fail over down the list.
- **ISPs:** embedded caches save their transit; fills run in an agreed off-peak window.
- **Trap:** pull-through LRU with DNS routing, the general-purpose CDN design, which misses at peak on exactly the links you're trying to protect.
