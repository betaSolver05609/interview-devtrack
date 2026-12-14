---
title: Design Amazon Prime Video / Streaming Service
summary: Ingest, transcode, protect and stream a video catalog to millions of concurrent viewers worldwide, with fast start, no rebuffering and per-country licensing.
level: Hard
topics: [CDN, Adaptive bitrate, Transcoding pipelines, DRM, Blob storage, Geo-restriction]
---

## Clarify requirements

**Interviewer:** Let's design a video streaming service like Prime Video. Content comes in, gets processed, and customers watch it on their devices anywhere in the world.

**You:** OK. Who uploads content? Is this user-generated video like YouTube, or a licensed catalog that studios deliver?

**Interviewer:** Licensed catalog. Studios and our own productions deliver high-quality masters. No user uploads.

**You:** That changes a lot. Ingest volume is modest and we can take hours to process a title, but each title is expensive and has contracts attached. Is live streaming in scope, like sports?

**Interviewer:** Video on demand only. Mention live if you want, but don't design it.

**You:** What devices do we have to support? Phones and browsers only, or also smart TVs, game consoles and streaming sticks?

**Interviewer:** All of them. Including older smart TVs that are years out of date.

**You:** Do the license deals restrict titles by country, and do they come with DRM requirements, like "4K only on hardware-secured devices"?

**Interviewer:** Yes to both. A title can be available in the US but not in Germany, and availability windows have start and end dates. Studios require DRM, and the strictest rules apply to HD and 4K.

**You:** Scale: how many concurrent streams at peak, and how big is the catalog?

**Interviewer:** Plan for 10 million concurrent streams at peak globally, and a catalog of about 100,000 titles.

**You:** And what does "good" look like for the viewer? I'd assume time-to-first-frame under about 2 seconds and rebuffering in well under 1% of viewing time.

**Interviewer:** That's reasonable.

**You:** Then here's the list.

- **Functional:** ingest studio masters; transcode them into formats every device can play; stream with adaptive bitrate; enforce DRM and per-country, per-date availability; show personalized recommendations on the home screen.
- **Non-functional:** 10M concurrent streams; start under ~2 s and rebuffer ratio under ~0.5%; playback highly available (99.99%); masters stored durably forever; ingest latency of hours is fine.

**Interviewer:** Good, go on.

> **Coach:** "Licensed catalog or user uploads?" is the question that reshapes this design. It tells you ingest is a batch problem and delivery is the real problem, so you can spend the round on the CDN, DRM and playback path.

## Estimate scale

**You:** Delivery dominates, so I'll start there.

| Quantity | Working | Result |
|----------|---------|--------|
| Peak egress | 10M streams × ~5 Mbps average | ~50 Tbps |
| Playback starts | 10M streams, average session ~40 min | ~4k starts / sec, ~20k / sec at prime-time edges |
| Segment requests | 10M streams ÷ 4 s segments | ~2.5M requests / sec (video + audio roughly doubles it) |
| Catalog renditions | 100k titles × ~1.5 h × ~25 GB per hour of all renditions | ~4 PB |
| Masters | 150k hours × ~100 GB/hour mezzanine | ~15 PB |

**You:** What these say: storage is a few tens of petabytes, which an object store handles comfortably. The hard number is 50 Tbps of egress. No origin can serve that, so nearly every byte has to come from caches close to the viewer, and the origin should see only cache misses. That makes the cache hit ratio the single most important metric.

**Interviewer:** What hit ratio do you need?

**You:** Viewing is very skewed: a few thousand titles carry most of the hours on any given night. If the edge serves 95–98% of bytes, the origin tier sees 1–2.5 Tbps, which is a mid-tier caching problem, not an origin one. The long tail still needs to work, just with a slower first segment.

## API design

**You:** The client talks to a handful of control-plane calls. Video bytes come from the CDN, not from our APIs.

```text
GET  /v1/home?profileId=p1                     -> rows of titles (personalized)

POST /v1/playback/{titleId}
  body: { "profileId": "p1", "device": { "model": "...", "drm": "widevine-L1",
          "codecs": ["h264","hevc","av1"], "hdr": ["hdr10"], "maxRes": "2160p" } }
  200 -> { "manifestUrl": "https://cdn-a.../t123/main.mpd?token=...",
           "fallbackCdns": ["https://cdn-b..."], "licenseUrl": "...",
           "playbackSessionId": "ps_9" }
  403 -> NOT_AVAILABLE_IN_REGION | DEVICE_NOT_ALLOWED

POST /v1/license      (opaque DRM challenge from the device's CDM)
  -> license containing content keys, plus policy (expiry, HDCP level)

POST /v1/heartbeat    { playbackSessionId, positionSec, bitrate, rebuffers }
```

**You:** `POST /playback` is where every decision happens: entitlement, region, device capability and CDN choice. The heartbeat feeds resume position, concurrent-stream limits and quality-of-experience metrics.

## Data model

**You:** The main entities:

```text
titles        titleId, metadata, status (ingesting | ready)
renditions    titleId, codec, resolution, bitrate, keyId, path prefix
rights        titleId, country, windowStart, windowEnd, maxQuality
content_keys  keyId -> encrypted key material (in a KMS-backed key store)
watch_state   profileId, titleId, positionSec, updatedAt
```

**You:** Video segments, manifests and masters live in object storage such as S3, since they're immutable blobs read sequentially. Titles, renditions and rights are small, read-heavy and keyed by `titleId`, so a key-value store like DynamoDB with a cache in front works; `rights` is keyed by `(titleId, country)` so the playback check is one lookup. `watch_state` is write-heavy from heartbeats and keyed by `profileId`, which also suits a KV store partitioned by profile. Content keys sit in a separate, tightly access-controlled store encrypted under a KMS master key; only the license service can read them.

## High-level design

**You:** Here's the overall shape.

```text
 Studio masters                          Viewer devices
      |                                  |   ^ segments   ^ license
      v                                  |   |            |
 +-----------+    +----------------+     |  +-----+   +---------+
 | Ingest +  |--->| Transcode farm |     |  | CDN |   | License |
 | QC        |    | (chunked jobs) |     |  | edge|   | service |
 +-----------+    +-------+--------+     |  +--+--+   +----+----+
                          |              |     | miss      | keys
                          v              |     v           v
                  +---------------+      |  +-------+  +-----------+
                  | Package +     |----->|  | Mid-  |  | Key store |
                  | encrypt (CMAF)|      |  | tier  |  | (KMS)     |
                  +-------+-------+      |  +---+---+  +-----------+
                          v              |      |
                  +---------------+      |      |
                  | Object store  |<-----+------+ origin fetch
                  | (origin)      |      |
                  +---------------+      v
                                  +-------------------+   +-----------+
                                  | Playback API      |-->| Rights,   |
                                  | (entitle, geo,    |   | catalog,  |
                                  | device, CDN pick) |   | recs (KV) |
                                  +-------------------+   +-----------+
```

**You:** The **ingest path** is offline: a studio delivers a master, we run automated QC on it, transcode it into a ladder of renditions, package and encrypt them into segments, and write everything to object storage. Only when every required rendition passes checks does the title flip to `ready`. Then we pre-warm the CDN for anything we expect to be popular.

**You:** The **playback path**: the device calls `POST /playback`. The playback service checks the subscription, looks up rights for the viewer's country, filters the rendition list to what this device can decode and is allowed to receive, and returns a signed manifest URL on a chosen CDN plus the license URL. The player fetches the manifest, requests a license with the key IDs it finds there, and starts pulling segments from the edge, switching bitrate as bandwidth changes.

**Interviewer:** Why not let the device fetch a static manifest straight from the CDN and skip the playback service?

**You:** Because the manifest is where policy lives. A static manifest would list 4K renditions to a device that isn't allowed them, and it couldn't carry a short-lived token or a per-device CDN choice. I'd still keep the per-session part tiny: the service picks a pre-generated manifest variant, for example "HEVC up to 1080p, SDR", and signs a URL. That way manifests are still cacheable at the edge and the service does no per-segment work.

> **Coach:** Separating the control plane (a few small API calls per session) from the data plane (millions of segment fetches from the CDN) is the key structural point. Interviewers want to see that your APIs never sit in the path of video bytes.

## Deep dive: Transcoding and adaptive bitrate

**Interviewer:** Go deeper on transcoding. How does a master become something a phone on a train can play?

**You:** In three stages: encode, package and encrypt.

**You:** **Encode.** For each title we produce a bitrate ladder: say 240p at 300 kbps up to 1080p at 6 Mbps for H.264, a similar ladder in HEVC or AV1 at roughly 30–50% lower bitrates, and 4K HDR rungs for capable devices. Rather than one fixed ladder, I'd do per-title encoding: a cartoon looks perfect at half the bitrate an action film needs, so a quick complexity analysis picks the rungs. That saves real CDN bandwidth at 50 Tbps.

**You:** To make it fast and fault-tolerant, I'd split the master into chunks of 30–60 seconds, cut on scene boundaries, and encode each chunk as an independent job on a fleet of workers pulled from a queue. A two-hour film becomes a few hundred jobs per rendition, so it finishes in tens of minutes instead of many hours. Then we stitch the results. Every encoder uses closed GOPs with a keyframe exactly every segment duration, say every 4 seconds, aligned across all renditions. That alignment is what lets a player switch from 720p to 1080p at a segment boundary without a glitch.

**You:** **Package.** I'd package into CMAF, which is fragmented MP4 segments that both HLS and DASH can reference. We store one set of segments and generate two kinds of manifests: `.m3u8` for Apple devices and `.mpd` for everyone else. Without CMAF we'd store separate TS and MP4 copies and halve the cache efficiency.

**You:** **Encrypt.** Segments are encrypted with AES under Common Encryption. The `cbcs` scheme works with FairPlay, Widevine and PlayReady on modern devices, so one encrypted copy serves all three DRM systems. Older TVs that only support the `cenc` (CTR) scheme get a second, smaller packaging of the popular titles.

**Interviewer:** What happens when a chunk job fails halfway?

**You:** Each job is idempotent: input is `(titleId, rendition, chunk index)` and output goes to a deterministic object path, so a retry just overwrites. The queue's visibility timeout redelivers jobs from dead workers. After three failures a chunk goes to a dead-letter queue, the title stays in `ingesting`, and an operator sees it. Before publishing, an automated check decodes every rendition and compares quality scores like VMAF against thresholds, so a corrupt encode never reaches viewers.

**Interviewer:** And on the device side, how does adaptive bitrate actually choose?

**You:** The player keeps a buffer, typically 30–60 seconds once it's running. A simple throughput-based algorithm picks the highest rung below about 80% of recently measured bandwidth. Better ones, buffer-based like BOLA, also look at buffer level: with a full buffer it can afford to try a higher rung, and when the buffer is draining it drops fast. For fast start, the player begins at a low-to-middle rung chosen from the last session's bandwidth, so the first segment arrives in a few hundred milliseconds, then climbs. Shorter segments, 2–4 seconds, help start time and switching, at the cost of more requests.

> **Coach:** Keyframe alignment across renditions is the detail that proves you understand ABR. Without it, "switch bitrate at the next segment" doesn't work, and most candidates never mention it.

## Deep dive: DRM, geo-restriction and devices

**Interviewer:** Now the rules. How do you make sure a German viewer can't watch a US-only title, and a cheap TV doesn't get 4K keys?

**You:** Both are enforced at the two points where we hand something out: the manifest URL and the license. Segments themselves are encrypted, so they're useless without a license, which means the license server is the real gate.

**You:** **Geo-restriction.** At `POST /playback`, the service resolves the country from the request IP using a geo-IP database, and also checks the account's billing country. It looks up `rights(titleId, country)` and checks the date window. If there's no right, it returns 403 and never mints a manifest URL. The license server repeats the same check, because a manifest URL could be shared. As defense in depth, the signed CDN URL is short-lived (a few hours) and scoped to the title path, and the CDN can apply country blocking for the strictest titles.

**Interviewer:** VPNs?

**You:** Geo-IP providers flag known VPN, proxy and data-center ranges, and we'd deny playback from those for titles whose contracts demand it. It's a cat-and-mouse game, not a guarantee, and studios accept "reasonable measures". I'd also flag mismatches, like a US billing country, a German IP and a German-only title, for review.

**You:** **DRM and device tiers.** Each title has separate content keys per quality tier: one for SD, one for HD, one for UHD. The license request carries the device's DRM security level. For example, Widevine L1 means the keys and decoding stay in hardware, and L3 means software only. Policy says: L3 devices get only the SD key; HD needs L1 or equivalent and HDCP on the output; UHD needs L1 plus HDCP 2.2. Because tiers use different keys, a leaked SD key from a weak device can't unlock the 4K stream. The license itself carries an expiry and, for downloads, a rental window, so offline playback stops when the window closes.

**You:** **Device compatibility.** A device capability profile, sent by the app and checked against a server-side table of known models, drives manifest selection: codecs, max resolution, HDR formats and encryption scheme. An old TV gets "H.264 up to 1080p, `cenc`"; a new streaming stick gets "AV1 up to 2160p, HDR10, `cbcs`". Because those are a dozen or so pre-generated variants, they cache well. When a specific model misbehaves, we add an override in the table without shipping a new app.

**Interviewer:** What if the license service goes down?

**You:** Then nobody can start watching, so it gets the same availability treatment as the playback API: stateless instances in every region, keys cached in memory encrypted under the region's KMS key, and multi-region failover. Sessions already playing hold licenses valid for hours, so a short outage only blocks new starts.

## Deep dive: CDN delivery and global latency

**Interviewer:** You said 50 Tbps from caches. How do you lay that out globally?

**You:** As a cache hierarchy, with steering on top.

| Tier | Role | Typical hit |
|------|------|-------------|
| Edge (in ISPs or metro PoPs) | Serves viewers within a few ms | 90–95% of bytes |
| Regional mid-tier | Absorbs edge misses for a continent | Most of the rest |
| Origin shield | One cache in front of object storage | Collapses duplicate misses |
| Object store | Source of truth | Under 1% of bytes |

**You:** Popular titles live at the edge. A shield in front of the origin matters because when a new episode drops, a thousand edge servers miss at once. Request collapsing at the shield turns that into one origin read per segment.

**You:** For predictable spikes, like a new season of a big show at midnight, we **pre-position**: push the first few minutes of every rendition, and the full popular rungs, to edges in the target countries hours before release, during off-peak. Placing cache servers inside large ISPs, as Netflix publicly does with Open Connect, removes transit costs and latency; a design like this would likely use a mix of a commercial CDN such as CloudFront and embedded caches where volume justifies it.

**You:** **Steering.** The playback service picks the CDN and returns fallbacks. It uses real measurements from heartbeats: per ISP and region, which CDN is delivering the best throughput and the fewest errors right now. If an edge degrades, the player itself switches to the fallback host after a failed segment, without asking the server.

**Interviewer:** What about the long tail, an obscure title someone in New Zealand starts at 3 a.m.?

**You:** The first segments miss down to the origin, perhaps 200–400 ms extra. To hide that, the player starts on a low rung whose segments are small, and the mid-tier fetches ahead the next several segments the moment it sees the first request. After a minute of playback, the viewer can't tell. I'd accept slightly slower starts on the tail rather than pre-positioning 4 PB everywhere.

> **Coach:** Naming the shield and request collapsing answers the "new episode at midnight" question before the interviewer asks it. That's a thundering-herd problem, just at the cache layer.

## Bottlenecks and trade-offs

**You:** Here's where it strains.

- **Release-night spikes:** a big premiere can double traffic in minutes. Pre-positioning plus shield collapsing protect the origin; the playback API and license service autoscale ahead of announced releases.
- **Control-plane outage:** if the playback or license service fails, nobody can start watching. Both are stateless, multi-region and fronted by cached rights and keys. Already-playing sessions continue.
- **Hot keys:** the rights and title entries for a hit show are read by millions. They're small and immutable for hours, so they're cached in each service instance.
- **Recommendations:** the home screen is precomputed. A batch job trains models on watch history, generates candidate rows per profile nightly, and stores them in a KV store; a light online ranker reorders them with recent signals. If it fails, we serve "popular in your country", never an empty home screen.
- **Monitoring:** time to first frame, rebuffer ratio, average bitrate and playback failures, broken down by device model, ISP and CDN. A spike in failures for one TV model is usually a packaging or DRM problem, and that breakdown finds it in minutes.

**You:** What I traded away: storage for bandwidth (many renditions, per-title ladders); a second packaging for old devices in exchange for reach; slightly slower long-tail starts instead of replicating everything to the edge; and VPN blocking that's best effort, not airtight.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: masters are transcoded offline in parallel chunks into keyframe-aligned bitrate ladders, packaged once as CMAF and encrypted with per-tier keys. A small playback service enforces subscription, country rights and device capability, then hands out a signed manifest and a CDN choice, while a tiered CDN serves nearly all the bytes. Next, I'd add live streaming, which changes the pipeline to real-time encoding with low-latency segments. I'd add forensic watermarking so leaked 4K copies can be traced to an account. And I'd move CDN steering to a per-session model that learns from client throughput in real time.

**Interviewer:** Good. Let's stop there.

> **Coach:** Live streaming is the natural extension because it breaks the assumption that made this design easy: that you have hours to encode and can pre-position. Mentioning it shows you know where the design's boundaries are.

## Cheat sheet

- **Core idea:** offline transcode into a bitrate ladder; a thin playback control plane; a CDN serving almost all bytes.
- **Numbers:** 10M streams × 5 Mbps ≈ 50 Tbps; ~4 PB of renditions plus ~15 PB of masters; the target is 95%+ edge hit ratio.
- **ABR:** 2–4 s segments, keyframes aligned across renditions, start low and climb; per-title ladders save bandwidth.
- **One copy, many devices:** CMAF segments plus HLS and DASH manifests; `cbcs` encryption covers FairPlay, Widevine and PlayReady.
- **Rules:** geo and entitlement checked at both manifest and license; separate keys per quality tier, gated on device security level.
- **CDN:** edge, mid-tier and origin shield with request collapsing; pre-position big releases; multi-CDN steering with client fallback.
- **Trap:** putting your API in the path of video bytes, or forgetting that the license server, not the URL, is the real gate.
