---
title: Design a News Feed / Timeline
summary: Build each user's home feed from the posts of everyone they follow in under 200 ms, without melting down when a celebrity with 50M followers posts.
level: Medium
topics: [Fan-out, Caching, Ranking, Hot keys, Message queues]
---

## Clarify requirements

**Interviewer:** Let's design the home news feed for a social network. Users follow other users, and when they open the app they see recent posts from the people they follow.

**You:** OK. Is the graph one-directional, like Twitter follows, or mutual, like Facebook friends? It changes the shape of the follower distribution.

**Interviewer:** One-directional follows. Most users have a few hundred followers, but some accounts have tens of millions.

**You:** Is the feed purely reverse-chronological, or ranked by relevance?

**Interviewer:** Ranked. Recency matters a lot, but engagement and how close you are to the author matter too.

**You:** What's the scale? Daily actives, how often they open the feed, and how often they post?

**Interviewer:** 500 million daily actives. Each opens the feed about 10 times a day. Around 100 million new posts a day.

**You:** How fresh does it need to be? If someone I follow posts, how quickly must I see it?

**Interviewer:** Within a few seconds for normal accounts. A bit longer is OK if it's unavoidable.

**You:** And when I post, must I see my own post at the top immediately?

**Interviewer:** Yes. People think the app is broken otherwise.

**You:** Last one: is posting itself in scope, like media upload, likes and comments? Or just assembling the feed?

**Interviewer:** Focus on assembling and serving the feed. Assume posts and media are stored by another service; likes and comment counts are just signals you can read.

**You:** Then here's what I have.

- **Functional:** follow/unfollow; publish a post; fetch a ranked home feed with cursor pagination; new posts from followees appear within seconds; my own posts appear immediately.
- **Non-functional:** feed fetch p99 under 200 ms; highly available, since a stale feed beats an error; eventual consistency is fine for the feed (a post appearing 5 s late is OK), but the follow graph and posts are durable; must handle accounts with tens of millions of followers.

**Interviewer:** That's it.

> **Coach:** The "do I see my own post" question is small but it prevents a classic bug: with asynchronous fan-out, an author's own feed is updated as late as everyone else's. Naming it early shows you've thought about what the user actually perceives.

## Estimate scale

**You:** Let me size the reads and the fan-out.

| Quantity | Working | Result |
|----------|---------|--------|
| Feed reads | 500M × 10 / 86,400 s | ~58k / sec avg, ~150k / sec peak |
| Posts | 100M / 86,400 s | ~1.2k / sec avg, ~3k / sec peak |
| Fan-out inserts | 100M posts × ~200 avg followers | ~20B / day, ~230k / sec avg |
| Feed cache | 500M users × 500 entries × 16 bytes | ~4 TB |

**You:** Three takeaways. Reads outnumber posts about 50 to 1, which argues for precomputing feeds. But precomputing means 230k cache inserts a second on average, and the average hides the tail: one post from a 50M-follower account is 50 million inserts by itself. And 4 TB of feed cache is fine across a Redis cluster of a few dozen large nodes, as long as we store only post IDs, not post bodies.

**Interviewer:** Why only IDs?

**You:** Because a post is shown in hundreds of feeds. If we copy the body into each feed, an edit or delete means rewriting hundreds of copies, and the cache grows from 4 TB to hundreds of TB. IDs plus a timestamp are 16 bytes; we hydrate the bodies from a post cache at read time.

## API design

**You:** Three calls carry it.

```text
GET  /v1/feed?cursor=<opaque>&limit=20
  200 -> { "items": [ { "postId", "author", "text", "media", "likeCount",
                        "createdAt" } ], "nextCursor": "..." }

POST /v1/posts            headers: Idempotency-Key
  { "text": "...", "mediaIds": ["m_1"] }
  201 -> { "postId": "p_9f2", "createdAt": ... }

PUT    /v1/users/{id}/following/{targetId}     -> 204
DELETE /v1/users/{id}/following/{targetId}     -> 204
```

**You:** The cursor is opaque because with ranking, "page 2" isn't just "older than timestamp X". It encodes a session ID that points at the ranked list we computed for page 1, so scrolling doesn't show duplicates when new posts arrive mid-scroll.

## Data model

**You:** Four stores, each matched to its access pattern.

```text
posts        (post_id PK, author_id, text, media_refs, created_at)
             -> Cassandra/DynamoDB, key post_id; write once, read by id

follows      (follower_id, followee_id, created_at)
             -> two tables: following by follower_id, followers by followee_id

user_posts   (author_id, created_at DESC, post_id)
             -> author's own timeline; used for pull-based celebrities

feed:{uid}   Redis sorted set: member=post_id, score=created_at, cap 500
```

**You:** The follow graph is stored twice because we query it both ways: "who do I follow" when reading, "who follows me" when fanning out. Both are partitioned by the first column, so each query is a single-partition range scan. A celebrity's follower list is huge, so we page through it in chunks of a few thousand rather than loading it all. Post IDs are Snowflake-style, so they're time-ordered and sort without a lookup.

## High-level design

**You:** Here's the overall shape.

```text
  client
    |  POST /posts                        GET /feed
    v                                        v
 +-----------+   post event  +-------+   +-----------+   +-----------+
 | Post      |-------------->| Kafka |   | Feed      |-->| Ranking   |
 | service   |               +---+---+   | service   |   | service   |
 +-----+-----+                   |       +--+-----+--+   +-----------+
       |                         v          |     |
       v                  +------------+    |     v
 +-----------+            | Fan-out    |    |  +-------------+
 | Post store|            | workers    |    |  | Post cache  |
 | user_posts|            +-----+------+    |  | (hydration) |
 +-----------+                  |           |  +-------------+
                                v           v
                         +--------------------------+  +------------+
                         | Feed cache (Redis ZSETs) |  | Follow     |
                         | feed:{uid} -> post IDs   |  | graph      |
                         +--------------------------+  +------------+
```

**You:** **Write path:** the post service stores the post, appends it to `user_posts`, and publishes a `PostCreated` event to Kafka, partitioned by author. Fan-out workers consume it, page through the author's followers, and `ZADD` the post ID into each follower's feed set, trimming each to 500 entries. The post service also writes the post into the author's own feed synchronously, which covers "I see my post immediately".

**You:** **Read path:** the feed service reads the user's precomputed set from Redis, merges in recent posts from any celebrities they follow (more on that in a moment), filters out deleted posts, blocked authors and muted words, sends the few hundred candidates to the ranking service, hydrates the top 20 from the post cache, and returns them with a cursor.

**Interviewer:** What if a user hasn't opened the app in three months? Is their feed still being updated?

**You:** It shouldn't be. Fan-out to inactive users is pure waste. I'd only fan out to users active in the last ~30 days and let their feed keys expire. When a dormant user comes back, we rebuild their feed on the fly from `user_posts` of their followees. That's slow, maybe a second, but it happens once and then normal fan-out resumes. That alone cuts fan-out volume a lot, since a good share of follower edges point at inactive accounts.

> **Coach:** Skipping inactive users is the kind of cheap, practical optimization interviewers love. It shows you think about where the work actually goes, not just the algorithm.

## Deep dive: Fan-out and the celebrity problem

**Interviewer:** Let's go deeper on fan-out. Why not just one approach?

**You:** Because each one breaks on a different kind of user.

| Approach | Read cost | Write cost | Breaks on |
|----------|-----------|------------|-----------|
| Fan-out on write (push) | 1 Redis read | 1 insert per follower | Celebrities: 50M inserts per post |
| Fan-out on read (pull) | Query every followee, merge | 1 write | Users who follow 2,000 accounts |
| Hybrid | Precomputed set + a few pulls | Push only for normal authors | Needs a threshold and a merge step |

**You:** I'd use the hybrid. Authors with fewer than, say, 100k followers get pushed. Authors above that are flagged as "pull" accounts and never fanned out. At read time, the feed service looks up which pull accounts the user follows. That's typically a handful and is cached per user. It fetches each one's latest posts from `user_posts`, which are hot and cached anyway because millions read them, and merges them with the precomputed set.

**Interviewer:** 100k seems arbitrary. And what about a user who follows 300 celebrities?

**You:** The threshold is a tuning knob: it trades write amplification against read-time merges, and I'd set it from data. For the user who follows 300 celebrities, we cap the pull side. Celebrity timelines live in a dedicated cache, so 300 lookups is one pipelined multi-get of about 300 small keys, a few ms. If it got worse, we could precompute a merged "celebrity digest" for that user every minute. The point is that the read cost scales with the number of celebrities you follow, which is bounded, while push would scale with followers, which isn't.

**Interviewer:** Even for normal accounts, fan-out happens asynchronously. What if the workers fall behind?

**You:** Kafka absorbs the backlog, and feeds just get a little stale. To protect freshness, I'd split fan-out into two priority queues: one for normal authors, one for "large but under the threshold" authors with 10k–100k followers, so one busy account doesn't delay everyone's posts. Workers batch `ZADD`s per Redis shard with pipelining, so each worker does tens of thousands of inserts a second. And fan-out is idempotent, because `ZADD` of the same post ID is a no-op, so redelivered Kafka messages are harmless.

**Interviewer:** What about deletes and unfollows?

**You:** I don't chase them through millions of feeds. A delete marks the post as deleted in the post store, and the read path drops tombstoned IDs during hydration. An unfollow removes the edge, and the read path filters out posts from authors the user no longer follows, using the cached following set. The stale IDs age out of the 500-entry cap. Correctness is enforced at read time; cleanup is lazy.

> **Coach:** "Filter at read time, clean up lazily" is a recurring pattern. Interviewers push on deletes specifically to see whether you'll propose an expensive reverse fan-out.

## Deep dive: Ranking and feed caching

**Interviewer:** Now ranking. How do you rank within 200 ms?

**You:** In two stages, because a heavy model can't score thousands of posts in that budget.

1. **Candidate generation:** the precomputed set plus pulled celebrity posts gives roughly 500–1,000 candidates. Cheap filters run first: seen-before (a per-user Bloom filter of recent impressions), blocked, deleted.
2. **Light ranking:** a small model, such as logistic regression or a small GBDT, scores all candidates on a few dozen features in a couple of ms and keeps the top ~200.
3. **Heavy ranking:** a neural model predicts probabilities of like, comment, share and hide for the top 200, and combines them into one score with weights the product team tunes.
4. **Re-rank rules:** diversity (no more than 2 posts in a row from one author), freshness boosts, and injected items such as ads.

**You:** Features come from a feature store: author-viewer affinity (how often I interact with this author), post age, the engagement velocity of the post so far, and media type. Affinity is computed in batch daily; engagement counts update in near real time from the like/comment stream.

**Interviewer:** That's a lot of work on every app open.

**You:** So I cache the ranked result. After ranking, we store the ordered list of ~200 post IDs under the session for a few minutes. Pages 2 through 10 are just slices of that list, and that's what the cursor points to. Pull-to-refresh reranks only if new candidates arrived. And if the ranking service is slow or down, the feed service falls back to reverse-chronological order over the candidates. Users get a slightly worse feed, never an error.

## Bottlenecks and trade-offs

**You:** Here's where it strains.

- **Hot reads:** a viral post is hydrated millions of times. The post cache is replicated and the hottest few thousand posts also sit in a small in-process cache on each feed server.
- **Redis node loss:** feed sets are a cache over durable data. If a shard dies, its replica takes over; if both die, affected feeds are rebuilt on read via the pull path, which is slower but correct.
- **10x spike** (a major live event): fan-out lag grows, but Kafka holds it, and reads keep working. We can temporarily lower the pull threshold, so more authors switch to pull and write volume drops.
- **Monitoring:** feed p99, fan-out lag (time from post to appearing in follower feeds, sampled), ranking timeouts and fallback rate, cache hit ratio, empty-feed rate.

**You:** The trade-offs I chose: eventual consistency for feeds in exchange for cheap reads; extra memory for precomputed feeds of active users only; a threshold-based hybrid that adds a merge step but avoids celebrity write storms; and lazy deletion, which means a deleted post might show for one refresh before being filtered.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: posts go through Kafka to fan-out workers that push post IDs into Redis sorted sets for active followers, while celebrity posts are pulled and merged at read time. Feed reads take a few hundred candidates, rank them in two stages and cache the ranked list per session. Next, I'd add out-of-network recommendations, meaning posts from accounts you don't follow, as another candidate source. I'd add real-time "new posts" pills over a WebSocket, and I'd run ranking changes through A/B tests that measure long-term retention, not just clicks.

**Interviewer:** Good, that's time.

> **Coach:** Mentioning that ranking should be judged on retention rather than clicks is a nice senior touch. Optimizing for clicks alone is a well-known way to build an engagement-bait feed.

## Cheat sheet

- **Core idea:** hybrid fan-out; push post IDs into Redis feeds for normal authors, pull and merge for celebrities at read time.
- **Numbers:** 58k feed reads/sec avg, 1.2k posts/sec, ~230k fan-out inserts/sec, ~4 TB of feed cache storing IDs only.
- **Threshold:** around 100k followers switches an author to pull; tune it from data, since it trades write amplification for read merges.
- **Skip inactive users:** no fan-out to users idle for 30+ days; rebuild their feed on return.
- **Ranking:** candidates, then a light model, then a heavy model on the top ~200, then diversity rules; cache the ranked list per session and fall back to chronological order.
- **Deletes and unfollows:** filter at read time, let entries age out; never reverse fan-out.
- **Trap:** pure fan-out on write. One 50M-follower post is 50M writes and stalls everyone else's posts.
