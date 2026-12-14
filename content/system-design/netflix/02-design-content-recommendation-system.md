---
title: Design a Content Recommendation System
summary: Build each member's personalized homepage of rows from a catalog of thousands of titles, fresh within minutes of what they watch, in under 200 ms.
level: Hard
topics: [ML serving, Feature store, Candidate generation, Ranking, Caching, A/B testing]
---

## Clarify requirements

**Interviewer:** Let's design the recommendation system for a streaming service like Netflix. Members should see titles they're likely to watch.

**You:** OK. Where do recommendations show up? A single "Recommended for you" list, or the whole homepage, which on Netflix is a grid of rows like "Because you watched X" and "Trending now"?

**Interviewer:** The homepage. Rows of titles, each row with a theme.

**You:** That makes it two problems: which titles go in each row, and which rows go on the page in what order. Next, scale. How many members and profiles, how big is the catalog, and how often is the homepage loaded?

**Interviewer:** About 250 million accounts, and around 400 million profiles. The catalog is a few thousand titles per country, maybe 20,000 globally. Assume around 50,000 homepage loads per second at peak.

**You:** How fresh do recommendations need to be? If I finish a thriller, should my homepage change within seconds, minutes, or by tomorrow?

**Interviewer:** By the next time you return to the homepage, so within a minute or two. A nightly refresh alone isn't good enough.

**You:** What are we optimizing for? Clicks are easy to measure but they reward clickbait. I'd assume the goal is long-term satisfaction, measured through retention, with hours watched and completion rate as faster proxies.

**Interviewer:** Yes. Retention is the north star; it's slow, so we use proxies.

**You:** A few product questions. Do new members and new titles matter, meaning cold start? Do rows need an explanation like "Because you watched X"? And should a member's page be diverse, not ten nearly identical crime dramas?

**Interviewer:** Yes to all three. And every change to the algorithm ships through A/B tests.

**You:** Then here's what I've got.

- **Functional:** generate a personalized homepage per profile, as ordered rows of ordered titles, each row with an explanation; respect country licensing and maturity rating; reflect recent viewing within a couple of minutes; handle new members and new titles; support A/B tests of any model or page policy.
- **Non-functional:** p99 under 200 ms for the homepage; around 50k page loads/sec at peak; always return something, even if it's a fallback; optimize long-term engagement, not clicks.

**Interviewer:** Agreed.

> **Coach:** Asking what you're optimizing for is the senior question in any recommender interview. The answer (retention, with proxies) shapes the training labels, the metrics and the A/B tests, so get it on the table before talking about models.

## Estimate scale

**You:** Let me size it.

| Quantity | Working | Result |
|----------|---------|--------|
| Homepage loads | given | ~50k / sec peak |
| Titles scored per load | ~40 rows × ~40 titles, from ~2,000 candidates | ~2k candidates scored |
| Scoring work | 50k × 2k | ~100M model scores / sec at peak |
| Interaction events | 400M profiles × ~200 events/day | ~80B / day, ~1M / sec |
| Profile embeddings | 400M × 256 floats × 4 bytes | ~400 GB |
| Title embeddings | 20k × 256 × 4 bytes | ~20 MB |

**You:** Three conclusions. First, scoring 2,000 candidates with a heavy deep model for every page load, 100 million scores a second, is expensive. So I'd precompute most of the work and keep the online model light, or only rerank a shortlist online. Second, the catalog is tiny. Title embeddings fit in memory on every server, so retrieval doesn't need a distributed approximate nearest neighbor index the way YouTube-scale catalogs do; brute-force dot products over a few thousand titles take well under a millisecond. Third, the event stream, around a million a second, is the input to both training and real-time features, so it's a Kafka-sized firehose.

**Interviewer:** So the catalog size changes your design?

**You:** Yes. With millions of items, candidate generation is the hard retrieval problem. With a few thousand, retrieval is cheap and the hard parts become ranking quality, page construction and freshness.

## API design

**You:** One read API for clients, one internal event stream.

```text
GET /v1/home?profileId=p_42&device=tv&rows=40&cursor=...
  200 -> { "rows": [ { "rowId": "byw:t_77",
                       "title": "Because you watched X",
                       "items": [ { "titleId": "t_9", "artworkId": "a_3" } ]
                     } ],
           "requestId": "r_1", "nextCursor": "..." }

event stream (Kafka): { profileId, titleId, type: impression|play|
                        playSeconds|complete|thumbsUp|thumbsDown|search,
                        rowId, position, requestId, ts }
```

**You:** The `requestId` is important: impressions and plays reference it, so we can join exactly what was shown with what was clicked. That's how we get negative examples for training, titles shown but not played, and it's how A/B metrics are attributed.

## Data model

**You:** The stores, each chosen by access pattern:

```text
feature store (online, KV by profileId)
  profile features: embedding, genre affinities, recent plays (last 50),
                    country, maturity, device mix, tenure
  title features:   embedding, popularity by country (1h/1d/7d), age, tags
precomputed pages (KV by profileId + experiment cell)
  ordered rows with candidate lists and offline scores, built hourly/daily
event log: Kafka -> data lake (Parquet on object storage), partitioned by date
model registry: versioned model artifacts + feature schema
```

**You:** The online feature store is a key-value store with single-digit-millisecond reads, keyed by `profileId`. Cassandra fronted by a memcached-style cache works; Netflix has written about using EVCache for this kind of precomputed data. The offline store is the data lake, and the critical rule is that offline and online features are computed by the same code, or the model trains on values it never sees in production.

## High-level design

**You:** Here's the overall shape, split into offline, nearline and online.

```text
OFFLINE (hours)              NEARLINE (seconds-minutes)    ONLINE (<200 ms)
+-----------------+          +--------------------+       +---------------+
| Data lake       |          | Kafka events       |       | Home service  |
| training jobs   |          +---------+----------+       +---+-------+---+
| (MF, deep nets) |                    |                      |       |
+--------+--------+                    v                      v       |
         |                   +--------------------+   +------------+  |
         | models,           | Stream processor   |   | Precomputed|  |
         | embeddings,       | (recent plays,     |   | page store |  |
         | page batch jobs   |  trending counts)  |   +------------+  |
         v                   +---------+----------+                   |
+-----------------+                    |                              v
| Model registry  |                    v                    +----------------+
| + batch outputs |--------> +--------------------+ <-------| Online ranker  |
+-----------------+          | Online feature     |         | + page builder |
                             | store              |         +----------------+
                             +--------------------+
```

**You:** **Offline:** daily jobs train the models on the event log, produce title embeddings and per-profile embeddings, and precompute a draft homepage for each active profile: candidate lists per row type with offline scores.

**You:** **Nearline:** a stream processor (Flink, for example) consumes the events and updates the feature store within seconds: the profile's recent plays, thumbs, and per-country trending counts. When a profile finishes something notable, it can also trigger a recompute of that profile's precomputed page.

**You:** **Online read path:** the home service loads the precomputed page and the fresh features, then the online ranker rescores a shortlist using current context such as time of day, device and what was just watched. The page builder then picks and orders rows, dedupes titles across rows, applies country and maturity filters, and returns the page.

**Interviewer:** Why precompute at all? Why not compute everything online?

**You:** Cost and latency. A deep model over 2,000 candidates, times 50k pages a second, is a lot of GPU for a page that mostly hasn't changed since yesterday. Precomputing does the heavy lifting once a day per profile, about 400M profiles a day, which is roughly 5k profiles a second spread evenly. Online, we only rerank a few hundred items with a lighter model. If the online ranker is down, we serve the precomputed page as-is, so we degrade to slightly stale rather than empty.

> **Coach:** Offline, nearline, online is the standard decomposition for recommenders, and naming the fallback at each layer is what makes it a production design rather than a diagram.

## Deep dive: Candidates, ranking and the feature store

**Interviewer:** Go deeper on the models. Where does collaborative filtering fit, and where does deep learning?

**You:** In layers. Candidate generation uses several cheap sources, each with its own row type:

- **Collaborative filtering:** matrix factorization on the profile-by-title play matrix, using implicit feedback (minutes watched, completion) rather than star ratings. It gives a profile embedding and a title embedding; dot products give affinity.
- **Item-to-item similarity:** titles co-watched by the same profiles. That's what powers "Because you watched X", and it's also the explanation.
- **Content-based:** genre, cast, tags, and embeddings from synopsis text. These matter for new titles with no viewing yet.
- **Popularity:** trending in your country in the last hours or days.
- **Continue watching:** titles with partial progress, which is a lookup rather than a model.

**You:** Ranking is where deep learning earns its cost. The ranker takes profile features, title features and context features, and predicts the probability of a meaningful play, say watching more than 15 minutes or finishing an episode, rather than a click. A gradient-boosted tree model is a strong, cheap baseline; a deep model with embedding inputs and sequence features over recent plays usually wins in A/B tests once you have enough data. I'd train on impressions joined to outcomes, with shown-but-not-played as negatives.

**Interviewer:** What does the feature store actually buy you?

**You:** Two things. Training and serving use identical feature definitions, which prevents training/serving skew. And it gives point-in-time correctness: when we build training data for an impression from last Tuesday, we must use the features as they were last Tuesday, not today's values, or the model learns from the future. The feature store logs feature snapshots at serving time, and training joins on those snapshots.

**Interviewer:** How do you get recent signals into ranking? Say I just finished a horror movie.

**You:** The stream processor appends that play to the profile's recent-plays list in the feature store within seconds. On the next homepage load, the online ranker sees it as a sequence feature, and the page builder can promote a "Because you watched [horror movie]" row using the item-to-item candidates, which are precomputed per title, so no profile recompute is needed. The full precomputed page catches up on the next batch.

> **Coach:** Point-in-time correctness is a strong detail to volunteer. Many candidates mention a feature store, but few can say what bug it prevents.

## Deep dive: Cold start, diversity and explanation

**Interviewer:** How do you handle cold start for new members and new titles?

**You:** Differently for each.

**You:** **New member:** at sign-up we can ask them to pick a few titles they like; even three picks give item-to-item candidates. Before that, use country, language, device and time-of-day popularity. Then lean on exploration: the first sessions show broader rows so we learn fast. After a handful of plays, the member's profile embedding can be estimated by folding those plays into the existing factorization without retraining.

**You:** **New title:** there's no viewing data, so collaborative filtering can't place it. We use content features and embeddings learned from metadata, which map a new title near similar old ones. Popularity on launch day comes from nearline trending counts within hours. And a small, controlled exploration budget, a few slots per page, shows new titles to profiles predicted to like them, so we collect signal quickly. Without exploration, a new title that's never shown never gets data, and the model never learns it's good.

**Interviewer:** And diversity versus relevance? If ranking says your top 40 are all crime dramas, what's wrong with showing them?

**You:** Each one is individually relevant, but the page as a whole is a bad bet: if the member isn't in a crime mood tonight, the entire page fails. So the page builder optimizes the page, not the items. Options:

| Approach | How it works | Trade-off |
|----------|--------------|-----------|
| Hard rules | Max N titles per genre per row, dedupe across rows | Simple, but crude |
| Maximal marginal relevance | Greedily pick the next item by relevance minus similarity to items already chosen | One tunable knob, cheap |
| Page-level model | Score whole rows and their positions, rewarding coverage of the member's interests | Best results, hardest to train |

**You:** I'd start with MMR within rows plus dedupe across rows, and a row-selection step that covers several of the member's taste clusters near the top of the page. The diversity weight is an A/B-tested parameter.

**Interviewer:** And explanations?

**You:** They come from which candidate source produced the row: "Because you watched X" is literally the item-to-item seed, "Trending in your country" is the popularity source. Generating the explanation from the actual source keeps it honest. Artwork is a related lever: Netflix has written publicly about choosing artwork per member, which is a bandit problem on top of the ranking.

**Interviewer:** How do you know any of this works?

**You:** Offline metrics like recall at K and NDCG filter out bad models cheaply, but they're only a gate. Every change ships as an A/B test with a holdout, measured on hours watched and, for bigger changes, retention over weeks. The home service reads the profile's experiment cell, picks the model version and page policy for that cell, and logs the cell on every impression.

## Bottlenecks and trade-offs

**You:** Here's what could strain.

- **Batch job failure:** if tonight's precompute fails, we keep serving yesterday's pages plus nearline updates. Staleness of a day is acceptable; an empty homepage is not.
- **Launch-day spikes:** a big release drives homepage loads up 3–5×. The online ranker scales horizontally, and under load we skip online reranking and serve precomputed pages.
- **Feature store latency:** one multi-get per request, with a 20–30 ms timeout; on timeout, rank without fresh features.
- **Feedback loops:** the model learns from what it showed, so popular titles get more popular. Exploration slots and logging the probability that each item was shown, for off-policy correction, counter that.
- **Monitoring:** homepage p99 and fallback rate, feature freshness lag, play rate per row position, and the share of plays coming from recommendations.

**You:** The trade-offs I chose: precomputation over fully online scoring, giving up some freshness to save cost and latency; a small exploration budget, giving up some short-term relevance for long-term learning; and page-level diversity over item-level accuracy.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: cheap candidate sources, including collaborative filtering, item-to-item, content-based and trending; a learned ranker predicting meaningful plays; a page builder that balances relevance and diversity; a feature store that keeps training and serving consistent; and an offline, nearline, online split so the page is cheap, fresh and always available. With more time, I'd add personalized artwork selection with contextual bandits, a sequence model over the full viewing history, and long-term holdouts to measure the effect on retention, not just hours.

**Interviewer:** Good, let's stop there.

> **Coach:** End with measurement. A recommender is only as good as its evaluation loop, and interviewers at streaming companies probe that more than model architecture.

## Cheat sheet

- **Core idea:** candidate generation, then ranking, then page construction; split into offline (heavy), nearline (fresh features) and online (light rerank).
- **Numbers:** ~50k page loads/sec, ~2k candidates per page; catalog of ~20k titles fits in memory, so retrieval is cheap.
- **Models:** matrix factorization on implicit feedback for candidates; a gradient-boosted or deep ranker predicting meaningful plays, not clicks.
- **Feature store:** same definitions offline and online, plus point-in-time snapshots to avoid training/serving skew.
- **Cold start:** onboarding picks and popularity for members; content embeddings plus an exploration budget for titles.
- **Diversity:** optimize the page with MMR and cross-row dedupe; explanations come from the candidate source.
- **Trap:** scoring everything with a heavy model on every request, or optimizing click-through instead of long-term satisfaction.
