---
title: Design a Fraud Detection System
summary: Score every payment in real time and block, challenge or allow it within a 100 ms budget, while labels arrive weeks late and attackers keep adapting.
level: Hard
topics: [ML serving, Feature store, Stream processing, Rules engine, Feedback loops]
---

## Clarify requirements

**Interviewer:** Design a fraud detection system for a payments platform. Every payment gets scored in real time, and fraudulent ones get blocked.

**You:** OK. Where does it sit? Inline, so the payment waits for our decision before going to the card network, or after the fact?

**Interviewer:** Inline. The payment can't proceed until you answer.

**You:** Then what's the latency budget, and what do we do if we can't answer in time?

**Interviewer:** Under 100 ms at p99. If you're down, payments still have to flow.

**You:** What decisions can we make? Just allow or block, or also things like "send to manual review" or "challenge with 3-D Secure"?

**Interviewer:** Allow, block, review, or request 3-D Secure.

**You:** Where do the labels come from? I'm guessing chargebacks, plus merchants marking payments as fraud, plus analysts.

**Interviewer:** Yes. Chargebacks arrive anywhere from days to a few months after the payment.

**You:** Do merchants get a say? Some merchants are fine with more risk, and some want to write their own rules, like "block if the card country doesn't match the IP country".

**Interviewer:** Yes. Merchants can write rules on top of our model.

**You:** And scale?

**Interviewer:** About 6,000 payments a second at peak.

**You:** Summary:

- **Functional:** score each payment inline and return allow, block, review or 3-D Secure, with reasons; let merchants add rules; collect labels from disputes, merchants and analysts; retrain and redeploy models.
- **Non-functional:** p99 under 100 ms; fail open to a safe fallback if the model is unavailable; low false positive rate, since every wrong block is a lost sale; adapt to new attack patterns within hours, not months.

**Interviewer:** Good.

> **Coach:** Asking what happens when you're down is the key availability question here. The answer, "fail open with a fallback", shapes the design: fraud scoring must never take down payments.

## Estimate scale

**You:** Numbers:

| Quantity | Working | Result |
|----------|---------|--------|
| Scoring requests | given | ~6k / sec peak |
| Feature lookups | ~20 entities and windows per payment | ~120k key reads / sec |
| Feature updates | every payment updates ~10 counters | ~60k writes / sec |
| Decision logs | 6k / sec × ~5 KB (features plus score) | ~2.5 TB / day at peak rates |

**You:** The model itself is cheap: a gradient-boosted tree ensemble scores in about a millisecond on CPU. The real cost is **feature retrieval**: 120k reads a second, all inside a 100 ms budget, so it has to be an in-memory key-value store queried in parallel. And logging every scored payment with its exact feature values is essential for training, which is where the terabytes go.

## API design

**You:** One synchronous call, one feedback call, and rule management.

```text
POST /internal/fraud/score
  { "payment_id": "pi_1", "amount": 25000, "currency": "usd",
    "merchant_id": "m_9", "card_fingerprint": "fp_ab", "bin": "424242",
    "ip": "203.0.113.7", "device_id": "dv_77", "email_hash": "e_31",
    "billing_country": "US" }
  -> 200 { "score": 0.83, "decision": "request_3ds",
           "reasons": ["card_velocity_1h", "ip_country_mismatch"],
           "model_version": "gbt-2026-12-10" }

POST /internal/fraud/labels
  { "payment_id": "pi_1", "label": "fraud", "source": "chargeback",
    "reason_code": "10.4" }

PUT /v1/radar/rules/{id}
  { "action": "block",
    "predicate": "card_country != ip_country AND amount > 50000" }
```

**You:** The reasons matter: merchants want to know why a payment was blocked, and analysts need them for review.

## Data model

**You:** Three stores, each for a different access pattern.

```text
Online feature store (Redis cluster or similar, keyed by entity):
  card:fp_ab   -> { attempts_1h, declines_24h, distinct_merchants_24h, ... }
  ip:203...    -> { distinct_cards_1h, attempts_10m, ... }
  device:dv_77 -> { distinct_cards_24h, accounts_seen, ... }
  merchant:m_9 -> { decline_rate_10m, avg_amount_30d, ... }

Decision log (Kafka, then warehouse):
  payment_id, ts, features{...}, score, decision, model_version, rules_fired

Labels (warehouse):
  payment_id, label, source, reported_at
```

**You:** The online store is keyed by entity, because at scoring time we look up exactly the card, IP, device, email and merchant on this payment. That's point lookups only, which is why an in-memory key-value store fits. The decision log is append-only and gets joined with labels in the warehouse to build training sets.

## High-level design

**You:** Here's the overall shape.

```text
 payment service
      | score (100 ms budget)
      v
 +---------------------------------------------+
 | Scoring service                             |
 |  1. fetch features (parallel)  ------------+--> online feature store
 |  2. pre-model rules (blocklists)            |         ^
 |  3. model inference (in-process GBT)        |         | counters
 |  4. merchant rules + thresholds -> decision |         |
 +---------------------+-----------------------+  +------+--------+
                       | decision log            | Stream jobs   |
                       v                         | (Flink):      |
                  +---------+                    | velocity      |
                  |  Kafka  |------------------->| windows       |
                  +----+----+                    +---------------+
                       |
                       v
      +-------------------+     +------------------+     +-----------+
      | Warehouse: logs + |<----| Labels: disputes,|     | Training, |
      | labels joined     |     | merchant, review |     | backtest, |
      +---------+---------+     +------------------+     | shadow    |
                |------------------------------------->  +-----+-----+
                                                               |
                                    model registry --> scoring service
```

**You:** **Scoring path:** the payment service sends the payment. The scoring service fetches about 20 feature keys from the online store in parallel. It applies hard rules first, such as known-stolen card fingerprints or sanctioned IPs, which short-circuit. Then it runs the model, applies merchant rules and the merchant's thresholds, and returns a decision. It writes the full feature vector and decision to Kafka asynchronously.

**You:** **Learning path:** stream jobs consume payment events and update velocity counters. Labels flow in from disputes and reviews. A nightly job joins logged features with labels, trains a candidate model, backtests it, runs it in shadow mode against live traffic, and promotes it if it beats the current model.

**Interviewer:** Why log features at scoring time? You could recompute them when you train.

**You:** Because recomputing them later gives different values. "Attempts on this card in the last hour" looks different a month later once you know what happened. Training on values the model couldn't have seen at decision time is leakage, and the model will look great offline and disappoint in production. Logging exactly what we served avoids that train-serve skew.

> **Coach:** Point-in-time correct features are a senior-level detail in any ML system design. Mention them whenever features change over time.

## Deep dive: Real-time features within the latency budget

**Interviewer:** Break down your 100 ms. And how do velocity counters stay fresh enough to catch an attack in progress?

**You:** Budget at p99:

| Step | Budget |
|------|--------|
| Network in and out | ~10 ms |
| Parallel feature fetch | ~15 ms |
| Rules and model inference | ~5 ms |
| Merchant rules, decision, response | ~5 ms |
| Headroom for GC, retries, tail | ~65 ms |

**You:** We keep a big buffer on purpose, because tail latency compounds. Every feature fetch has a hard timeout of about 20 ms. If a key times out, we use a default value and set a "feature missing" flag that the model was trained to see. A slow shard then makes the score slightly worse rather than making the payment slow.

**You:** For freshness, there are two tiers.

- **Synchronous counters** for the attack patterns that move fastest, like card testing, where a bot tries thousands of stolen cards against one merchant in minutes. The scoring service itself increments a few counters as part of the request, such as attempts per IP and per merchant in a 10-minute window, using Redis sorted sets or bucketed counters with TTLs. The next payment sees them immediately.
- **Streaming aggregates** for everything else, like 24-hour or 30-day distinct counts per card or device. Flink computes these with sliding windows and writes them to the store, typically within a few seconds.

**Interviewer:** What if the whole feature store goes down?

**You:** Then we fail open, but not naively. The scoring service falls back to a rules-only mode using fields on the request itself, like amount, BIN country versus IP country, and blocklists cached locally in memory. We'd tighten thresholds slightly for the duration. Payments keep flowing, and we alert. What we never do is block all payments because fraud scoring is unhealthy; the cost of that is far larger than a few minutes of weaker protection.

## Deep dive: Feedback loop, false positives and adaptive attackers

**Interviewer:** How do you choose where to set the block threshold?

**You:** By expected cost per merchant, not one global number. For a payment with fraud probability p and amount A:

- Allowing it costs about **p × (A + dispute fee)**, since a fraudulent payment becomes a chargeback.
- Blocking it costs about **(1 − p) × margin × A**, the profit lost if it was a good customer, plus the customer's frustration.

**You:** Block when the first exceeds the second. A merchant selling digital gift cards with thin margins and high resale value tolerates much less risk than a SaaS company with 80% margins. In between, a "request 3-D Secure" band asks the cardholder to authenticate. It adds a little friction, and liability for fraud on authenticated payments generally shifts to the issuer.

**Interviewer:** Labels come months late, and you never learn whether a blocked payment was really fraud. Doesn't your training data get biased?

**You:** Yes, both problems are real.

- **Label delay:** most chargebacks arrive within 30–60 days, but some take longer. We train on payments that are at least 60–90 days old, and use faster, noisier signals, like early fraud warnings from issuers and merchant refunds tagged as fraud, to watch recent performance.
- **Selection bias:** if we block everything above 0.8, we never see outcomes for those payments, and the next model learns from a skewed sample. The standard fix is a tiny randomized holdout: allow a small fraction, say 0.1%, of payments just above the threshold, capped by amount, and weight them during training. That buys an unbiased estimate of how good the blocks are.

**Interviewer:** Attackers adapt. Your model retrains nightly at best. What happens on day one of a new attack?

**You:** That's what the rules engine is for. Analysts and automated anomaly detection watch block rates, decline rates and new clusters, like many cards sharing one device. When a pattern appears, a rule can ship in minutes, scoped to a merchant or a BIN range. The model catches up at the next retrain, and the rule gets retired. On top of that, **network features** make the system hard to evade: a device or email that touched fraud at any merchant on the platform is a strong signal, and attackers can't easily change all of their devices, cards, IPs and emails at once. Stripe has said publicly that Radar uses signals from across its network, which is exactly this advantage.

**You:** For card testing specifically, we look at per-merchant decline-rate spikes and small-amount bursts, and respond by rate limiting, adding a CAPTCHA to the merchant's checkout, or blocking the source, rather than scoring each payment individually.

> **Coach:** Interviewers grade the feedback-loop answer heavily: label delay, the bias from never seeing outcomes of blocked payments, and rules as the fast path. Most candidates only cover model training.

## Bottlenecks and trade-offs

**You:** Where it strains:

- **Hot keys:** a card-testing attack hammers one merchant's counters. Bucketed counters spread across keys (`merchant:m_9:b0..b15`), summed at read time.
- **10× spike:** scoring is stateless and scales horizontally; the feature store is sharded by entity with replicas; models are loaded in-process, so there's no separate model-server hop to scale.
- **Model rollout risk:** new models go through shadow mode, then 1% canary, with automatic rollback if block rate or score distribution moves beyond set bounds.
- **Monitoring:** p99 latency, feature timeout rate, block rate and 3-D Secure rate per merchant, score distribution drift, and dispute rate trending against prediction.

**You:** Trade-offs: fail open with fallback rules over fail closed; a simple GBT model in-process instead of a heavier deep model behind a network hop, trading some accuracy for predictable latency; and per-merchant thresholds, which add configuration but match how merchants experience risk.

## Wrap-up

**Interviewer:** What next?

**You:** To recap: an inline scoring service with a strict 100 ms budget pulls real-time velocity features from an in-memory store, runs hard rules, an in-process model and merchant rules, and fails open to a rules-only mode. Every decision is logged with its exact features, labels arrive from disputes and reviews, and models retrain, backtest and shadow before promotion. Next I'd add graph features, like connected components of cards, devices and emails, to spot fraud rings. I'd also add an analyst case-management tool that feeds labels back faster, and per-merchant model calibration for large merchants with their own fraud patterns.

**Interviewer:** Good.

## Cheat sheet

- **Core idea:** inline scoring (rules, then model, then merchant rules), with real-time features from an in-memory store and a fallback when it fails.
- **Numbers:** 6k payments/sec, ~120k feature reads/sec, p99 under 100 ms with most of the budget held as headroom.
- **Features:** synchronous counters for the fastest attacks, streaming windows for the rest; log the exact served values to avoid train-serve skew.
- **Threshold:** block when p × (amount + fees) exceeds (1 − p) × lost margin; use 3-D Secure as the middle band.
- **Feedback loop:** labels lag 30–90 days; a small randomized holdout fixes selection bias from blocked payments.
- **Adaptation:** rules ship in minutes, models retrain daily or weekly; cross-merchant network signals are the moat.
- **Trap:** failing closed. A fraud system outage should never stop all payments.
