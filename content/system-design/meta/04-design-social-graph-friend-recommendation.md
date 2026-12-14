---
title: Design Social Graph / Friend Recommendation
summary: Store hundreds of billions of friendship edges with fast lookups and suggest People You May Know, without traversing the whole graph per request or leaking private connections.
level: Hard
topics: [Graph storage, Sharding, Caching, Batch processing, ML ranking, Privacy]
---

## Clarify requirements

**Interviewer:** Let's design the social graph for a network like Facebook, plus the "People You May Know" feature that suggests new friends.

**You:** OK. Two systems, then: the graph store, which is on the critical path of almost everything, and the recommender, which is a consumer of it. Let me check scope on each. For the graph, which relationships: mutual friendships only, or also one-way follows and blocks?

**Interviewer:** Friendships, which are mutual, plus friend requests and blocks. Ignore follows.

**You:** Which queries must the graph answer fast? I'd guess "list my friends", "are A and B friends", "how many friends does A have" and "mutual friends of A and B".

**Interviewer:** Yes, those four. They're called constantly by other services, like feed and privacy checks.

**You:** Scale: how many users, average friends, and is there a friend cap?

**Interviewer:** 2 billion users, average around 400 friends, capped at 5,000.

**You:** For PYMK, how fresh should suggestions be? If I accept a friend request now, should the suggestions change right away?

**Interviewer:** Within a few minutes would be good. Overall suggestions can be a day old.

**You:** What are the privacy rules? For example, if I hide my friend list, can I still be suggested through mutual friends?

**Interviewer:** Users can hide their friend list, block people, and limit who can send them requests. Suggestions must never reveal a hidden connection. A blocked pair must never be suggested to each other.

**You:** Last one: what's the latency target for the PYMK panel?

**Interviewer:** Under 100 ms.

**You:** Summary:

- **Functional:** add, remove and query friendships, requests and blocks; list friends, check friendship, count friends, mutual friends; return ranked PYMK suggestions with a reason like "12 mutual friends"; let users dismiss a suggestion.
- **Non-functional:** graph reads in single-digit milliseconds at very high QPS; read-your-writes for the user who made a change, eventual elsewhere; PYMK under 100 ms; suggestions reflect a new friendship within minutes; privacy rules are never violated.

**Interviewer:** Right.

> **Coach:** Splitting the problem into "graph store" and "recommender" in the first minute keeps you from mixing up their very different requirements: one is an online database with millisecond reads, the other is mostly a batch ML pipeline.

## Estimate scale

**You:** Let me size the graph first.

| Quantity | Working | Result |
|----------|---------|--------|
| Friendships | 2B × 400 ÷ 2 | 400B friendships |
| Stored edges | both directions, so 2B × 400 | 800B directed edges |
| Edge storage | 800B × ~24 bytes (ids, time, type) | ~19 TB, ~60 TB with 3 replicas |
| Graph reads | feed, privacy, profiles: assume | millions of reads / sec |
| PYMK requests | 1B DAU × a few panel views | ~50k / sec peak |
| 2-hop paths per user | 400 × 400 | ~160k on average |

**You:** Two conclusions. The graph fits on a few hundred machines, so storing it isn't the hard part; serving millions of reads a second with low latency is, which says heavy caching. And the 2-hop number kills the naive PYMK idea: 50k requests a second times 160k edge reads is 8 billion reads a second. So friend-of-friend traversal must happen offline or incrementally, not per request.

## API design

**You:** Graph calls are internal RPCs; PYMK is client-facing.

```text
graph.addEdge(from, to, type)           // type: friend | request | block
graph.removeEdge(from, to, type)
graph.getEdges(user, type, cursor, limit=100) -> [ (to, createdAt) ], cursor
graph.isConnected(a, b, type)           -> bool
graph.count(user, type)                 -> int
graph.mutual(a, b, limit)               -> [userId], total

GET  /v1/pymk?limit=20
  200 -> { "items": [ { "userId": "u_9", "reason": "12 mutual friends" } ] }
POST /v1/pymk/dismiss   { "userId": "u_9" }
```

**You:** Accepting a friend request writes two directed edges. The friendship service does that as one logical operation with an idempotency key, so a retry doesn't leave a half-friendship.

## Data model

**You:** I'd model the graph the way Facebook's published TAO paper does: objects and associations.

```text
objects       id -> { type: user, fields... }
assocs        (id1, type, id2) -> { time, data }   newest first per (id1, type)
assoc_counts  (id1, type) -> count
pymk_cands    user_id -> [ (cand_id, score, reasons) ] top ~200, rebuilt daily
pymk_dismiss  (user_id, cand_id) -> dismissed_at
```

**You:** Associations are sharded by `id1`, so all of one user's edges, with a given type, live on one shard, and "list my friends" is a single range scan. A friendship is stored as two associations, `A->B` and `B->A`, on their respective shards, which makes both directions a local read. The store underneath can be sharded MySQL, as TAO uses, or Cassandra; what matters is the "range scan by `(id1, type)` ordered by time" access pattern and a large cache in front. I wouldn't use a single-machine graph database like Neo4j here: 800 billion edges don't fit on one machine, and our hot queries are one hop, which a sharded adjacency list does perfectly well.

## High-level design

**You:** Here's the overall shape.

```text
  clients / other services (feed, privacy, profile)
        |  graph reads (millions/sec)            | GET /pymk
        v                                        v
 +--------------------+                  +------------------+
 | Graph cache tier   |<-----------------| PYMK service     |
 | (followers/leader) |   filter checks  | rerank + filter  |
 +---------+----------+                  +----+--------+----+
           | miss / write                     |        |
           v                                  v        v
 +--------------------+  binlog/CDC   +-------------+ +--------------+
 | Sharded edge store |-------------->| Kafka       | | pymk_cands   |
 | (MySQL, by id1)    |               +--+-------+--+ | (KV store)   |
 +--------------------+                  |       |    +--------------+
                                         v       v          ^
                              +-------------+ +----------+  |
                              | Incremental | | Daily    |--+
                              | PYMK updater|-| batch    |
                              +-------------+ | (Spark)  |
                                              +----------+
```

**You:** **Write path:** "accept friend request" hits the friendship service, which writes `A->B` and `B->A` to the edge store's leader for each shard and updates counts. The cache tier is invalidated, and the change data stream goes to Kafka, where the incremental PYMK updater and other consumers pick it up.

**You:** **Graph read path:** services read through a two-level cache. Follower caches sit in every region and serve most reads; a miss goes to the leader cache for that shard, and then to the database. Single-digit milliseconds at the follower is typical.

**You:** **PYMK read path:** the PYMK service reads the user's precomputed candidate list, about 200 entries. It drops anyone who's since become a friend, was dismissed, or is blocked, then re-ranks the top ~100 with fresh features and returns 20. That's one key-value read plus a batch of cache lookups, well under 100 ms.

**Interviewer:** How do you get read-your-writes if reads go to a follower cache in another region?

**You:** The user who made the change is routed, for the next few seconds, to read from the leader for that shard, or the write path updates the follower cache in the writer's own region synchronously. TAO's paper describes this: writes go through the local follower, which updates itself, so the writer sees their change immediately, while other regions converge via asynchronous invalidation. Everyone else seeing the new friendship a second later is fine.

> **Coach:** The decision to not use a graph database is worth saying out loud with the reason: the hot queries are one hop, and one-hop queries on a sharded adjacency list are just range scans. Interviewers often bait candidates into picking Neo4j for "graph" problems.

## Deep dive: Candidate generation for PYMK

**Interviewer:** Go deeper on how you generate suggestions. Where do candidates come from?

**You:** Friends-of-friends is the main source, but not the only one.

- **Friends-of-friends:** 2-hop neighbors, scored by mutual friend count.
- **Contact uploads:** people whose phone number or email is in your uploaded contacts, with consent.
- **Shared context:** same school, workplace, city, group membership or event attendance.
- **Reverse signals:** people who viewed your profile or searched for you, used only as features, never as a displayed reason.

**You:** For friends-of-friends, there are three ways to compute it.

| Approach | How | Problem |
|----------|-----|---------|
| Online BFS per request | Fetch friends, then their friends, count | ~160k edge reads per request; too slow at 50k QPS |
| Daily batch over the whole graph | Spark self-join of the edge list | Fresh only once a day |
| Batch plus incremental updates | Daily batch, plus event-driven patches | Two code paths to keep consistent |

**You:** I'd go with batch plus incremental. The daily job is a join: for each user `u`, for each friend `f`, emit `(u, friend-of-f, 1)`, then sum by pair and exclude existing friends. That's essentially counting paths of length 2. Sum the counts, keep the top ~1,000 per user, compute features, score with the model, and write the top 200 to `pymk_cands`.

**Interviewer:** That join explodes on high-degree users. A user with 5,000 friends, each with 5,000 friends, is 25 million pairs.

**You:** Yes, high-degree nodes dominate the cost. Two fixes. First, weight mutual friends by the inverse log of the mutual friend's degree (Adamic–Adar), because sharing a friend who has 5,000 friends says much less than sharing one who has 50. Second, sample: a node with more than, say, 1,000 friends contributes only a random sample of 1,000 neighbors to the join. That bounds each user's work and barely changes the top suggestions, because high-degree mutuals carry little weight anyway.

**Interviewer:** And the "within a few minutes" requirement after accepting a request?

**You:** That's the incremental updater. When A and B become friends, the event tells us B's friends are now A's friends-of-friends. The updater reads B's friends (bounded by the 5,000 cap, and sampled if large), increments mutual counts for those candidates in A's list, does the same from B's side, removes B from A's suggestions and A from B's, and rescores the affected entries. That's a few thousand updates per event, processed in seconds. The next day's batch replaces everything, which fixes any drift.

> **Coach:** Calling out the degree explosion yourself, and fixing it with Adamic–Adar weighting plus sampling, is what makes this deep dive senior. It shows you've thought about real graph distributions, not just averages.

## Deep dive: Ranking and privacy

**Interviewer:** How do you rank, and how do you guarantee privacy?

**You:** The model predicts the probability that the user sends a request **and** that it gets accepted. Optimizing for sends alone would reward spammy suggestions. Gradient-boosted trees are a reasonable first model; features include weighted mutual friend count, shared contexts, both users' friend counts, how recently they joined, geographic distance, and whether either has dismissed similar suggestions. Training labels come from impressions that led to an accepted friendship within, say, 14 days.

**You:** Privacy is enforced as hard filters at two points: in the batch job, and again at serve time, because settings change.

- **Blocks:** if either user blocked the other, never suggest, in either direction. Checked at serve time against the live graph.
- **Request settings:** if a user only accepts requests from friends-of-friends, they're only suggested to friends-of-friends.
- **Hidden friend lists:** if C hides their friend list, then C's friendships can still be counted as an anonymous signal, but C is never named in a reason like "You and B both know C", and the displayed mutual count excludes connections that the viewer couldn't otherwise see. The reason string is computed from visible mutuals only.
- **Sensitive signals:** some signals, such as profile views and searches, can reveal behavior. They can inform ranking only in aggregate and are never displayed, and I'd have a policy review decide which signals are allowed at all.
- **Dismissals:** a dismissed suggestion stays suppressed for months.

**Interviewer:** Isn't using a hidden friend list as a ranking signal itself a leak?

**You:** It can be, through inference: if suggesting X to me only makes sense because of one hidden connection, the suggestion itself reveals something. The safer rule is to require at least a minimum number of visible mutuals, or a non-graph reason like a shared school, before a candidate can be shown. I'd raise this as a policy decision for the privacy team rather than decide it alone in the design, and default to the conservative option.

> **Coach:** Checking privacy twice, in the batch job and again at serve time, is the key mechanism here. Settings and blocks change after the batch runs, and a precomputed list that's trusted blindly is how suggestion systems leak.

## Bottlenecks and trade-offs

**You:** Where it gets strained:

- **Hot users:** a celebrity's friend count and edge list are read constantly. Follower caches absorb it, and the friend cap of 5,000 bounds the per-user edge list.
- **Write amplification:** each friendship is two writes on two shards. A failure between them leaves a one-sided edge, so a repair job scans for asymmetric pairs from the change log and fixes them.
- **Batch job failure:** if the daily job fails, yesterday's candidates are still served; the incremental updater keeps them roughly current. A stale PYMK list is harmless.
- **10× spike** in PYMK traffic: it's one key-value read per request, so it scales horizontally; under pressure we skip the online re-rank and serve precomputed order.
- **Monitoring:** cache hit ratio per tier, edge-store replication lag, asymmetric edge count, batch job duration, PYMK acceptance rate, and privacy filter rejection rate, as a sudden drop could mean a broken filter.

**You:** Trade-offs: no graph database, because one-hop queries suit a sharded adjacency list; precomputation instead of online traversal, giving up freshness for latency; and conservative privacy rules that give up some recommendation quality.

**Interviewer:** Fair.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: friendships are stored as two directed associations sharded by user, behind regional follower caches with read-your-writes for the writer; PYMK candidates are precomputed daily with degree-weighted, sampled 2-hop counts, patched by an event-driven updater within minutes, ranked by predicted accepted requests, and filtered for privacy at both batch and serve time. Next I'd add graph embeddings, trained on the friendship graph, as an extra candidate source to find people with few mutuals but similar circles. I'd also add a cold-start flow for new users based on contact uploads and onboarding questions, and experiment with re-ranking for network diversity rather than just density.

**Interviewer:** Good.

## Cheat sheet

- **Core idea:** an online graph store (sharded adjacency lists plus caches) and an offline-heavy recommender that consumes it.
- **Numbers:** 400B friendships, 800B directed edges, ~19 TB raw; ~160k 2-hop paths per user, so no online BFS.
- **Storage:** TAO-style objects and associations, sharded by `id1`, two edges per friendship, follower and leader caches.
- **Candidates:** friends-of-friends plus contacts, shared contexts; daily Spark join plus an incremental updater on new friendships.
- **High-degree trap:** weight mutuals with Adamic–Adar and sample neighbors over ~1,000.
- **Ranking:** predict request sent and accepted, not just clicks.
- **Privacy:** hard filters at batch and serve time; blocks are bidirectional; reasons only from visible mutuals.
- **Trap:** picking a single-machine graph database because the problem says "graph".
