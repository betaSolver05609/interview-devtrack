---
title: Design YouTube / Video Streaming Platform
summary: Accept hundreds of hours of uploads a minute, transcode them into adaptive-bitrate renditions, and stream to billions of viewers at hundreds of terabits per second.
level: Hard
topics: [Blob storage, CDN, Video transcoding, Adaptive bitrate streaming, Message queues, Caching]
---

## Clarify requirements

**Interviewer:** Let's design a video platform like YouTube: people upload videos and others watch them.

**You:** OK. Which flows matter most: upload and processing, playback, or the social side like comments and recommendations?

**Interviewer:** Upload, processing and playback are the core. Cover comments and recommendations, but briefly.

**You:** Is it on-demand only, or live streaming too?

**Interviewer:** On-demand only.

**You:** What's the scale? Upload volume and watch time?

**Interviewer:** Use public-ish numbers: about 500 hours of video uploaded every minute, and around a billion hours watched a day.

**You:** How quickly must an upload be watchable, and what playback experience do we promise?

**Interviewer:** A typical video should be watchable within minutes of upload, even if HD comes later. Playback should start in about 2 seconds and rarely stall, on any network.

**You:** What about consistency? If I upload and share the link immediately, or post a comment, must others see it instantly?

**Interviewer:** The uploader should see their own changes. Others can lag by seconds. View counts can be approximate.

**You:** So, to confirm:

- **Functional:** resumable uploads of large files; transcode into multiple resolutions and codecs; stream with adaptive bitrate; video metadata, comments and view counts; a recommendation feed.
- **Non-functional:** durable storage of originals, so we never lose an upload; playback start under ~2 s and a low rebuffer rate worldwide; a video becomes watchable within minutes; eventual consistency for counts, comments and recommendations; cost efficiency, because storage and bandwidth dominate the bill.

**Interviewer:** Yes.

> **Coach:** "Watchable in minutes, HD later" is a requirement worth pulling out early, because it justifies a staged transcoding pipeline rather than one long job per video.

## Estimate scale

**You:** Let me size storage, bandwidth and compute.

| Quantity | Working | Result |
|----------|---------|--------|
| Upload hours | 500 h/min × 1,440 | ~720k hours / day |
| Originals | 720k h × ~2.5 GB/h | ~1.8 PB / day |
| Renditions | ~6 resolutions × 2 codecs, ~1.5× original size in total | ~2.7 PB / day |
| Total new storage | | ~4.5 PB / day, ~1.6 EB / year |
| Concurrent streams | 1B h/day ÷ 24 h | ~42M avg, ~80M peak |
| Egress | 42M × ~2.5 Mbps avg bitrate | ~100 Tbps avg, ~200 Tbps peak |

**You:** These say three things. First, egress is the dominant problem: 200 Tbps can't come from a few data centers, so delivery has to be pushed deep into ISP networks. Second, storage grows by exabytes a year, so storage tiering matters, since most videos are rarely watched after their first weeks. Third, transcoding 30,000 hours of video an hour into a dozen renditions is a huge parallel compute job, so it must be chunked and distributed.

**Interviewer:** How much compute is transcoding, roughly?

**You:** If one core encodes one rendition at about real time, then 30,000 hours per hour × ~12 renditions is ~360,000 core-hours per hour, so hundreds of thousands of cores busy around the clock, more for slower codecs like VP9 or AV1. That's why large platforms invest in hardware encoders; Google has publicly described custom video transcoding chips for this.

## API design

**You:** The main calls:

```text
POST /v1/uploads                { "filename", "sizeBytes", "title"?, "privacy"? }
  -> { "uploadUrl": "https://upload.../u/abc", "videoId": "v_9f2" }
PUT  {uploadUrl}                Content-Range: bytes 0-8388607/5368709120
  -> 308 Resume Incomplete (Range: bytes=0-8388607) ... 200 when done

GET  /v1/videos/{videoId}       -> { title, status, durationS, manifestUrl, viewCount }
GET  {manifestUrl}              -> DASH .mpd / HLS .m3u8 (lists renditions + segments)
GET  {segmentUrl}               -> video bytes, served by CDN

POST /v1/videos/{videoId}/comments   { "text", "parentId"? }   Idempotency-Key
GET  /v1/videos/{videoId}/comments?cursor=...&sort=top
GET  /v1/feed?cursor=...        -> recommended videos
```

**You:** Upload is a resumable protocol: the client can query how many bytes the server has and resume from there, which matters for multi-gigabyte files on mobile networks. Segment URLs are signed with an expiry, so private videos can be served from the CDN without an auth call on every segment.

## Data model

**You:** Metadata and bytes are stored separately.

```text
videos     (Spanner / sharded SQL, key = videoId)
  videoId, ownerId, title, description, status (uploading|processing|ready|failed),
  durationS, privacy, renditions [ {codec, height, bitrateKbps, path} ], createdAt

comments   (wide-column store, partition = videoId, cluster = (score|ts, commentId))
view_counts (sharded counters, key = videoId)

blob store paths
  /originals/{videoId}                        (durable, cold tier after ~30 days)
  /renditions/{videoId}/{codec}_{height}p/seg_{n}.m4s
```

**You:** Video metadata needs transactions, for example updating status and renditions together when processing finishes, and has modest volume, so a strongly consistent store like Spanner or sharded MySQL by `videoId` works. Comments are append-heavy with reads by video, sorted, so a wide-column store partitioned by `videoId` fits. The bytes live in a blob store, which is Colossus in Google's case and S3 or GCS elsewhere, with erasure coding for durability at lower cost than 3× replication.

## High-level design

**You:** Here's the overall shape.

```text
 uploader                                                viewer
    | resumable upload                                     |  manifest +
    v                                                      |  segments
 +-----------+   +------------+                    +-------v--------+
 | upload    |-->| blob store |<--- renditions ----| CDN: ISP edge  |
 | frontends |   | (originals)|                    | caches + PoPs  |
 +-----+-----+   +-----+------+                    +-------+--------+
       | "uploaded"    |                                   | miss
       v               v                                   v
 +-----------+   +--------------+   segments    +------------------+
 | job queue |-->| transcoding  |-------------->| blob store       |
 | (DAG)     |   | workers      |               | (renditions,     |
 +-----------+   +------+-------+               |  origin shield)  |
                        | status                +------------------+
                        v
                 +--------------+     +-----------+   +----------------+
                 | metadata DB  |<--->| API / web |-->| comments, views|
                 | (videos)     |     | servers   |   | recommendations|
                 +--------------+     +-----------+   +----------------+
```

**You:** **Upload path:** the client gets a resumable upload URL and sends chunks of ~8 MB directly to upload frontends, which write them to the blob store. When the last byte lands, we verify the checksum, set the status to `processing`, and enqueue a transcoding job.

**You:** **Processing path:** workers split the original into segments, transcode each into every rendition in parallel, write segments and a manifest, extract thumbnails, and run content checks such as copyright fingerprinting and policy classifiers. The lowest renditions finish first, so the video flips to `ready` within minutes, and higher resolutions are added to the manifest as they complete.

**You:** **Playback path:** the watch page loads metadata from the API, then the player fetches the manifest and segments from the CDN. On a cache miss the edge goes to a regional cache, then to the origin shield in front of the blob store.

**Interviewer:** Why upload to your own frontends rather than a presigned URL straight to the object store?

**You:** Either works. A presigned URL to S3 or GCS is the simpler choice for most companies. Our own frontends at the edge let users upload to a nearby point of presence over a short round trip, then move the bytes over our backbone. That speeds uploads for far-away users, and gives us a hook for early validation, like rejecting a file that isn't video after the first chunk.

> **Coach:** Walking three separate paths, upload, processing and playback, keeps this question manageable. Candidates who draw one big diagram and describe it all at once tend to skip the processing path, which is where the interesting design is.

## Deep dive: Transcoding pipeline

**Interviewer:** Let's go deeper on transcoding. A 3-hour 4K upload: how does it become streamable in minutes?

**You:** By splitting it. Encoding the whole file serially would take hours. Instead the job is a DAG:

1. **Probe:** read the container, codec, resolution, frame rate and duration.
2. **Split:** cut the original into chunks of ~10–30 s at keyframe (GOP) boundaries. Cutting at keyframes means each chunk can be decoded independently.
3. **Encode fan-out:** for each chunk × each rendition, one task. A 3-hour video is ~500 chunks × 12 renditions ≈ 6,000 independent tasks spread over thousands of cores.
4. **Package:** stitch encoded chunks into 2–6 s streaming segments in fMP4 for DASH and HLS, and write manifests.
5. **Side tasks:** thumbnails, audio tracks, captions via speech recognition, and copyright and policy checks.

**You:** Priority matters: tasks for 360p and 480p run first, so the video can go live at low quality quickly. 4K tasks run at a lower priority on spare capacity. Popular channels' uploads can get higher priority.

| Option | How | Trade-off |
|--------|-----|-----------|
| One worker per video | encode whole file | simple, but hours of latency; a crash loses everything |
| Chunked, parallel (chosen) | per-chunk tasks in a DAG | minutes of latency; must handle chunk boundaries and stitching |
| Per-title tuning | analyze complexity, then choose the bitrate ladder | saves 20–40% bandwidth on simple content; extra analysis pass |

**Interviewer:** What if a worker dies mid-task?

**You:** Tasks are idempotent: the output path is deterministic, `videoId/rendition/chunk_n`, and a task writes to a temp key then renames on success. The scheduler gives each task a lease; if the lease expires, another worker reruns the task. After three failures the task goes to a dead-letter queue and the video is marked partially failed, but renditions that succeeded still serve. Because a task is ~30 s of video, a retry wastes very little work.

**Interviewer:** And a corrupt or malicious file?

**You:** Decoding runs in a sandbox with CPU and memory limits, since video decoders are a classic attack surface. The probe step rejects files with impossible dimensions or durations before we fan out thousands of tasks.

## Deep dive: Adaptive streaming and global delivery

**Interviewer:** Now playback. How does adaptive bitrate work, and how do you deliver 200 Tbps?

**You:** **ABR:** every rendition is cut into segments aligned on the same timestamps, so the player can switch between them at any segment boundary. The manifest lists each rendition's resolution, bitrate and segment URLs. The player starts with a lowish rendition so the first frame appears fast, then chooses each next segment based on measured throughput and buffer level. A buffer-based rule works well: if the buffer is below ~10 s, pick a rendition well under measured bandwidth; if it's above ~30 s, step up. Short segments of 2–4 s adapt faster; longer ones compress slightly better and mean fewer requests.

**You:** **Delivery:** a three-tier cache.

- **ISP-embedded edge caches:** servers placed inside ISP networks. Google publicly documents this as Google Global Cache. A viewer's segments usually come from inside their own ISP, which is how you serve hundreds of terabits without saturating peering links.
- **Regional PoPs:** larger caches that fill the edge on a miss.
- **Origin shield:** a small number of caches in front of the blob store, so a miss storm from thousands of edges turns into one origin read per segment.

**You:** Popularity is extremely skewed: a small fraction of videos produces most of the watch time. Popular videos sit at the edge; the long tail is served from regional caches or origin. For predictable hits, like a big creator's new upload, we can pre-push the first segments to edges.

**Interviewer:** A video goes viral in 10 minutes. Doesn't every edge miss at once and hit origin?

**You:** Each tier collapses concurrent misses for the same segment into one upstream fetch, so 10,000 viewers asking an edge for segment 1 cause one fetch to the regional tier. The regional tier does the same toward the shield. So origin sees at most one request per segment per shield, a few per segment in total. DNS or anycast steering can also move viewers off an overloaded edge to the next nearest one.

**Interviewer:** What about storage cost for exabytes of old video?

**You:** Tier it by access. After a video's views drop below a threshold, its renditions move to cheaper, denser storage, and we can delete rarely used renditions, such as an old codec, and re-create them on demand from the original. Originals go to cold erasure-coded storage after ~30 days. We never delete originals, because they're the only thing we can't regenerate.

> **Coach:** "Collapse concurrent misses at every tier" answers the viral-video pushback in one sentence. It's the same request-coalescing idea at each layer, and naming it precisely beats waving at "the CDN handles it".

## Bottlenecks and trade-offs

**You:** Other pieces and pressure points:

- **Comments:** written to the comment store partitioned by `videoId`; a viral video's partition is hot, so top comments are cached and served from cache, and writes are rate-limited per user. The uploader reads their own write from the primary.
- **View counts:** each view is an event into a stream; an aggregator increments sharded counters every few seconds. Spam views are filtered before they count, which is why public counts can lag.
- **Recommendations:** a two-stage system, which YouTube has described publicly: candidate generation narrows millions of videos to hundreds using embeddings of watch history, then a ranking model orders them by predicted watch time. Results are precomputed per user and refreshed online.
- **10× spike:** playback absorbs it at the edge; transcoding absorbs upload spikes through the queue, with priority keeping low-res renditions fast.
- **Monitoring:** time to first frame, rebuffer ratio, edge hit rate, egress per tier, transcoding queue depth and time-to-ready per video.

**You:** The trade-offs: chunked transcoding gives fast availability at the cost of pipeline complexity; low-res first means some videos briefly lack HD; and eventual consistency for counts and comments keeps the hot path cheap.

## Wrap-up

**Interviewer:** What would you improve?

**You:** To recap: resumable uploads into durable blob storage, a chunked DAG transcoding pipeline that publishes low resolutions first, segment-aligned DASH and HLS renditions for adaptive bitrate, and a three-tier cache with ISP-embedded edges that collapses misses at every tier. Metadata lives in a consistent store, comments and counts are eventually consistent, and recommendations are precomputed per user. Next I'd add per-title and per-scene encoding to cut bandwidth, AV1 for devices that decode it in hardware, and predictive prefetching so the next recommended video's first segments are already cached on the device.

**Interviewer:** Good.

## Cheat sheet

- **Core idea:** upload once, transcode into many segment-aligned renditions in parallel, and serve them from caches inside ISPs.
- **Numbers:** 500 h uploaded per minute ≈ 720k h/day ≈ 4.5 PB/day; ~42M concurrent streams ≈ 100–200 Tbps egress.
- **Transcoding:** split at keyframes into ~10–30 s chunks; chunk × rendition tasks; low-res first; idempotent tasks with leases.
- **ABR:** 2–6 s segments, player picks each next segment by buffer level and measured throughput.
- **Delivery:** ISP edge, regional PoP, origin shield; coalesce concurrent misses at every tier.
- **Cost:** tier storage by popularity; never delete originals, renditions can be regenerated.
- **Trap:** one serial transcode job per video, or assuming a generic CDN alone can carry hundreds of Tbps.
