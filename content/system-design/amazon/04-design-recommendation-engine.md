---
title: Design a Recommendation Engine
summary: Recommend products from browsing, purchases and similar shoppers within 100 ms, handling new users and new items and reacting to what someone did a minute ago.
level: Hard
topics: [ML serving, Feature store, Stream processing, Vector search, A/B testing]
---

## Clarify requirements

**Interviewer:** Design a product recommendation engine for an e-commerce site. Suggest products based on a user's browsing history, purchases and what similar users bought.

**You:** Where do recommendations appear? The home page, the product page ("customers who bought this also bought"), the cart, emails? Each has different context and latency.

**Interviewer:** Home page and product page are the main ones. Email exists but is a batch job; mention it only.

**You:** How fresh should they be? If I look at three hiking boots now, should the home page reflect that on my next page view, or is tomorrow fine?

**Interviewer:** It should react within the session, ideally within a minute.

**You:** What about new users with no history and new products with no sales? How common are they?

**Interviewer:** Very common. Millions of new items a week, and many visitors aren't logged in.

**You:** What's the scale?

**Interviewer:** 300 million users, 50 million daily. Around 100 million products.

**You:** Latency budget for a recommendation widget?

**Interviewer:** 100 ms p99. The page doesn't wait for it, but it should appear with the page.

**You:** And how do we decide one algorithm is better than another? Is there an experimentation platform, or is that part of the design?

**Interviewer:** Part of the design. We need A/B testing of models.

**You:** Let me summarize.

- **Functional:** personalized home-page recommendations; "similar" and "bought together" on product pages; react to in-session behavior within a minute; handle new users and new items; filter out unavailable or already-bought items; A/B test models.
- **Non-functional:** p99 under 100 ms; ~50k requests a second at peak; degrade to something sensible, like popular items, rather than show an empty widget; models retrained at least daily.

**Interviewer:** Good.

> **Coach:** Asking about freshness ("within the session or tomorrow?") is the question that decides whether you need a streaming path at all. Many candidates draw Flink before establishing that anyone needs it.

## Estimate scale

**You:** Some numbers.

| Quantity | Working | Result |
|----------|---------|--------|
| Rec requests | 50M DAU × ~20 widgets / day | 1B / day ≈ 12k / sec avg, ~50k / sec peak |
| Behavior events | 50M × ~100 views, clicks, adds | 5B / day ≈ 60k / sec avg |
| Item embeddings | 100M × 128 dims × 4 bytes | ~50 GB (≈ 6 GB with product quantization) |
| User embeddings | 300M × 128 × 4 bytes | ~150 GB |
| Item-to-item neighbors | 100M × 100 neighbors × ~12 bytes | ~120 GB |
| Ranking work | 50k req/sec × ~500 candidates | 25M item scorings / sec |

**You:** The striking one is the last row. We can't run a heavy model over 100 million items per request; we can't even afford a heavy model over 500 candidates at 50k requests a second without care. So the design has to be **two-stage**: a cheap retrieval step narrows 100M items to a few hundred, and a more expensive ranking model orders those. Everything else, like embeddings and neighbor lists, fits in memory on a modest cluster.

## API design

**You:** One serving call and one event call.

```text
GET /v1/recs?surface=home|pdp|cart&userId=&sessionId=&itemId=&limit=20
  -> { items: [{ productId, score, reason: "because you viewed X" }],
       requestId, modelVersion, experiment: { id, arm } }

POST /v1/events   (batched from the client)
  [{ requestId?, userId?, sessionId, type: view|click|add|purchase,
     productId, surface, ts }]
```

**You:** The `requestId` returned with recommendations is echoed back on clicks, so we can join "what we showed" with "what they did". That join is what training and A/B analysis both depend on. Experiment assignment happens server-side; the client never chooses its arm.

## Data model

**You:** The main stores, by access pattern.

```text
event log      Kafka topic -> data lake (Parquet, partitioned by day)
online features  KV: user:{id} -> { recentItems[20], categoryAffinity{},
                                    embedding[128], lastUpdated }
                     item:{id} -> { embedding[128], ctr7d, price, inStock }
item neighbors   KV: itemId -> [(neighborId, score)] x 100
ANN index        in-memory HNSW over item embeddings, sharded
impressions      requestId, userId, items[], features snapshot, arm
```

**You:** The online feature store is a key-value store like DynamoDB or Redis: one or two point reads per request, single-digit milliseconds, keyed by user or item. The offline store is the data lake, which training reads in bulk. Both are written from the **same feature definitions**, so a feature means the same thing in training and serving. The ANN index lives in memory because it's searched on every request.

## High-level design

**You:** Here's the overall shape.

```text
 clients --events--> Kafka --+--> Flink (session features) --> online
    ^                        |                                 feature
    |                        +--> data lake (Parquet)          store
    |                                   |                        |
    |                         daily Spark / GPU training         |
    |                          - item-to-item CF                 |
    |                          - two-tower embeddings            |
    |                          - ranking model                   |
    |                                   |                        |
    |                         model registry, neighbor           |
    |                         tables, ANN index builds           |
    |                                   v                        v
    |    +----------------------------------------------------------+
    +----|  Rec service: 1) retrieve  2) rank  3) filter + rerank   |
         +----------------------------------------------------------+
                 |            |             |
          ANN index    neighbor KV    ranking model servers
```

**You:** **Serving path**, for a home-page request:

1. Look up the user's experiment arm by hashing `userId`.
2. Fetch user features: recent items, embedding, affinities. One KV read.
3. **Retrieve** about 500 candidates from several sources in parallel: neighbors of the last 20 items viewed, ANN search on the user's embedding, top items in the user's favorite categories, and trending items.
4. **Rank** them with a model, for example gradient-boosted trees or a small neural net, using user, item and context features. It predicts probability of click or purchase.
5. **Filter and re-rank:** remove out-of-stock and already-purchased items, cap any one brand or category for diversity, and apply business rules.
6. Log the impression with `requestId`, then return 20 items.

**You:** **Learning path:** events go to Kafka. Flink keeps session features fresh within seconds. Nightly, Spark jobs and GPU training read the data lake, rebuild neighbor tables and embeddings, retrain the ranker, and publish to a model registry. Serving picks up new versions through a gradual rollout.

**Interviewer:** How does that meet the 100 ms budget?

**You:** Feature fetch ~5 ms, retrieval in parallel ~15 ms, ranking 500 candidates batched on a model server ~30 ms, filtering ~5 ms, plus network. That's ~60 ms with headroom. If ranking is slow, we have a fallback: return the retrieval results in their own order.

> **Coach:** The two-stage funnel, retrieve cheaply then rank expensively, is the core idea of almost every large recommender. If you only get one idea across in this round, make it this one, with the numbers that force it.

## Deep dive: Collaborative and content-based filtering

**Interviewer:** Let's go deeper on candidate generation. Where do candidates actually come from?

**You:** Here are the main approaches.

| Approach | How it works | Strength | Weakness |
|----------|--------------|----------|----------|
| Item-to-item CF | Items often bought or viewed together by the same users are neighbors | Explainable, stable, precomputable | Needs interaction data, so new items have none |
| Matrix factorization / two-tower | Learn user and item embeddings; nearest items to the user vector | Captures taste across categories | Needs retraining; opaque |
| Content-based | Embed title, attributes and image; nearest by content | Works for brand-new items | Recommends "more of the same" |
| Popularity | Top sellers per category and region | Always available | Not personal |

**You:** Item-to-item collaborative filtering has a public Amazon pedigree: Linden, Smith and York described it in a 2003 paper. Its key trick is computing similarity between items rather than users, because item relationships are far more stable than user ones and can be precomputed offline. For each item pair co-purchased by enough customers, we compute a similarity like cosine over the customer vectors, normalized so bestsellers don't become everyone's neighbor, and keep the top 100.

**You:** For the embedding source, I'd use a two-tower model: one network encodes the user (history, affinities), one encodes the item (ID, category, text and image features), trained so a user's vector is close to items they engaged with. Item vectors go into an HNSW index, which gives sub-10 ms approximate nearest neighbor search over 100M items when sharded across a handful of machines.

**Interviewer:** The ANN index is rebuilt nightly. A product goes out of stock at noon. Do you keep recommending it?

**You:** No, but I don't rebuild the index for that. Stock is a filter applied after retrieval, from the item's online features, which a stream keeps current. To make sure filtering doesn't empty the list, retrieval over-fetches, maybe 2–3× what we need. New items are added to a small delta index every few minutes and searched alongside the main one, then folded in at the nightly rebuild.

## Deep dive: Cold start and real-time versus batch

**Interviewer:** A new visitor arrives with no history. What do they see?

**You:** It's a ladder that we climb as we learn:

1. **No signal:** popular items for the context we do know: country, device, time of day, and the referrer or landing page. Someone arriving from a search ad for tents gets camping gear.
2. **First click:** the moment they view an item, its item-to-item neighbors become candidates. This is why the real-time path matters: one click turns a cold user into a warm one.
3. **A few events:** Flink updates `recentItems` and `categoryAffinity` within seconds, and the ranker uses them as features. The two-tower user encoder can even take recent items as input, giving a usable embedding without retraining.

**You:** For a **new item**, the content tower gives it an embedding from its title, attributes and image the moment it's listed, so it's retrievable through ANN even with zero sales. To learn about it quickly, I'd reserve a small exploration share, for example one or two of 20 slots for about 5% of traffic, filled by a bandit such as Thompson sampling over new items, so they gather clicks without hurting the page much.

**Interviewer:** Why not do everything in real time, then?

**You:** Cost and stability. Training a ranking model or recomputing item-to-item neighbors over billions of events is a batch job by nature, and doing it continuously buys little. What changes minute to minute is the **user's context**, not item relationships. So the split is: batch learns the model and the item graph daily; streaming updates features that feed the model on every request. The weak spot is training-serving skew: if Flink computes "items viewed in the last hour" slightly differently from the Spark job used for training, the model sees different inputs in production. Defining features once and logging the exact served features with each impression prevents that.

> **Coach:** The strong framing is "batch for models, streaming for features". It answers real-time versus batch in one sentence and shows you know where freshness actually pays off.

## Deep dive: A/B testing

**Interviewer:** You've trained a new ranker. How do you decide to ship it?

**You:** Offline first: replay held-out logged data and check metrics like recall@20 and NDCG. That only says the model predicts past clicks better. Then online:

- **Assignment:** `hash(userId, experimentId) mod 1000` gives a stable bucket, so a user stays in one arm across sessions and devices. Guests use a device ID.
- **Layers:** experiments on independent parts, like retrieval and ranking, live in separate layers with independent hashes, so they can run at the same time.
- **Metrics:** the primary is purchases or revenue per user, not CTR, since click bait can raise CTR and lower sales. Guardrails are latency p99, error rate and catalog coverage.
- **Duration:** run long enough to reach the precomputed sample size, at least a full week to cover weekly cycles, and watch for novelty effects that fade.

**Interviewer:** Revenue is noisy. Isn't that slow?

**You:** It is. For ranking changes I'd also use **interleaving**: blend results from model A and model B in one list and credit whichever model's items get clicked. It needs far less traffic to detect which ranker is better, and then a normal A/B test confirms the revenue effect before full rollout.

## Bottlenecks and trade-offs

**You:** Where it strains:

- **Ranking compute:** 25M scorings a second is the main cost. Batching on model servers, smaller distilled models, and caching home-page results per user for a few minutes all help.
- **Feature store hot keys:** trending items are read on every request, so they're cached in-process on the rec servers.
- **Failure:** if the ranker is down, return retrieval order; if retrieval is down, return precomputed recommendations from last night; if everything is down, popular items. The widget is never empty.
- **Feedback loops:** we only learn from what we show, so popular items get more popular. Exploration slots and diversity caps counter that.
- **Monitoring:** p99 per stage, fallback rate, feature freshness (age of `recentItems`), model prediction distribution drift, and per-arm business metrics.

**You:** What I traded away: daily rather than continuous model training; approximate nearest neighbors, which may miss some true neighbors, in exchange for speed; and a little short-term revenue spent on exploration.

## Wrap-up

**Interviewer:** What would you add with more time?

**You:** To recap: a two-stage recommender that retrieves ~500 candidates from item-to-item CF, two-tower ANN, content and popularity sources, then ranks them with a model fed by an online feature store. Batch jobs learn the models and item graph daily, and a stream keeps session features fresh so recommendations react within seconds. Cold start climbs from context popularity to item neighbors to embeddings, and models ship through layered A/B tests and interleaving. Next, I'd add a sequence model over the session for "what's next", multi-objective ranking that balances purchase with returns and margin, and per-surface models for email built from the same features.

**Interviewer:** Good.

## Cheat sheet

- **Core idea:** two stages. Cheap retrieval narrows 100M items to ~500 candidates; a ranking model orders them; filters and rules finish.
- **Numbers:** ~50k req/sec peak; 25M item scorings/sec; item embeddings ~50 GB (much less quantized); 100 ms p99 budget.
- **Candidate sources:** item-to-item CF (precomputed neighbors), two-tower embeddings plus HNSW, content embeddings, popularity.
- **Real-time vs batch:** batch for models and the item graph; streaming for session features; same feature definitions in both.
- **Cold start:** context popularity, then first-click neighbors, then embeddings; content embeddings and exploration slots for new items.
- **A/B testing:** stable hash bucketing, layered experiments, revenue as the primary metric, interleaving for faster ranker comparisons.
- **Trap:** scoring the whole catalog per request, or optimizing CTR instead of purchases.
