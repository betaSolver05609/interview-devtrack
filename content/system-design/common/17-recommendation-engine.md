---
title: Design a Recommendation Engine
summary: Pick the best few dozen items for each user out of 10 million in under 150 ms, mixing collaborative and content signals and still working for brand-new users and items.
level: Medium
topics: [ML serving, Collaborative filtering, Vector search, Feature stores, Stream processing]
---

## Clarify requirements

**Interviewer:** Let's design a recommendation engine: the "Recommended for you" row on the home page of a large e-commerce or streaming product.

**You:** OK. What are we recommending, and how many items are there? The catalog size decides whether we can score everything or need a retrieval stage.

**Interviewer:** Say products in a marketplace. About 10 million items, with tens of thousands added each day.

**You:** What signals do we have? Explicit ratings, or mostly implicit behavior like views, add-to-cart and purchases?

**Interviewer:** Mostly implicit: views, clicks, add-to-cart, purchases. Ratings are sparse.

**You:** How fresh do recommendations need to be? If I look at three hiking boots right now, should the home page reflect it on my next visit, or tomorrow?

**Interviewer:** Within the same session. That's a big part of why people click.

**You:** What about brand-new users with no history, and brand-new items with no interactions? Should a new item ever be recommended before anyone has bought it?

**Interviewer:** Both cold starts need an answer. New items should get a chance within hours, not weeks.

**You:** Scale and latency?

**Interviewer:** 100 million users, 50 million daily actives, 5 home page loads each a day. 150 ms p99 for the recommendation call.

**You:** And what does success mean? Clicks, purchases, or something longer term?

**Interviewer:** Purchases primarily, without making the experience repetitive.

**You:** So, to confirm:

- **Functional:** return ~50 ranked items per request for a user and context (page, device); reflect in-session behavior; handle cold-start users and items; exclude purchased or unavailable items; support A/B tests of models.
- **Non-functional:** p99 under 150 ms; ~10M items, 100M users; event ingestion at tens of thousands a second; graceful degradation to a popular-items fallback; models retrained daily, features updated in seconds.

**Interviewer:** That's it.

> **Coach:** Asking what "success" means matters. Optimizing for clicks gives you clickbait; for purchases, you need different labels and features. Interviewers grade whether you tie the model to a business goal.

## Estimate scale

**You:** Serving and ingestion.

| Quantity | Working | Result |
|----------|---------|--------|
| Rec requests | 50M × 5 / 86,400 s | ~3k / sec avg, ~10k / sec peak |
| Events | 50M × ~100 events / day | 5B / day, ~58k / sec avg |
| Event storage | 5B × ~200 bytes | ~1 TB / day |
| Item embeddings | 10M × 128 dims × 4 bytes | ~5 GB |
| User features | 100M × ~1 KB | ~100 GB |

**You:** The important consequence: we can't score 10 million items with a heavy model in 150 ms, so we need a **retrieval stage** that cheaply narrows to a few hundred to a thousand candidates, then a **ranking stage** that scores only those. 5 GB of item embeddings fits in memory on each retrieval node, so approximate nearest-neighbor search can be local and replicated.

## API design

**You:** One serving call and one ingestion call.

```text
GET /v1/recommendations?userId=u_42&surface=home&limit=50&sessionId=s_9
  200 -> { "items": [ { "itemId": "i_88", "score": 0.83,
                        "reason": "similar_to:i_12" } ],
           "requestId": "r_71", "modelVersion": "rank-v37" }

POST /v1/events          (batched from clients and backend)
  [ { "userId": "u_42", "itemId": "i_88", "type": "click",
      "requestId": "r_71", "position": 3, "ts": ... } ]
```

**You:** The `requestId` links every click back to the exact list and model version that produced it. That's what makes training labels and A/B measurement trustworthy, including the position, so we can correct for position bias.

## Data model

**You:** There's an offline side and an online side.

```text
events (data lake)      user_id, item_id, type, request_id, position, ts
items                   item_id, title, category, price, attributes, created_at
item_embeddings         item_id -> float[128]   (ANN index, in memory)
online feature store    user:{id}  -> { long-term embedding, category affinities }
                        session:{id} -> { last 20 item ids, last categories }
                        item:{id}  -> { CTR 1h/24h, stock, price }
co_occurrence           item_id -> [ (item_id, score) x 200 ]   (item-item CF)
```

**You:** Raw events go to Kafka, then to a data lake (Parquet on S3) for training. The online feature store is a low-latency key-value store such as Redis or Cassandra, keyed by user, session or item, because serving does point lookups. Training reads the same feature definitions from the offline store, so features are computed the same way in both places. Skew between training and serving features is one of the most common causes of bad recommendations.

## High-level design

**You:** Here's the overall shape.

```text
 client --> Rec API --> +------------------------------------------------+
                        | 1. Candidate generation (parallel, ~1,000)     |
                        |   two-tower ANN | item-item CF | content-sim   |
                        |   trending/popular | recent session neighbors  |
                        +------------------------+-----------------------+
                                                 v
                        +------------------------------------------------+
                        | 2. Filter: seen/bought, out of stock, policy   |
                        | 3. Rank: GBDT/DNN with features  (~1,000 -> 50)|
                        | 4. Re-rank: diversity, exploration, rules      |
                        +------------------------+-----------------------+
                              ^ features         |
                      +-------+-------+          v  impressions
 events --> Kafka --> | Stream jobs   |      Kafka --> data lake
                      | (session,CTR) |                   |
                      +-------+-------+                   v
                              v               daily training (Spark/GPU)
                      online feature store    -> models + embeddings
```

**You:** **Serving path:** the rec API fans out to several candidate generators in parallel, each with a 30 ms budget, and unions their outputs into about 1,000 items. It drops items the user already bought, out-of-stock items and policy exclusions. The ranking model scores each candidate using user, item, session and cross features from the feature store, in one batched call. A re-ranker enforces diversity and inserts a few exploration slots, and we return 50 items and log the impression.

**You:** **Learning path:** every event goes through Kafka. Stream jobs update session features and item CTRs within seconds. Daily, training jobs rebuild embeddings, the co-occurrence table and the ranking model from the last N weeks of data, evaluate them offline, and publish them as versioned artifacts that the serving fleet hot-loads.

**Interviewer:** What if a candidate generator or the feature store is slow?

**You:** Every generator has a deadline; whichever ones haven't answered by 30 ms are skipped, and we rank what we have. If the feature store times out, the ranker uses default feature values, which degrades quality but not availability. If ranking itself fails, we return a precomputed "popular in your region and categories" list from cache. The page never shows an empty row.

> **Coach:** Multi-source retrieval with per-source deadlines is a pattern worth naming. It turns "the ML is slow" from an outage into a quality dip.

## Deep dive: Candidate generation and hybrid models

**Interviewer:** Let's go deeper on candidate generation. Why so many sources instead of one model?

**You:** Because each method is blind somewhere.

| Method | How | Strength | Weakness |
|--------|-----|----------|----------|
| Item-item collaborative filtering | Co-occurrence: items bought/viewed together, normalized (e.g. cosine over user sets) | Great "goes with X", explainable | Nothing for new items; popularity bias |
| Matrix factorization / two-tower | Learn user and item embeddings; score = dot product | Captures taste beyond co-occurrence | Needs history; new items have no embedding |
| Content-based | Embed item text, images, attributes; find similar to what the user engaged with | Works for new items immediately | Over-specializes, so recommendations feel samey |
| Popular / trending | Top items by region and category | Always available | Not personal |

**You:** So the hybrid is at the candidate level: each method contributes candidates, and the ranking model, which sees features from all of them, decides the final order. That's more robust than blending scores by hand.

**You:** For the two-tower model concretely: a user tower takes the user's long-term features plus their last 20 session items, and an item tower takes item ID, category, price and text embedding. Both output 128-dimensional vectors. Training uses purchases and add-to-carts as positives, with in-batch negatives. Item vectors are precomputed daily and loaded into an HNSW index; the user vector is computed at request time, so it reflects what I clicked a minute ago. An ANN query over 10 million vectors returns the top 500 in a few ms at about 95% recall.

**Interviewer:** Item-item CF over 10 million items sounds expensive. How do you compute it?

**You:** Daily, in Spark: for each user session, emit item pairs, count co-occurrences, and normalize by each item's popularity so best-sellers don't pair with everything. We cap sessions at 50 items to avoid quadratic blow-up from bots and keep only the top 200 neighbors per item. The result is a 10M × 200 table, served from a key-value store. At request time we take the user's last few items, look up their neighbors and merge.

**Interviewer:** What does the ranker optimize?

**You:** A multi-task model predicting probability of click, add-to-cart and purchase, combined as a weighted sum, with the purchase weight highest. Training data is impressions joined to outcomes using `requestId`, with position as a feature at training time and set to a constant at serving to reduce position bias. We start with a GBDT on a few hundred features and move to a neural ranker when the gains justify the serving cost.

## Deep dive: Cold start and feedback loops

**Interviewer:** Now cold start. A user signs up and opens the home page.

**You:** For a **new user**, collaborative signals are empty, so we lean on context and quickly learn:

1. **Context priors:** country, device, referral source and time of day pick a "popular for people like this" list.
2. **Onboarding:** if the product asks for interests, those categories seed the content-based generator.
3. **Session learning:** the user tower takes session items as input, so after two or three clicks the ANN results are already personal. No retraining needed.
4. **Exploration:** with no history, a larger share of slots, say 20%, goes to diverse popular items to learn preferences fast.

**You:** For a **new item**, the item tower can embed it from content alone (title, image and category embeddings, with the ID embedding treated as missing), so it's retrievable by ANN within the hour of being indexed. We also give new items an **exploration budget**: a small fraction of impressions, chosen by a bandit like Thompson sampling on observed CTR, so items that do well climb quickly and ones that don't stop getting slots.

**Interviewer:** Doesn't exploration hurt revenue?

**You:** A little, in the short term, and that's the trade-off. Without it there's a feedback loop: we only recommend what already sells, so only that gets data, and new items never get a chance. I'd cap exploration at around 5% of slots for established users, measure it in an A/B test, and treat it as an investment in catalog coverage.

**Interviewer:** How do you know a new model is better before shipping?

**You:** Offline metrics first: recall@500 for retrieval and AUC or NDCG for ranking, on a time-based holdout so we don't leak the future. Then an online A/B test of 1% of traffic for one to two weeks, measuring purchases per user and long-term retention, with guardrails on latency and diversity. Offline gains often don't translate online, so the A/B test is the decision.

> **Coach:** Naming the feedback loop and the explore/exploit trade-off is what separates a systems answer from a "use collaborative filtering" answer. Interviewers listen for it.

## Bottlenecks and trade-offs

**You:** Where it strains:

- **Ranking compute:** 10k requests/sec × 1,000 candidates = 10M scorings/sec. Batched GBDT inference on CPU handles that across a modest fleet; a neural ranker may need GPUs or a smaller candidate set.
- **Feature store hot keys:** popular items' features are read on almost every request. Cache them in-process on the ranking servers with a TTL of a few seconds.
- **Model rollout:** a broken model could tank revenue site-wide. We ship by shadow scoring, then canary at 1%, with automatic rollback on CTR or latency regressions.
- **10x spike** (a sale event): the serving tier scales horizontally; if latency rises, reduce candidates per source and skip the slowest generators.
- **Monitoring:** p99 per stage, candidate-source contribution, feature freshness, null-feature rate, CTR and purchase rate by model version, catalog coverage.

**You:** Trade-offs I chose: daily retraining plus real-time session features instead of fully online learning, which is cheaper and more stable; approximate retrieval that misses a few relevant items; and a small exploration tax for catalog health.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: several candidate generators (two-tower ANN, item-item CF, content similarity and trending) produce about 1,000 items under deadlines; a multi-task ranker scores them with features from an online store fed by Kafka; and a re-ranker adds diversity and exploration. Cold start is handled by content embeddings, session-aware user vectors and bandit exploration. Next, I'd add sequence models over the session for stronger short-term intent, multi-objective optimization that includes margin and returns, and privacy controls that let a user exclude items from their history.

**Interviewer:** Good.

## Cheat sheet

- **Core idea:** retrieval (cheap, ~1,000 candidates from several sources) then ranking (expensive, ~1,000 to 50) then re-ranking (diversity, exploration).
- **Numbers:** ~3k req/sec avg, 58k events/sec, 10M items × 128-d = 5 GB embeddings in an in-memory ANN index.
- **Hybrid:** collaborative (co-occurrence, two-tower) plus content-based plus popular, merged by a ranker that sees all signals.
- **Freshness:** daily model retrain, real-time session and CTR features through Kafka and stream jobs.
- **Cold start:** new users get context priors plus session-aware embeddings; new items get content embeddings plus an exploration budget.
- **Measurement:** log `requestId` and position; decide with A/B tests, not offline metrics alone.
- **Trap:** scoring the whole catalog per request, or recommending only what already sells (feedback loop).
