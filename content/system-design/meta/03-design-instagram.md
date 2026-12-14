---
title: Design Instagram
summary: Let users post photos and videos that appear in followers' ranked feeds and a personalized Explore page, while processing 100M uploads a day and serving media from a CDN.
level: Hard
topics: [Blob storage, CDN, Fan-out, ML ranking, Content moderation, Sharding]
---

## Clarify requirements

**Interviewer:** Let's design Instagram. Users post photos and videos, follow each other, and see a feed. There's also Stories, Explore and search.

**You:** That's a lot of product for 45 minutes. Can I propose a focus? I'd cover posting media end to end, the home feed, and Explore in depth, and touch on Stories and search briefly. Does that work?

**Interviewer:** Yes, that's the right focus.

**You:** For posting: photos and videos both? What limits on video length?

**Interviewer:** Both. Feed videos up to 60 seconds for this design. Up to 10 items per post.

**You:** What's the scale? Daily users, uploads per day, and how often people open the app?

**Interviewer:** 500 million daily users, 100 million new posts a day, each user opens the feed around 10 times a day.

**You:** When I post, how quickly must followers see it, and must the post be visible to me immediately?

**Interviewer:** To you, right away. Followers within a minute or so.

**You:** Content moderation: does a post have to pass checks before it's visible to anyone, or can we publish and review after?

**Interviewer:** What would you do?

**You:** A tiered approach: a fast automated check on upload that blocks the clear-cut cases, like known abusive images matched by hash, before the post is visible. Everything else publishes immediately and gets deeper classification in the background, with removal if it fails. Blocking every post on a slow model would hurt upload latency for the 99% of posts that are fine.

**Interviewer:** Agreed.

**You:** Last one: is Explore a separate surface with content from accounts you don't follow?

**Interviewer:** Yes. It's discovery, personalized per user.

**You:** Summary:

- **Functional:** upload photos and short videos with captions; follow users; a ranked home feed of followed accounts; a personalized Explore grid of non-followed content; Stories that expire after 24 hours; search by user and hashtag; likes and comments.
- **Non-functional:** feed loads under 200 ms p95 server-side; images load fast worldwide; posts visible to followers within ~1 minute; media is never lost once the upload succeeds; moderation blocks clear violations before publishing.

**Interviewer:** Good.

> **Coach:** Proposing a focus in the first minute is the right move for a "design all of Instagram" prompt. Interviewers expect you to cut scope; trying to cover every feature evenly leaves you shallow everywhere.

## Estimate scale

**You:** Some quick numbers.

| Quantity | Working | Result |
|----------|---------|--------|
| Uploads | 100M / day ÷ 86,400 | ~1.2k / sec avg, ~3k / sec peak |
| Feed loads | 500M × 10 / day | ~60k / sec avg, ~150k / sec peak |
| Media stored per post | original ~3 MB + 4 resized renditions ~1 MB; video far more | assume ~5 MB average |
| Storage growth | 100M × 5 MB | ~500 TB / day, ~180 PB / year |
| Image egress | 5B feed loads × ~10 images × ~150 KB | ~7.5 PB / day, ~700 Gbps avg |

**You:** What this tells me: metadata is small and ordinary, a few thousand writes a second. The heavy parts are media bytes. 180 PB a year means storage tiering matters, and nearly a petabit a day of egress means a CDN isn't optional; it's the main serving path. Processing 3k uploads a second, each producing several renditions, is a large but embarrassingly parallel worker fleet.

## API design

**You:** Uploads go straight to storage, not through our API servers.

```text
POST /v1/media/uploads            { "type": "image", "bytes": 3145728 }
  200 -> { "uploadId": "u_77", "uploadUrl": "https://upload.../u_77?sig=..." }

PUT  <uploadUrl>                  (raw bytes, resumable in chunks)

POST /v1/posts
  body:    { "uploadIds": ["u_77"], "caption": "...", "location": "..." }
  headers: Idempotency-Key
  201 ->   { "postId": "2938471029384710", "status": "processing" }

GET  /v1/feed?cursor=...&limit=12
GET  /v1/explore?cursor=...&limit=24
```

**You:** The upload URL is a short-lived signed URL, so 3 MB images don't tie up API servers. The post is created in a `processing` state and flips to `live` once renditions exist.

## Data model

**You:** Metadata and media are stored separately.

```text
users       user_id, username, bio, is_private
posts       post_id (64-bit, time-sortable), author_id, caption,
            media_keys[], status (processing|live|removed), created_at
follows     (follower_id, followee_id), created_at  + reverse index
feed_inbox  user_id -> [(post_id, author_id)] newest first, capped ~500
likes       (post_id, user_id) ; like_count kept in sharded counters
media       blob store: /{media_key}/{rendition}.jpg|.mp4
```

**You:** Posts and users are relational and sharded by ID. Instagram has written publicly about sharding Postgres with 64-bit IDs made of a millisecond timestamp, a logical shard ID and a per-shard sequence. IDs are time-sortable, and the shard is encoded in the ID itself, so there's no lookup table. I'd use that scheme and shard `posts` by `author_id`'s logical shard, so a profile grid is one shard. `feed_inbox` is a "latest N for a user" list, which suits Cassandra or Redis lists. Media goes in an object store with 11 nines of durability, fronted by a CDN.

## High-level design

**You:** Here's the overall shape.

```text
 client --signed PUT--> +--------------+  event  +-----------------+
   |                    | Object store |-------->| Media pipeline  |
   |                    | (originals)  |<--------| resize/transcode|
   |                    +------+-------+ renders | hash-match      |
   |                           |                 +--------+--------+
   |                           v CDN pull                 | media ready
   |                    +--------------+                  v
   |<-- images/video ---|     CDN      |         +-----------------+
   |                    +--------------+         | Post service    |
   |                                             | (sharded PG)    |
   | POST /posts, GET /feed                      +--------+--------+
   +-----------> API gateway ----------------+            | PostLive
                     |          |            |            v
                     v          v            |      +-----------+
              +-----------+ +-----------+    |      | Kafka     |
              | Feed svc  | | Explore   |    |      +-----+-----+
              | + ranking | | svc       |    |            v
              +-----+-----+ +-----------+    |   +-----------------+
                    |                        |   | Fan-out workers |
                    +----> feed_inbox <------+---| + moderation ML |
                                                 +-----------------+
```

**You:** **Post path:**

1. The client gets a signed URL and uploads the original straight to the object store, resuming in chunks on a flaky mobile connection.
2. The client calls `POST /posts` with the upload IDs. The post row is written as `processing`, and the author sees it at once with a local preview.
3. The object store emits an event. The media pipeline resizes images into a few widths (around 150, 320, 640 and 1080 px), transcodes video, and runs a hash match against known-abuse databases.
4. When renditions are written, the post flips to `live` and a `PostLive` event goes to Kafka.
5. Fan-out workers push `(post_id, author_id)` into followers' feed inboxes. Accounts with millions of followers are skipped and pulled at read time instead. In parallel, heavier moderation classifiers score the post.

**You:** **Feed path:** the feed service reads the viewer's inbox, adds recent posts from the large accounts they follow, filters removed posts and blocked authors, ranks, and returns post metadata with CDN URLs. The client picks the rendition that fits its screen, and the CDN serves the bytes.

**Interviewer:** How does ranking work for the home feed?

**You:** A two-stage ranker. A cheap model scores the ~500 candidates, then a heavier model predicts like, comment, save, share, and time spent on the top ~100, and a weighted sum orders them. Features include how often the viewer interacts with the author, post age and early engagement. A diversity pass stops one account from filling the screen. If ranking times out, we fall back to reverse chronological, which is always a valid feed.

**Interviewer:** And Stories?

**You:** Same upload pipeline, but stored with a 24-hour TTL, and served as a "tray" of followed accounts with active stories, ordered by closeness. Story media goes to a cheaper storage class and is deleted at expiry; the tray is a small per-user list built from a fan-out like the feed's.

> **Coach:** Walk the media path and the metadata path separately. Interviewers want to see that the API servers never touch image bytes and that the post isn't "live" until its renditions exist.

## Deep dive: Media processing at scale

**Interviewer:** Let's go deeper on processing. 3,000 uploads a second, each fanning out to several renditions. How do you run that?

**You:** As a queue-driven worker fleet with idempotent steps.

- **Trigger:** object-store events go to a queue partitioned by `media_key`. Each message is a job: "produce renditions for `u_77`".
- **Workers:** stateless containers. Images go to CPU workers with libvips, which is several times faster and lighter on memory than ImageMagick for resizing. Video goes to separate GPU-backed workers, because one 60-second video can take as long as hundreds of images, and we don't want it blocking the image queue.
- **Outputs:** each rendition is written under a deterministic key, `/{media_key}/640.jpg`. If a worker dies mid-job, the queue redelivers it and the retry overwrites the same keys. No duplicates and no coordination needed.
- **Completion:** a small job-state record tracks which renditions exist. When all are present, we flip the post to `live`. After 3 failed attempts, the job goes to a dead-letter queue and the user sees "upload failed, retry".

**Interviewer:** Why not generate renditions on demand, at the CDN?

**You:** Both are valid. Here's how I'd compare them.

| Approach | Pros | Cons |
|----------|------|------|
| Eager: render all sizes at upload | Predictable read latency; first viewer never waits | Stores sizes nobody requests |
| Lazy: resize on first CDN miss | Only stores what's used; new sizes need no backfill | First request is slow; a viral post's first second hammers the resizer |

**You:** I'd go eager for the 3–4 sizes that the apps always request, since nearly every post gets viewed at those sizes, and lazy for rarer sizes, cached at the CDN after the first request.

**Interviewer:** 180 PB a year is expensive. How do you control it?

**You:** Three levers. First, modern encodings: storing renditions as WebP or AVIF saves roughly 25–50% over JPEG at the same visual quality, and we serve JPEG only to clients that need it. Second, tiering: views of a post drop off sharply after a few days, so after ~30 days, originals move to a cold, cheaper storage class, while renditions stay warm since old posts on profiles still get viewed. Third, erasure coding instead of 3× replication for cold data cuts raw storage overhead from 3× to about 1.4×, at the cost of slower reconstruction. Facebook's published Haystack and f4 papers describe exactly this split between hot and warm photo storage.

**Interviewer:** Where does moderation fit in?

**You:** In two tiers, as we agreed. Synchronous, in the pipeline before `live`: perceptual-hash matching against known child-abuse and terrorist content databases, which takes milliseconds per image. Asynchronous, after publishing: nudity, violence and spam classifiers on the image and caption. A high-confidence violation is removed automatically; a borderline score goes to a human review queue prioritized by how fast the post is spreading. Removal sets `status=removed`, which the feed filters at read time, and purges the CDN URLs.

> **Coach:** The eager vs lazy table, and choosing a mix, is the kind of reasoned trade-off that scores well. So is mentioning a concrete cost lever like erasure coding instead of just saying "use cold storage".

## Deep dive: Explore ranking

**Interviewer:** Now Explore. How do you pick 24 posts from billions for a specific user?

**You:** The same funnel shape as any large recommender: retrieve a few thousand candidates cheaply, then rank them with increasingly expensive models. Instagram has published a description of Explore along these lines, but I'll describe the general design.

1. **Candidate retrieval:** start from accounts the user has recently engaged with, the "seeds". For each seed, find similar accounts using embeddings learned from co-engagement (accounts that the same people interact with end up close together). An approximate nearest-neighbor index returns similar accounts in milliseconds, and we take their recent popular posts. Add a few other sources: trending posts in the user's region, topics they engage with. That's ~5,000 candidates.
2. **Filtering:** remove posts from followed accounts, already-seen posts, anything moderation flagged or that's borderline, and anything from accounts that blocked the viewer.
3. **First-pass ranking:** a small model scores all candidates, keeping ~500.
4. **Main ranking:** a deep multi-task model predicts like, save, share, comment, and the probability of a "see fewer" action. A weighted value function combines them.
5. **Final blend:** diversity rules (no more than one post per author per screen, a mix of topics and formats).

**Interviewer:** How does this stay fresh? A post from 10 minutes ago won't have embeddings or engagement history.

**You:** Account embeddings are what's retrieved, not post embeddings, so a new post from a known account is eligible immediately. Post engagement features come from a streaming pipeline, Kafka into Flink, updating counts every minute. For brand-new accounts with no embedding, the cold-start path relies on content features: image and caption embeddings computed at upload time.

**Interviewer:** What about cost? You're running deep models for every Explore open.

**You:** Explore results can be precomputed in part. Candidate retrieval can run as a batch job each few hours for active users, storing the candidate pool. Only the final ranking runs at request time. And the request size is small: 24 tiles per page, with the next page prefetched. That keeps live inference to a few hundred heavy scores per request.

## Bottlenecks and trade-offs

**You:** Main risks:

- **CDN cache misses on viral posts:** a post shared by a huge account gets millions of views in minutes. A tiered CDN, edge then regional shield then origin, means the origin sees at most one request per region per rendition.
- **Processing backlog:** a spike, like a major event, can back up the image queue. Posts stay in `processing` longer, and the author still sees their local preview. Workers autoscale on queue depth, and video can be throttled first to protect image latency.
- **Hot shards:** a celebrity's profile and like counter are hot. Counters are sharded and summed on read. Large accounts are pulled at read time, not fanned out.
- **Moderation lag:** async classification means a violating post can be visible for seconds to minutes. That's the explicit trade-off for upload latency, mitigated by the synchronous hash check for the worst content.
- **Monitoring:** upload success rate, time from upload to `live` p99, fan-out lag, feed p95, CDN hit ratio, ranking fallback rate and moderation queue age.

**Interviewer:** What if a whole region's object store becomes unavailable?

**You:** Originals are replicated to a second region asynchronously, within minutes. Reads fail over to the other region through the CDN's origin configuration, so viewers barely notice. Uploads in flight to the failed region fail and the client retries against the other region with a new signed URL. Media uploaded in the last few minutes may not have replicated yet, so it's briefly unavailable, but not lost: within a region the store already spans several data centers, so a region outage is an availability problem, not a durability one. I'd accept that window rather than pay for synchronous cross-region writes on every upload.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: media goes directly to an object store, a queue-driven pipeline produces renditions and runs a fast hash check before the post goes live, the CDN serves all bytes, followers get posts via hybrid fan-out into a ranked feed, and Explore is a retrieval-then-ranking funnel using account embeddings. With more time I'd add search with an inverted index over usernames and hashtags plus typo tolerance, smarter tiering based on per-object access logs, and on-device image compression before upload to cut bandwidth on slow networks.

**Interviewer:** Good, thanks.

> **Coach:** The extensions follow from weaknesses you already named, like storage cost and upload bandwidth. That's what makes a wrap-up sound grounded rather than like a feature list.

## Cheat sheet

- **Core idea:** separate metadata (small, sharded SQL) from media (huge, object store plus CDN); posts go live only when renditions exist.
- **Numbers:** ~3k uploads/sec peak, ~150k feed loads/sec peak, ~500 TB/day of new media, ~700 Gbps of image egress.
- **Pipeline:** signed direct uploads, queue-driven idempotent workers, deterministic output keys, a separate video fleet, a dead-letter queue after retries.
- **Cost:** WebP/AVIF, cold tier for originals after ~30 days, erasure coding instead of 3× replication.
- **Feed:** hybrid fan-out, two-stage ranking, chronological fallback.
- **Explore:** seed accounts, embedding ANN retrieval, filters, light then heavy ranker, diversity.
- **Moderation:** synchronous hash match before live, async classifiers plus human review after.
- **Trap:** routing media bytes through API servers, or blocking every upload on slow ML models.
