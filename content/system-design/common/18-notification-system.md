---
title: Design a Notification System
summary: Deliver billions of push, SMS and email notifications a day, respecting user preferences, never double-sending, and never letting a marketing blast delay a login code.
level: Medium
topics: [Message queues, Idempotency, Rate limiting, Priority queues, Retries]
---

## Clarify requirements

**Interviewer:** Let's design a notification system. Other services in the company call it to notify users by push, SMS and email.

**You:** OK. Who are the callers, and what kinds of notifications? I'm thinking of three very different classes: security messages like one-time login codes, transactional ones like "your order shipped", and marketing campaigns to millions of users.

**Interviewer:** All three. Dozens of internal services send transactional ones; the marketing team sends campaigns.

**You:** How fast must each class arrive?

**Interviewer:** Login codes within a few seconds. Transactional within a minute. Marketing can take an hour.

**You:** What control do users have? Per channel, per category, quiet hours?

**Interviewer:** Per category and per channel opt-outs, quiet hours in their own time zone. Security messages ignore opt-outs.

**You:** Is it worse to send a notification twice or to miss one?

**Interviewer:** You tell me.

**You:** It depends on the class. Missing a login code is worse than sending it twice. Two "your order shipped" pushes are annoying but harmless. But two charges of "$40 SMS spend" on a campaign, or the same promo twice, is real money and real annoyance. So I'd aim for at-least-once delivery internally, with strong deduplication so duplicates are rare, and I'd accept that a duplicate is possible in a narrow failure window for push and email.

**Interviewer:** OK. Scale: 500 million users, about 2 billion notifications a day, with campaigns of up to 100 million recipients.

**You:** Here's what I've got.

- **Functional:** an API for services to send a notification to a user (or a segment) by template; channels push, SMS and email; user preferences, quiet hours and frequency caps; scheduling; delivery status tracking.
- **Non-functional:** priority classes with latency targets (security in seconds, transactional within a minute, marketing within an hour); at-least-once internally with dedup; no single provider outage stops delivery; horizontally scalable to bursts of ~100k sends a second.

**Interviewer:** Yes.

> **Coach:** Splitting traffic into priority classes in the first two minutes is the most important move in this question. Almost every later decision, from queues and workers to rate limits, follows from it.

## Estimate scale

**You:** Let me size it.

| Quantity | Working | Result |
|----------|---------|--------|
| Average sends | 2B / 86,400 s | ~23k / sec |
| Campaign burst | 100M over 30 min | ~55k / sec on top |
| Peak | baseline peak + campaign | ~100k / sec |
| Notification log | 2B × ~500 bytes | ~1 TB / day; keep 90 days, ~90 TB |
| Mix | assume 85% push, 12% email, 3% SMS | SMS ~60M / day |

**You:** What matters: the throughput is high but each send is independent, so it parallelizes well. The real constraints are external. Providers like APNs, FCM, Twilio and SES have their own rate limits and outages, and SMS costs real money, maybe a cent or more each, so 60 million SMS a day is a significant bill. That pushes me toward per-provider rate limiting and making SMS the channel of last resort.

## API design

**You:** One send call, one for preferences, plus a provider callback.

```text
POST /v1/notifications                   headers: Idempotency-Key
  { "userId": "u_42", "type": "order_shipped", "priority": "transactional",
    "channels": ["push", "email"], "template": "order_shipped_v3",
    "data": { "orderId": "o_9" }, "sendAt": null }
  202 -> { "notificationId": "n_81" }

POST /v1/campaigns          { "segmentId": "s_7", "template": "...", "sendAt": ... }

PUT  /v1/users/{id}/preferences
  { "marketing": { "email": true, "push": false }, "quietHours": "22:00-08:00" }

POST /v1/providers/{name}/callback       (delivery receipts, bounces)
```

**You:** The send call returns 202 because delivery is asynchronous. The idempotency key is required and is chosen by the caller, for example `order_shipped:o_9`, so if the calling service retries, or two instances both react to the same event, we create one notification, not two.

## Data model

**You:** The main tables:

```text
notifications  (notification_id PK, idempotency_key UNIQUE, user_id, type,
                priority, template, data, send_at, created_at)
deliveries     (notification_id, channel, status: queued|sent|delivered|
                failed|suppressed, provider_msg_id, attempts, updated_at)
preferences    (user_id PK, per-category/channel flags, quiet_hours, tz)
devices        (user_id, device_token, platform, last_seen, valid)
```

**You:** Notifications and deliveries are high-volume, append-mostly, and accessed by ID or by user, so I'd use Cassandra or DynamoDB partitioned by `user_id`, with a TTL of 90 days. The idempotency check needs a strongly consistent conditional write, which DynamoDB's conditional put gives us; with Cassandra I'd use a lightweight transaction or a separate Redis `SET NX` with a 24-hour TTL in front. Preferences are small and read on every send, so they're cached in Redis with write-through.

## High-level design

**You:** Here's the overall shape.

```text
 services --> +----------------+  dedup, prefs,   +-------------------+
 campaigns -->| Notification   |  render, route   | Kafka topics by   |
              | API (stateless)|----------------->| channel+priority  |
              +-------+--------+                  | push.critical ... |
                      |                           | sms.bulk          |
                      v                           +---------+---------+
              +----------------+                            |
              | Notification + |               +------------+-----------+
              | delivery store |               v            v           v
              +-------^--------+         +----------+ +----------+ +---------+
                      |                  | Push     | | Email    | | SMS     |
                      |   status         | workers  | | workers  | | workers |
                      +------------------+-----+----+ +----+-----+ +----+----+
                                               v           v            v
              provider callbacks ---------> APNs/FCM     SES/...     Twilio
```

**You:** **Send path:** a service calls the API. We insert the notification with its idempotency key; if the key exists, we return the existing ID and stop. We load preferences and drop channels the user has opted out of, recording them as "suppressed" so support can see why. If it's quiet hours and not security-critical, we set `send_at` to the end of the quiet window. Then we render the template per channel and locale and publish one message per channel to the topic for that channel and priority.

**You:** **Delivery path:** channel workers consume their topics, look up device tokens or addresses, call the provider with a per-provider rate limiter, and record the result. Providers later call back with delivered or bounced receipts, which update `deliveries`.

**Interviewer:** How do campaigns to 100 million users get in?

**You:** Not through the per-user API. A campaign service expands the segment in batches, say 10,000 users per batch, from a precomputed segment table, and writes them to a `campaign.expand` topic. Expansion workers apply the same dedup, preference and quiet-hour logic, then publish to the bulk topics. Expanding inside one API request would take an hour and fail halfway.

> **Coach:** Recording suppressed sends, not just dropping them, is a nice operational detail. "Why didn't I get my notification?" is the number one support question for these systems.

## Deep dive: Priority and isolation

**Interviewer:** Let's go deeper on priority. How do you make sure a campaign doesn't delay a login code?

**You:** Isolation at every layer, not just a priority field.

| Layer | Mechanism |
|-------|-----------|
| Queue | Separate Kafka topics per (channel, priority): `sms.critical`, `sms.transactional`, `sms.bulk` |
| Workers | Separate consumer pools per topic, sized and autoscaled independently |
| Provider capacity | Rate limit split: e.g. 40% of SMS throughput reserved for critical, the rest shared |
| Admission | Campaigns are throttled at expansion time to a configured sends/sec |

**You:** A single queue with priority ordering doesn't work well in Kafka, since partitions are FIFO, so a backlog of 50 million bulk messages would sit in front of the OTP. Separate topics and separate workers mean a bulk backlog can't block anything else. The critical pool is small but always over-provisioned.

**Interviewer:** The provider limit is shared, though. Twilio gives you N messages a second total.

**You:** Right, so the rate limiter is per provider account, implemented as a token bucket in Redis that all SMS workers share. Critical workers draw from a reserved bucket first, and bulk workers only get what's left. When bulk is starved, it just waits in Kafka, which is the right outcome. For SMS I'd also keep two providers. If one's error rate spikes, a circuit breaker opens and traffic shifts to the other, critical first.

**Interviewer:** What about frequency caps, so we don't spam?

**You:** Per-user caps per category: at most, say, 3 marketing pushes a day. It's a Redis counter keyed `cap:{user}:{category}:{date}`, incremented atomically at routing time; over the cap, the send is suppressed. For high-volume social events, like "X liked your photo", we also **aggregate**: hold the first event for a short window like 5 minutes keyed by user and post, and send one "X and 4 others liked your photo".

## Deep dive: Delivery guarantees and deduplication

**Interviewer:** You said at-least-once. Where can duplicates come from, and how do you stop them?

**You:** From three places, each with its own fix.

1. **Caller retries.** The service times out and calls again. The required idempotency key plus a unique constraint on insert makes the second call return the same `notificationId`.
2. **Queue redelivery.** A worker sends the push, then crashes before committing its Kafka offset, so another worker gets the same message. Before calling the provider, the worker does a conditional update on the delivery row from `queued` to `sending` with an attempt token. A second worker sees `sending` or `sent` and skips it, unless the `sending` state is older than a timeout, meaning the first worker probably died.
3. **The provider call itself.** If we call APNs and the connection drops before the response, we can't know whether it went out. Retrying risks a duplicate; not retrying risks a miss. For critical messages we retry, because a duplicate login code is harmless. For marketing we don't retry ambiguous failures. Where providers accept a client message ID, we pass ours so they can dedupe on their side.

**Interviewer:** So exactly-once isn't possible?

**You:** Not end to end with external providers that aren't idempotent. What we can promise is "at most one send attempt per delivery row, except after an ambiguous failure", which in practice makes duplicates very rare. I'd rather state that honestly than claim exactly-once.

**Interviewer:** What about failures that aren't ambiguous?

**You:** Transient errors like timeouts, 5xx responses and throttling get exponential backoff with jitter: 1 s, 4 s, 16 s, up to a limit set per priority. Critical messages retry for a minute and then fail over channel, for example from push to SMS for a login code. Bulk retries for hours. Permanent errors are handled immediately. An APNs "unregistered" response marks the device token invalid, and an email hard bounce adds the address to a suppression list so we stop sending to it, which protects our sender reputation. After the last retry, messages go to a dead-letter topic with an alert.

> **Coach:** Saying "exactly-once isn't achievable here, and this is the precise guarantee we can give" scores higher than pretending. Interviewers often ask the exactly-once question specifically to see if you'll overclaim.

## Bottlenecks and trade-offs

**You:** Where it strains:

- **Provider outages:** multiple providers for SMS and email, circuit breakers, and Kafka buffering the backlog. Push has a single provider per platform, so for APNs we just queue and retry.
- **Hot users:** a celebrity gets 100k likes a minute. Aggregation windows and per-user caps keep that to a handful of notifications.
- **10x spike:** Kafka absorbs it; bulk lags first by design; critical keeps its reserved capacity.
- **Preference store:** cached; if Redis is unavailable we fall back to the database. If both are down, we hold marketing sends rather than risk violating an opt-out.
- **Monitoring:** end-to-end latency by priority (created to provider-accepted), queue lag per topic, provider error rates, suppression and bounce rates, duplicate rate (same key seen at the provider), and SMS spend per hour, with a budget alert.

**You:** Trade-offs I chose: at-least-once with dedup rather than at-most-once; separate topics and pools per priority, which is more infrastructure but gives real isolation; marketing held during outages rather than sent without preference checks; and aggregation, which delays some social notifications by minutes.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: callers send through an idempotent API; we check preferences, quiet hours and caps, render per channel, and publish to Kafka topics split by channel and priority; isolated worker pools deliver through rate-limited, multi-provider adapters with retries, dead letters and status tracking. Next, I'd add an in-app notification inbox as a channel that can't fail. I'd add send-time optimization, which picks when each user is most likely to engage. And I'd add per-template analytics so product teams can see which notifications get disabled most.

**Interviewer:** Good.

## Cheat sheet

- **Core idea:** API, then dedup, preferences, render, then Kafka topics per (channel, priority), then isolated worker pools, then providers.
- **Numbers:** 2B/day ≈ 23k/sec avg, ~100k/sec with a campaign; SMS is the expensive, rate-limited channel.
- **Priority:** separate topics, separate workers, reserved provider capacity; a bulk backlog never blocks a login code.
- **Dedup:** caller idempotency key with a unique insert; conditional state change before sending; provider message IDs where supported.
- **Guarantee:** at-least-once internally; honest that ambiguous provider failures can duplicate.
- **Retries:** exponential backoff with jitter, per-priority limits, channel failover for critical, DLQ; invalidate dead tokens and hard bounces.
- **Trap:** one queue with a priority field. FIFO partitions put the OTP behind the campaign.
