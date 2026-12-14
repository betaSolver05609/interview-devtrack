---
title: Design Facebook News Feed
summary: Build a ranked, personalized feed of posts from friends, pages and groups for billions of users, without melting down when a celebrity posts.
level: Hard
topics: [Fan-out, Caching, ML ranking, Sharding, Feed generation]
---

## Clarify requirements

**Interviewer:** Let's design Facebook's News Feed. When a user opens the app, they see a personalized feed of posts from friends, pages they follow and groups they're in.

**You:** OK. Let me scope it. Is the feed ranked, or reverse-chronological?

**Interviewer:** Ranked. Relevance matters more than strict time order, but it shouldn't feel stale.

**You:** Which content types are in scope: text, photos, videos, links, shares? And are we designing the media pipeline too, or can I assume media is already uploaded and has a URL?

**Interviewer:** All of those types can appear in the feed, but assume media is handled elsewhere. Posts reference media by ID.

**You:** What's the scale? Daily active users, how often they open the feed, and how many connections a typical user has?

**Interviewer:** Assume 2 billion daily users, each opening the feed about 10 times a day. Average user has around 300 friends plus some pages and groups. Some pages and public figures have over 100 million followers.

**You:** That last number will shape the whole design. How fresh does the feed need to be? If my friend posts, how soon should I see it?

**Interviewer:** Within a minute or so is fine. It doesn't need to be instant.

**You:** And latency for loading the first page?

**Interviewer:** Under 200 ms p95 server-side.

**You:** Last one: privacy. Posts have audiences, like friends-only, custom lists, or "friends except X". Do I need to enforce that at read time?

**Interviewer:** Yes. A user must never see a post they're not allowed to see.

**You:** Then here's the summary.

- **Functional:** create posts; fetch a ranked, paginated feed of posts from friends, followed pages and groups; respect each post's audience; hide or report a post; support infinite scroll.
- **Non-functional:** p95 under 200 ms for the first page; new posts visible within about a minute; highly available, since serving a slightly stale feed beats an error; eventual consistency is fine for feed contents, but privacy checks are strict; must survive authors with 100M+ followers.

**Interviewer:** That's it.

> **Coach:** The privacy question earns real credit. It forces a design decision most candidates miss: you can't just copy post IDs into feeds and trust them later, because audiences and friendships change after the post is written.

## Estimate scale

**You:** Let me size the reads and writes.

| Quantity | Working | Result |
|----------|---------|--------|
| Feed loads | 2B users × 10 / day ÷ 86,400 s | ~230k / sec avg, ~500k / sec peak |
| New posts | assume 1 in 4 users posts daily: 500M / day | ~6k / sec avg, ~15k / sec peak |
| Naive push writes | 500M posts × ~300 audience | 150B feed inserts / day, ~1.7M / sec |
| Post storage | 500M / day × ~1 KB metadata × 365 | ~180 TB / year, excluding media |

**You:** Three things follow. First, it's read-heavy in requests, but pushing every post to every follower turns 6k writes a second into nearly 2 million, so fan-out cost dominates. Second, one 100M-follower page posting once would be 100M writes in a burst, which pure push can't absorb. Third, at 500k feed loads a second with a 200 ms budget, we can't scan the social graph on every request. We need precomputed candidates and a lot of caching.

**Interviewer:** How big is a precomputed feed per user?

**You:** If I keep the newest ~500 candidate entries per user, at roughly 24 bytes each (post ID, author ID, timestamp, a few flags), that's about 12 KB. For 2 billion users that's 24 TB, which is too much to hold in RAM for everyone, so I'd only materialize feeds for users active in the last couple of weeks and rebuild the rest on demand.

## API design

**You:** Three calls matter.

```text
POST /v1/posts
  body:    { "text": "...", "mediaIds": ["m_91"], "audience": "friends" }
  headers: Authorization, Idempotency-Key
  201 ->   { "postId": "p_8812", "createdAt": 1765612800 }

GET /v1/feed?cursor=<opaque>&limit=20
  200 ->   { "items": [ { "postId": "p_8812", "author": {...},
                          "text": "...", "media": [...],
                          "likeCount": 120, "viewerLiked": false } ],
             "nextCursor": "eyJzZXNzaW9u..." }

POST /v1/feed/hide     { "postId": "p_8812", "reason": "not_interested" }
```

**You:** The cursor is opaque and encodes a feed session ID plus an offset into that session's ranked list. Ranking can change between scrolls, so paginating by timestamp would show duplicates or skip posts. The idempotency key stops a retried post from appearing twice.

## Data model

**You:** Four stores, each matched to its access pattern.

```text
posts         post_id (PK), author_id, created_at, text, media_ids,
              audience, privacy_list_id, deleted
author_posts  author_id (partition), created_at desc -> post_id
feed_inbox    user_id (partition), inserted_at desc  -> post_id, author_id
edges         (user_id, type, target_id) -> created_at   e.g. friend, follows
```

**You:** `posts` is a point lookup by ID, so a sharded key-value store keyed by `post_id` with a cache in front works. `author_posts` and `feed_inbox` are "latest N for one key" queries, which suits a wide-column store like Cassandra, partitioned by `author_id` and `user_id` respectively, with a clustering key on time. Edges are a graph with very high read rates; Facebook has published TAO, a graph cache over sharded MySQL, for exactly this kind of object-and-association lookup. I'd use something in that shape: edges sharded by `user_id`, cached heavily.

**You:** Counters such as likes don't live on the post row. They're separate sharded counters, so a viral post's like storm doesn't contend with reading the post itself.

## High-level design

**You:** Here's the overall shape.

```text
                 +-------------+
 client -------->| API gateway |
                 +--+-------+--+
          POST /posts|       |GET /feed
                     v       v
           +-----------+   +--------------+    +-----------------+
           | Post      |   | Feed service |--->| Ranking service |
           | service   |   | (aggregator) |    | (ML models)     |
           +--+-----+--+   +--+-------+---+    +-----------------+
              |     |         |       |
              |     v         v       v
              |  +-------+  +-------------+  +-------------+
              |  | posts |  | feed_inbox  |  | author_posts|
              |  | + memc|  | (per user)  |  | (per author)|
              |  +-------+  +-------------+  +-------------+
              v                   ^
         +--------+    +----------+----+
         | Kafka  |--->| Fan-out       |<--- edges / graph cache
         +--------+    | workers       |
                       +---------------+
```

**You:** **Write path:** the post service validates the post, writes it to `posts` and `author_posts`, and returns. It then publishes a `PostCreated` event to Kafka. Fan-out workers consume it, look up the author's audience from the graph, and append `(post_id, author_id)` to each recipient's `feed_inbox`, unless the author is a high-follower account, which I'll come back to. The author sees their own post immediately because we read it back from `author_posts`.

**You:** **Read path:** the feed service loads the viewer's inbox entries (the pushed candidates), then pulls the latest posts from the handful of celebrity and page authors the viewer follows. It merges and dedupes the candidates, drops anything already seen in recent sessions, and runs privacy checks. Then it sends the remaining few hundred to the ranking service, takes the top ones, hydrates them with post bodies, counts and author info from cache, and returns the first page. The rest of the ranked list is saved under the feed session ID for the next scroll.

**Interviewer:** Why check privacy at read time if fan-out already used the audience?

**You:** Because it changes. If you unfriend someone, or they edit the audience to "only me", or block you, the entries already in your inbox are now wrong. Re-checking against current edges at read time is cheap since it's a batched graph cache lookup for 20–50 posts, and it's the only way to make "never show a post you can't see" true. Fan-out-time filtering is just an optimization to keep inboxes small.

> **Coach:** Separating "candidate generation" from "visibility checking" is a strong move. Interviewers probe this because treating the precomputed feed as authoritative is a classic privacy bug.

## Deep dive: Fan-out and the celebrity problem

**Interviewer:** Let's go deeper on fan-out. Push or pull?

**You:** Let me compare the three options.

| Approach | Write cost | Read cost | Problem |
|----------|-----------|-----------|---------|
| Push (fan-out on write) | One insert per follower | Read one inbox | 100M inserts for one celebrity post; wasted work for inactive users |
| Pull (fan-out on read) | One insert | Query every followed author, merge | ~300+ queries per feed load at 500k loads/sec |
| Hybrid | Push for normal authors, pull for big ones | One inbox plus a few author lookups | Two code paths and a threshold to tune |

**You:** I'd go hybrid. Authors with fewer than about 10k followers get pushed. Above that, the post stays only in `author_posts`, and readers pull it. A typical user follows maybe 5–20 such high-follower accounts, so the read path adds only a handful of extra lookups, and they're cheap because a celebrity's recent posts are read by millions of people and sit hot in cache.

**You:** I'd also push only to recently active users. If someone hasn't opened the app in two weeks, we skip them, and when they come back, we rebuild their inbox by pulling from their followed authors once. That cuts most of the wasted writes, since a large share of any follower list is inactive on a given day.

**Interviewer:** Facebook's feed is actually closer to pure pull, isn't it?

**You:** Facebook has written publicly about Multifeed, which is largely pull-based: leaf servers hold recent activity in memory indexed by author, and aggregators query them for a viewer's friends and rank the results at read time. That works when the leaf tier holds all recent activity in RAM and the aggregator fans out in parallel. My hybrid design is the more common interview answer and works with off-the-shelf storage. The trade-off is the same either way: pay at write time or at read time. I'd mention both and say I'd pick pull if I could afford an in-memory index of all recent posts.

**Interviewer:** What happens when a normal user with 5,000 friends posts, and a fan-out worker dies halfway through?

**You:** The Kafka offset isn't committed until the worker has finished the batch, so another worker re-reads the event and redoes the fan-out. The inbox insert is keyed by `(user_id, post_id)`, so a replay overwrites instead of duplicating. I'd split large fan-outs into chunks of, say, 1,000 recipients, each its own message, so a retry redoes one chunk, not all 5,000.

**Interviewer:** And when someone deletes a post?

**You:** We mark it `deleted` in `posts` and don't bother scrubbing millions of inboxes. Hydration drops deleted posts at read time. A background job can clean inbox entries lazily. Same pattern as privacy: the inbox is a candidate list, not the truth.

> **Coach:** Naming a concrete threshold ("about 10k followers") and an inactive-user cutoff makes the hybrid answer credible. Saying "hybrid" without saying where the line is sounds memorized.

## Deep dive: Ranking and freshness

**Interviewer:** Now ranking. How do you rank a few hundred candidates in the time budget?

**You:** In stages, because the expensive model can't run on everything.

1. **Candidate generation:** inbox entries plus pulled celebrity posts, plus some from groups. Maybe 500–1,500 candidates, after removing seen and hidden posts.
2. **First-pass ranking:** a lightweight model, like gradient-boosted trees or a small neural net, scores all candidates in a few milliseconds using cheap features. Keep the top ~200–300.
3. **Main ranking:** a heavier neural model predicts several probabilities per post: like, comment, share, click, long dwell time, hide or report. A weighted sum turns those into one value score, with negative weight on hide and report.
4. **Final pass:** business rules on the sorted list: diversity (no more than two posts in a row from the same author), demoting near-duplicates, and inserting ads.

**You:** Features come from a feature store: viewer-author affinity (how often you interact), post age, content type, early engagement on the post, and your historical preference for videos versus photos. Affinity is precomputed offline, while post engagement counters update in near real time from the event stream.

**Interviewer:** That's a lot of model calls. What's the latency math?

**You:** Fetching candidates takes 20–30 ms, with parallel reads to cache. First pass on 1,000 candidates takes about 10 ms. The heavy model on 300 candidates, batched on GPU or optimized CPU inference, takes 30–50 ms. Hydration, which is a multiget from memcache, takes 10–20 ms. That totals about 100–120 ms, leaving headroom under 200. If the ranking service is slow or down, the feed service falls back to the first-pass scores, or even to time order, and still returns a feed. A worse feed beats an error.

**Interviewer:** How do you stop it feeling stale? Ranking tends to surface the same viral posts.

**You:** A few mechanisms:

- **Seen-state:** we record impressions per user and demote anything shown in the last few sessions, so a returning user sees new things first.
- **Recency in the model:** post age is a feature, plus a time-decay multiplier on the score.
- **Ranked once per session:** a new session (app open, or pull-to-refresh after a few minutes) reruns ranking, so new posts from the last minute get a chance at the top.
- **"New posts" pill:** if the user is mid-scroll, we don't reorder under them. We show a pill they can tap to reload.

**You:** The minute-level freshness requirement is met by the fan-out pipeline. Kafka lag is normally seconds, and pulled celebrity posts are visible the moment they're written.

> **Coach:** Giving a per-stage latency budget that sums under the target is one of the clearest senior signals in a feed interview. So is the fallback: ranking is an enhancement, and the feed must work without it.

## Bottlenecks and trade-offs

**You:** Where it hurts:

- **Hot posts and authors:** a viral post's body is read millions of times. Memcache absorbs it, and following Facebook's published memcache work, I'd use leases so that when a hot key expires only one request refills it instead of thousands hitting the database at once.
- **Fan-out backlog:** a burst of posts, like New Year's midnight, can back up Kafka. Inbox writes are asynchronous, so the result is feeds a few minutes late, not errors. We autoscale workers on consumer lag and can temporarily raise the pull threshold so fewer authors are pushed.
- **10× read spike:** the feed service is stateless and scales out. If ranking capacity is the limit, we shrink the heavy model's candidate count from 300 to 100 before we fail requests.
- **Cache region loss:** fall back to the replica region's cache. Cold caches mean a burst of database reads, so I'd warm caches gradually rather than shift all traffic at once.
- **Monitoring:** feed p95 and error rate, empty-feed rate, Kafka fan-out lag, ranking fallback rate, cache hit ratio, and engagement metrics, because a ranking bug shows up as falling engagement, not as errors.

**You:** What I traded away: precise ordering and instant freshness for cheap writes; storage for per-user inboxes in exchange for fast reads; and some ranking quality under load in exchange for availability.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: posts are written once and fanned out asynchronously to the inboxes of active followers, except for high-follower authors, whose posts are pulled at read time. The feed service merges both sources, enforces privacy against the current graph, ranks in two stages and hydrates from cache. With more time, I'd add candidates from outside the user's graph, like recommended groups or videos, as a separate candidate source. I'd add real-time updates over a persistent connection for the "new posts" pill. And I'd build an experimentation framework, so ranking weight changes ship behind A/B tests with guardrail metrics.

**Interviewer:** Good, that's time.

## Cheat sheet

- **Core idea:** candidate generation (inbox plus pulled celebrity posts), then privacy filter, then multi-stage ML ranking, then hydration from cache.
- **Numbers:** ~500k feed loads/sec at peak; ~15k posts/sec; naive push is ~1.7M inbox writes/sec; ~12 KB inbox per active user.
- **Fan-out:** hybrid. Push for authors under ~10k followers and only to active users, pull for celebrities and pages.
- **Privacy:** re-check visibility at read time; the inbox is a candidate list, not the truth. Deletes are lazy for the same reason.
- **Ranking budget:** ~1,000 candidates, a cheap first pass to ~300, a heavy multi-objective model, then diversity rules, in about 100 ms total.
- **Freshness:** seen-state demotion, recency features, rerank per session, a "new posts" pill instead of reordering mid-scroll.
- **Trap:** pure push. One 100M-follower post becomes 100M writes in a burst.
