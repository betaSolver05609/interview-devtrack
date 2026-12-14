---
title: Design Netflix / Video Streaming Service
summary: Stream a licensed catalog to hundreds of millions of devices worldwide with fast startup and no rebuffering, while video bytes stay off the cloud.
level: Hard
topics: [CDN, Adaptive bitrate streaming, Video transcoding, DRM, Blob storage]
---

## Clarify requirements

**Interviewer:** Let's design a video streaming service like Netflix. Members pick a title and it plays on whatever device they have.

**You:** OK. Netflix has a lot of surface area, so let me find the core. Is the focus the playback path, from pressing play to bytes on screen, plus how content gets into the system? Or should I also design browsing, recommendations and billing?

**Interviewer:** Playback and content ingestion. Treat recommendations, search and billing as existing services you can call.

**You:** Is the catalog studio-supplied on-demand content only, or do we also need live events or user uploads?

**Interviewer:** On-demand only. Content comes from studios and our own productions. Ignore live.

**You:** What's the scale? Members, peak concurrent streams, and catalog size?

**Interviewer:** Around 250 million member accounts. Peak concurrency is about 30 million streams, mostly in the evening in each time zone. Assume about 20,000 titles, and counting episodes, roughly 100,000 hours of content.

**You:** Which devices? I'm asking because device variety decides how many encodings and DRM systems we carry.

**Interviewer:** Everything: smart TVs going back ten years, game consoles, iOS, Android, browsers, set-top boxes.

**You:** What are the quality targets? I'd think in terms of time to first frame and rebuffer rate.

**Interviewer:** Startup under 2 seconds at p90, and rebuffering on well under 1% of plays. Up to 4K HDR where the device and plan allow it.

**You:** And content protection: studios will require DRM, and probably limits like concurrent streams per account and regional licensing?

**Interviewer:** Yes. Licenses vary by country, and the plan caps how many streams an account can run at once.

**You:** Then here's what I've got.

- **Functional:** ingest studio masters and make them playable on every device class; start playback of a title for a member, enforcing region license, plan quality and stream-count limits; adapt quality to the network during playback; resume where the member left off.
- **Non-functional:** p90 startup under 2 s, rebuffer ratio under 1%; around 30M concurrent streams at peak; the play button is highly available, so degraded beats down; DRM for every premium stream; ingestion can take hours, it's offline.

**Interviewer:** That's the scope.

> **Coach:** The device question is the one that earns credit here. Ten-year-old TVs that only decode H.264 and new phones that decode AV1 mean the same title must exist in several codec families, and that drives storage, encoding cost and manifest logic later.

## Estimate scale

**You:** Bandwidth first, because it's what makes video different from every other system.

| Quantity | Working | Result |
|----------|---------|--------|
| Peak egress | 30M streams × ~5 Mbps average | ~150 Tbps |
| Segment requests | 30M streams ÷ 4 s segments | ~7.5M requests / sec |
| Play starts | 30M streams ÷ ~1 h average session, ×3 for peak bursts | ~25k / sec |
| Encoded storage | 100k hours × ~60 GB/hour (all codecs, rungs, audio, subs) | ~6 PB |
| Masters | 100k hours × ~200 GB/hour (mezzanine quality) | ~20 PB |

**You:** Three things fall out of this. First, 150 Tbps can't come from a cloud region; even buying it as cloud egress would cost more than the content. The video bytes have to come from caches inside or next to ISP networks. Second, the control plane is modest: 25k play starts a second is a normal microservice workload. Third, the encoded catalog is only about 6 PB, so a few hundred large-disk servers could hold the whole thing. That means we can push the catalog to the edge ahead of time instead of pulling on cache miss.

**Interviewer:** 6 PB sounds small for Netflix.

**You:** It's an order-of-magnitude figure. The point stands even at 20 PB: the catalog is finite and known in advance, unlike user-generated video, so proactive placement is possible.

## API design

**You:** The client-facing API is small. Video bytes are plain HTTP GETs to cache servers, not API calls.

```text
POST /v1/playback/start
  { "profileId": "p_42", "titleId": "t_9001", "episodeId": "e_3",
    "device": { "model": "tv-xyz-2019", "codecs": ["avc","hevc"],
                "drm": "playready", "hdr": ["hdr10"], "maxRes": "2160p" } }
  200 -> { "sessionId": "s_7", "manifestUrl": "...", "licenseUrl": "...",
           "cdnUrls": ["https://oca-12.isp.example/...", "https://oca-3..."],
           "resumeAtSec": 1834 }
  403 -> not licensed in region / plan / too many streams

POST /v1/drm/license          (opaque DRM challenge from the device CDM)
  -> license bytes containing content keys, bound to sessionId

POST /v1/playback/heartbeat   (every ~30 s)
  { "sessionId": "s_7", "positionSec": 1864, "bitrateKbps": 5800 }
```

**You:** The heartbeat does three jobs: it saves resume position, it keeps the concurrent-stream lease alive, and it reports quality-of-experience data.

## Data model

**You:** The main entities, with the store chosen by how each one is accessed:

```text
titles          titleId, metadata, regionAvailability{country -> window}
encodes         titleId, codec, rung (res, kbps), drmKeyId, fileUrl, size
                -- one row per downloadable file; ~hundreds per title
device_profiles model -> codecs, drm system, hdr, max resolution
streams         accountId -> active sessions {sessionId, deviceId, expiresAt}
bookmarks       profileId, titleId -> positionSec, updatedAt
content_keys    keyId -> AES key   (key management service, HSM-backed)
```

**You:** Titles, encodes and device profiles are small, read-heavy and change rarely, so they sit in a replicated database and are cached in memory in every playback service instance; something like EVCache, which Netflix has written about, fits here. Active streams per account need atomic check-and-add with expiry, so a strongly consistent key-value store keyed by `accountId`, with TTL leases refreshed by heartbeats. Bookmarks are high-write, per-profile time series, partitioned by `profileId` in Cassandra. Content keys live in a dedicated key service and never leave it except inside a DRM license.

## High-level design

**You:** Here's the overall shape. The control plane runs in the cloud; the data plane is a separate CDN inside ISPs.

```text
  device
   |  1. start / license / heartbeat          3. GET video segments
   v                                               |
 +---------------+                                 v
 | API gateway   |                     +-----------------------+
 +-------+-------+                     | Edge caches in ISPs   |
         |                             | (Open Connect style)  |
         v                             +-----------+-----------+
 +---------------+   2. pick caches     ^          ^ nightly fill
 | Playback svc  |-----> Steering ------+          |
 +--+----+----+--+                         +-------+--------+
    |    |    |                            | Origin object  |
    |    |    +--> License / key svc       | storage        |
    |    +-------> Stream-limit store      +-------+--------+
    +------------> Catalog + encodes cache         ^
                                                   |
 studio master --> Ingest --> Encoding DAG --> Package + encrypt
```

**You:** The **playback path**: the device calls `playback/start` with its capability profile. The playback service checks the title is licensed in the member's country, the plan allows the requested quality, and the account is under its stream limit. It then filters the encodes down to what this device can decode and is allowed to play, asks the steering service for a ranked list of caches that hold those files and are healthy and close to the member's network, and returns a manifest, cache URLs and a license URL. The device's DRM module sends a license challenge, gets keys, and starts fetching segments directly from the edge cache.

**You:** The **ingest path**: a studio delivers a master, often an IMF package with ProRes or JPEG 2000 video, to object storage. An encoding workflow inspects it, splits it into chunks, encodes every rung of every codec family in parallel, checks quality, packages it into fragmented MP4 with DASH or HLS manifests, and encrypts it. Finished files land in origin storage, and the CDN control plane schedules them onto edge caches.

**Interviewer:** Why does the playback service return specific cache URLs? Why not use DNS like a normal CDN?

**You:** DNS only sees the resolver's address, which may be far from the member, and it can't know which cache actually holds this title's files. Our service knows the member's IP, can map it to the ISP's network, and knows exactly which caches hold which files and how loaded they are. Returning several ranked URLs also gives the client instant failover: if the first cache is slow, it switches to the second without another round trip. Netflix's Open Connect works this way publicly: the control plane on AWS steers each play to specific appliances.

> **Coach:** Separating the control plane (cloud, small, request/response) from the data plane (CDN, enormous, plain HTTP) is the single most important idea in this question. Say it early and keep the two apart in your diagram.

## Deep dive: Startup time, adaptive bitrate and buffering

**Interviewer:** Let's go deeper on playback quality. How do you hit 2-second startup and keep rebuffering low?

**You:** Startup is a chain of round trips, so I'd count them and cut them.

1. `playback/start`: one call to the cloud. We precompute the allowed encodes per title and device profile so this is a cache lookup, not a computation. Target under 200 ms.
2. License: the DRM challenge can be sent in parallel with fetching the first segment, because the segment can download while keys arrive.
3. First segment: from a cache inside the member's ISP, the round trip is typically 10–30 ms, not the 100+ ms to a distant data center.

**You:** We also start at a conservative bitrate, say 1–2 Mbps, so the first few seconds of video arrive in a few hundred milliseconds, and we start rendering once about 2 seconds are buffered. Some clients could also prefetch the manifest and license for the title a member is hovering over, but I'd treat that as an optimization.

**Interviewer:** Once it's playing, how does the client pick the bitrate?

**You:** There are three families of adaptive bitrate (ABR) algorithms.

| Approach | Signal | Weakness |
|----------|--------|----------|
| Throughput-based | Measured download speed of recent segments | Noisy on Wi-Fi and mobile; oscillates |
| Buffer-based | Seconds of video in the buffer | Slow to ramp up from an empty buffer |
| Hybrid / model-based | Both, plus predicted throughput | More complex to tune per device |

**You:** I'd use a hybrid: throughput estimates during startup when the buffer is empty, then mostly buffer occupancy in steady state. Netflix co-authored a well-known paper on buffer-based adaptation for exactly this reason: throughput estimates are noisy, and the buffer is the thing that actually predicts a stall. The rule is roughly: below 10 s of buffer, pick conservatively; above 30 s, it's safe to step up a rung; never jump more than one or two rungs at a time, because visible quality swings annoy viewers more than slightly lower but steady quality. The buffer target is large, around 60–240 s depending on device memory, because on-demand content lets us read far ahead.

**Interviewer:** What if the cache the client is using gets slow mid-stream?

**You:** The client already has the ranked list of cache URLs. If segment downloads stall or error, it retries the same byte range against the next cache. Because the buffer holds tens of seconds of video, a switch that takes one or two seconds is invisible to the viewer. That's why a big buffer and multiple URLs matter more than any single cache being perfectly reliable.

**You:** Device compatibility shows up here too. Each title is encoded in several codec families: H.264 for old devices, HEVC or VP9 for most current ones, AV1 for the newest, each with HDR variants where relevant. The manifest we return lists only the rungs the device can decode and the plan allows, so the ABR logic never has to know about device quirks.

**Interviewer:** And the rungs themselves: is it one fixed ladder like 235 kbps up to 16 Mbps for everything?

**You:** No. A fixed ladder wastes bits on simple content like animation and starves complex content like grainy action scenes. Netflix publicly moved to per-title, and later per-shot, encoding: for each title, encode at many resolution and bitrate points, measure quality with a perceptual metric like VMAF, and keep the ladder points on the quality-versus-bitrate curve's upper edge. A cartoon might reach top quality at 1.5 Mbps; a film with heavy grain might need 8 Mbps. That directly reduces rebuffering, because members on slow connections get better quality per bit.

> **Coach:** Interviewers listen for the buffer as the real control signal. Candidates who only say "the client measures bandwidth and switches quality" are describing the problem, not the solution.

## Deep dive: Global delivery and DRM

**Interviewer:** Now the 150 Tbps. Walk me through delivery, and where DRM fits.

**You:** The bytes come from a purpose-built CDN, in the style of Netflix's Open Connect. Netflix supplies cache appliances free to ISPs, which install them inside their networks; Netflix also runs larger clusters at internet exchange points. For the ISP, this takes Netflix traffic off its expensive transit and peering links. For us, the bytes travel the shortest possible path, which means fewer stalls.

**You:** Three mechanisms make it work.

- **Proactive fill:** we know the catalog and can predict tomorrow's popularity per region from viewing history and release schedules. Every night, during that region's off-peak window, caches download the files they'll need. Popular titles go everywhere; the long tail sits on larger storage caches at exchange points. On-demand cache misses still work, but they're the exception, not the plan.
- **Steering:** caches announce over BGP which IP prefixes they serve. The steering service combines that with each cache's file inventory, health and current load, and ranks caches for each play request.
- **Client failover:** as above, ranked URLs plus a deep buffer.

**Interviewer:** What happens at 9 p.m. when a new season drops and everyone in a country presses play at once?

**You:** That's the case proactive fill is built for. The season's files are placed on every relevant cache before release, so launch night is all cache hits. Steering spreads load across caches in the same ISP; when an embedded cache is near capacity, steering sends new sessions to the next one, or to the exchange-point cluster. Existing sessions keep their caches. The control plane, at 25k starts per second or a few times more on a launch night, scales horizontally behind the gateway, with circuit breakers (Netflix's Hystrix popularized the pattern) so that a slow dependency like the bookmark store degrades into "start from the beginning" rather than "can't play".

**You:** DRM next. Every file is encrypted once with AES under the Common Encryption standard, using a content key per title and quality tier, so 4K keys are separate from SD keys. Using the `cbcs` mode, the same encrypted file can be decrypted by Widevine, PlayReady and FairPlay devices, so we don't store three copies. The caches only ever hold ciphertext; they never see keys. When the device requests a license, the license service checks the session is valid and then returns only the keys for the tiers that device's security level is allowed. A browser with software-only DRM might get keys up to 720p, while a TV with hardware-backed DRM gets 4K keys.

**Interviewer:** And the stream limit?

**You:** On `playback/start`, we do an atomic conditional write into the account's stream set: add this session if the count is below the plan's limit. Each session is a lease with a TTL of a couple of minutes, renewed by heartbeats. If a device crashes without stopping, its lease expires and the slot frees itself. If the stream-limit store is unavailable, I'd fail open and allow playback, since blocking every member costs far more than a few extra streams for a few minutes.

> **Coach:** "Fail open on the stream limit" is the kind of explicit trade-off interviewers want. Name the business cost of each failure mode, not just the technical behavior.

## Bottlenecks and trade-offs

**You:** Here's where it strains and what I'd do.

- **Cache capacity at peak:** watch egress per cache, and if a region trends toward saturation, add appliances or shift the long tail to exchange-point clusters. Steering keeps headroom by not filling any cache past about 80% of its network capacity.
- **Control plane outage:** run it active-active in several cloud regions; a failed region's traffic shifts to the others. Playback start depends on as few services as possible, each behind a fallback.
- **Encoding backlog before a launch:** ingest is offline and parallel, but a late master before a global premiere is a real risk, so premieres get priority in the encoding queue.
- **Old devices:** each new codec adds storage and encoding cost. We keep H.264 for the long tail of devices and add newer codecs only where the bandwidth saving pays for the extra encoding.
- **Monitoring:** play starts per second by region and device (a sudden drop is the best single alarm), startup time, rebuffer ratio, cache errors and license failures.

**You:** The deliberate trade-offs: we store many encodings per title to save bandwidth and support every device; we precompute and pre-place rather than react; and we accept that stream limits and resume positions can be briefly wrong in favor of always being able to play.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: a cloud control plane decides what a device may play and which caches to use, and a purpose-built CDN inside ISPs serves encrypted, per-title-optimized files that were placed there before anyone asked. The client adapts bitrate from its buffer and fails over between caches. With more time, I'd add offline downloads with persistent licenses and expiry rules, per-device ABR tuning learned from QoE data, and a more precise fill model that predicts popularity per ISP rather than per country.

**Interviewer:** Good. That's time.

## Cheat sheet

- **Core idea:** a small cloud control plane (authorize, pick encodes, pick caches, issue keys) and a huge separate data plane of caches inside ISPs.
- **Numbers:** 30M concurrent × ~5 Mbps ≈ 150 Tbps; ~25k play starts/sec; encoded catalog in single-digit PB, so it can be pre-placed.
- **Delivery:** proactive nightly fill based on predicted popularity, steering via BGP plus cache inventory and load, ranked URLs for client failover.
- **ABR:** start low for fast startup, then drive bitrate mainly from buffer level; large buffers make cache switches invisible.
- **Encoding:** per-title ladders measured with VMAF, several codec families for device coverage.
- **DRM:** encrypt once with CENC `cbcs`, keys per quality tier, license service gates 4K keys by device security level.
- **Trap:** routing video through cloud servers or relying on DNS alone. The bytes must come from caches next to the viewer, chosen by a service that knows what they hold.
