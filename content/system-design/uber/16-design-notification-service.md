---
title: Design Notification Service
summary: Deliver trip and order updates over push, SMS, email and in-app exactly when they matter, without duplicates, ignored preferences or a single provider outage stopping delivery.
level: Medium
topics: [Message queues, Idempotency, Retries and backoff, Provider failover, Priority queues]
---

## Clarify requirements

**Interviewer:** Let's design the notification service for a ride-hailing and delivery app. Other services say "tell this user their driver has arrived" or "your order is on its way", and we deliver it over push, SMS, email or in-app.

**You:** OK. Who decides the channel: the calling service, or us based on the user's preferences?

**Interviewer:** The caller says what happened and how important it is. You decide channels.

**You:** Are all notifications equal? "Your driver has arrived" seems very different from a weekend promo.

**Interviewer:** Very different. Trip and order updates are time-critical. Marketing is bulk and can wait.

**You:** Then I'll treat priority as a first-class concept. Does a time-critical message ever expire? "Driver arriving in 2 minutes" is useless 10 minutes later.

**Interviewer:** Yes. If it can't be delivered in time, don't send it.

**You:** What latency do you expect for the critical ones, and is there a fallback if push doesn't arrive?

**Interviewer:** A few seconds end to end for push. For a handful of critical events, like "driver arrived", fall back to SMS if push isn't delivered.

**You:** What about preferences and legal rules: opt-outs, quiet hours, SMS "STOP" replies?

**Interviewer:** All must be respected. Marketing obeys opt-outs and quiet hours. Transactional messages ignore quiet hours but still respect channel opt-outs where the law requires.

**You:** Scale?

**Interviewer:** About 500 million notifications a day across all channels.

**You:** Let me summarize.

- **Functional:** accept notification requests with a type, recipient, priority and expiry; choose channels from type, preferences and device state; render localized templates; send through push (APNs, FCM), SMS, email and in-app; fall back between channels for critical types; track delivery status; honor opt-outs, quiet hours and per-user frequency caps.
- **Non-functional:** critical push within ~2 s p99; no duplicate sends to a user for the same event; at-least-once inside our system; survive a provider outage; marketing volume never delays critical traffic.

**Interviewer:** Yes.

> **Coach:** The expiry question is a strong one. It shows you know that a late notification can be worse than none, and it justifies dropping messages, which most candidates assume is never allowed.

## Estimate scale

**You:** Some quick numbers.

| Quantity | Working | Result |
|----------|---------|--------|
| Notifications | 500M / day ÷ 86,400 s | ~6k / sec avg, ~25k / sec peak |
| Channel mix | ~85% push, ~10% in-app, ~3% email, ~2% SMS | ~10M SMS / day |
| Status events | ~3 per notification (sent, delivered, opened) | ~1.5B writes / day, ~17k / sec |
| Tracker storage | 1.5B × ~200 bytes, keep 30 days | ~9 TB |

**You:** What this tells me: throughput is moderate and spread across stateless workers, so that's fine. The tracker is write-heavy, which points to a wide-column store with a TTL. And SMS at ~10M a day costs real money, so SMS should be a deliberate fallback, not a default.

## API design

**You:** One main call, plus preferences and status.

```text
POST /v1/notifications
  { "eventId": "trip_881:driver_arrived", "userId": "u_42",
    "type": "DRIVER_ARRIVED", "priority": "critical",
    "expiresAt": "2026-12-13T18:04:00Z",
    "data": { "driverName": "Sam", "plate": "7ABC123" } }
  -> 202 { "notificationId": "n_..." }

PUT /v1/users/{userId}/preferences
  { "marketing": { "push": true, "email": false, "sms": false },
    "quietHours": { "start": "22:00", "end": "07:00", "tz": "Europe/London" } }

GET /v1/notifications/{notificationId}
  -> { "attempts": [ { "channel": "push", "provider": "apns",
                       "status": "DELIVERED", "at": ... } ] }
```

**You:** `eventId` is the dedup key and comes from the caller, because only the caller knows that two requests describe the same real-world event. The call returns `202` as soon as the request is durably queued.

## Data model

**You:** Four stores, each matched to its access pattern.

```text
preferences   user_id -> { per category x channel opt-in, quiet hours, tz,
                           locale }                 DynamoDB/Cassandra + cache
devices       user_id -> [ { token, platform, app_version, last_seen } ]
dedup         "eventId:userId" -> notificationId    Redis, TTL 24 h
attempts      (notification_id, attempt_no) -> channel, provider, status,
              provider_msg_id, error, ts            Cassandra, TTL 30 days
templates     (type, channel, locale, version) -> body
```

**You:** Preferences and devices are point lookups by `user_id` on every send, so a key-value store with a read-through cache is right. Attempts are append-heavy and only queried by notification ID or user, so Cassandra partitioned by `notification_id`, with a secondary table by `user_id` for support tooling.

## High-level design

**You:** Here's the overall shape.

```text
 trip / order / marketing services
              |  POST /notifications
              v
     +------------------+    dedup     +-------+
     | Ingest API       |------------->| Redis |
     +--------+---------+              +-------+
              | by priority
     +--------+-----------+-------------------+
     v                    v                   v
  [critical]          [standard]          [bulk]     Kafka topics
     |                    |                   |
     +--------------------+-------------------+
              v
     +------------------+  prefs, devices, templates
     | Router workers   |<--------------------------
     | (channel select, |
     |  render, expiry) |
     +--+-----+-----+---+
        |     |     |
        v     v     v
     +----+ +----+ +-------+    +--------------------+
     |Push| |SMS | |Email  |--->| Providers (APNs,   |
     |adp.| |adp.| |adapter|    | FCM, SMS x2, email)|
     +-+--+ +-+--+ +---+---+    +---------+----------+
       |      |        |                  | delivery receipts
       v      v        v                  v
     +--------------------------------------------+
     | Delivery tracker (Cassandra) + retry topics|
     +--------------------------------------------+
```

**You:** **Send path:** the ingest API validates the request and does an atomic `SET eventId:userId NX EX 86400` in Redis. If the key already exists, it returns the existing notification ID and stops. Otherwise it writes to the Kafka topic for that priority, partitioned by `userId` so one user's messages stay in order. Router workers consume, drop the message if `expiresAt` has passed, load preferences and devices, pick channels, render the template in the user's locale, and hand off to the channel adapters. Each adapter calls a provider and writes an attempt record.

**You:** **Status path:** providers report delivery asynchronously: APNs and FCM return per-token errors, SMS providers send delivery receipts by webhook, and email providers send bounces. The tracker records them and triggers follow-ups. For example, an APNs "unregistered" error deletes that device token, and an SMS "STOP" reply sets the user's SMS opt-out.

**Interviewer:** Why three topics instead of one with a priority field?

**You:** Because a queue can't reorder. If marketing pushes 50 million messages into the same topic, a "driver arrived" message waits behind all of them. Separate topics with separate consumer pools mean critical traffic has its own capacity. I'd reserve headroom for critical and let bulk use whatever is left, with bulk consumers throttled when provider rate limits get close.

> **Coach:** Isolating traffic classes is the single most important structural decision in any notification system. Interviewers often probe it by asking what happens during a big marketing blast.

## Deep dive: Deduplication, retries and provider failover

**Interviewer:** Let's go deeper on reliability. You said no duplicates, but you also retry. How do those fit together?

**You:** Exactly-once delivery to a phone isn't possible: if APNs times out, we don't know whether the device got it. So the goal is at-least-once inside our system and effectively-once for the user. There are three dedup layers.

1. **Request dedup** at ingest on `eventId:userId`, which catches callers retrying.
2. **Processing dedup** at the worker: before sending, a worker claims `notificationId:channel` with `SET NX`. A Kafka redelivery after a worker crash finds the claim and checks the attempt record instead of re-sending blindly.
3. **Client-side collapse:** push payloads carry a collapse key, `apns-collapse-id` on iOS and `collapse_key` on Android, set to the event ID, so if a duplicate slips through, the phone replaces the first notification instead of showing two.

**Interviewer:** And retries?

**You:** I'd split errors into two kinds.

| Error | Example | Action |
|-------|---------|--------|
| Permanent | invalid token, unsubscribed number, malformed payload | Don't retry; clean up token or opt-out |
| Transient | timeout, 429, 5xx | Retry with exponential backoff and jitter |

**You:** Retries go to delay topics, for example 1 s, 5 s, 30 s and 5 min, rather than sleeping inside a worker, which would block the partition. Each retry checks `expiresAt` again, so a critical message stops retrying once it's useless, while a receipt email can keep trying for hours. After the last attempt, it goes to a dead-letter topic with an alert.

**Interviewer:** Your main SMS provider goes down. What happens?

**You:** Each adapter keeps a per-provider circuit breaker based on error rate and latency over a sliding window, say 30 seconds. When the primary trips, traffic moves to the secondary provider. When it's half-open, we send a small fraction back to test it. For SMS I'd also route by country, since providers differ in quality and price per country. A provider can also fail silently, returning 200 but never delivering, so health includes the delivery-receipt rate, not just API errors. If receipts drop from 95% to 40% for a country, that provider is treated as unhealthy even though every call "succeeded".

**Interviewer:** What about APNs? You can't fail over from Apple.

**You:** Right, there's no second provider for iOS push. The fallback is a different channel. For critical types like `DRIVER_ARRIVED`, the router schedules a check: if no delivery confirmation arrives within, say, 15 seconds, it sends an SMS instead. APNs doesn't confirm display, so the app sends a lightweight acknowledgment when it receives the push, which serves as the delivery signal. In-app notifications over the app's live connection are another path when the app is open.

> **Coach:** "Not every provider has a backup, so fail over to a different channel instead" is a strong answer. It shows you know the push ecosystem, rather than assuming everything has a spare.

## Deep dive: Preferences and channel routing

**Interviewer:** Walk me through how the router decides what to send.

**You:** For each message:

1. **Category check:** each type maps to a category, such as `trip_updates`, `receipts` or `promotions`. Legal rules are hard constraints: a user who replied STOP gets no SMS at all; a user who unsubscribed from marketing email gets none.
2. **Preferences:** per category and channel opt-ins. Transactional categories default on; marketing needs consent where the law requires it.
3. **Quiet hours** in the user's time zone apply to marketing only. A bulk message that falls in quiet hours is deferred to a scheduled topic, not dropped.
4. **Frequency caps:** for example at most 3 marketing pushes a day per user, enforced with a Redis counter per user per day.
5. **Channel plan:** a per-type policy such as "push, then SMS after 15 s if critical", or "email plus in-app" for receipts. Skip push if the user has no valid device tokens.

**Interviewer:** Preferences are read on every send. Isn't that a hot path?

**You:** At 25k a second, yes, but it's a point lookup. A read-through cache with a short TTL, around 60 seconds, plus explicit invalidation when a user changes their settings, handles it. The one case where staleness is unacceptable is an opt-out, so on an opt-out we delete the cache entry synchronously before acknowledging, and the SMS adapter checks a separate, strongly consistent suppression list just before sending. Sending one more marketing text after STOP has legal consequences.

## Bottlenecks and trade-offs

**You:** Here's where it gets strained.

- **Provider rate limits:** each adapter has a token bucket per provider and account. Bulk traffic is throttled first, so critical traffic never hits a 429.
- **10× spike:** New Year's Eve multiplies trip updates. Workers auto-scale on consumer lag, and bulk sends can be paused globally with a switch.
- **Redis dedup outage:** we fail open and send, accepting possible duplicates that collapse keys hide, rather than failing closed and dropping critical messages.
- **Hot user:** a driver receiving many offers in a burst is fine; per-user partitioning keeps their messages ordered on one partition.
- **Monitoring:** per-priority end-to-end latency, consumer lag per topic, per-provider error and receipt rates, expired-before-send count, DLQ size, and opt-out violations, which must be zero.

**You:** The trade-offs: at-least-once with layered dedup rather than an impossible exactly-once; dropping expired messages rather than sending stale ones; SMS only as a fallback, trading some reach for cost.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: callers submit typed events with an ID, priority and expiry. Ingest deduplicates and splits traffic into priority topics, routers apply legal rules, preferences and channel plans, and adapters send through providers with circuit breakers, delay-topic retries and channel fallback, while a tracker closes the loop with delivery receipts. Next I'd add send-time optimization for marketing, a digest mode that merges several low-priority updates into one, and an A/B framework for templates so product teams can test copy without code changes.

**Interviewer:** Good, let's stop.

## Cheat sheet

- **Core idea:** route typed events through priority-isolated queues to channel adapters, with preferences and legal rules as hard gates.
- **Numbers:** 500M/day ≈ 6k/sec avg, 25k/sec peak; ~1.5B status writes/day go to Cassandra with a 30-day TTL.
- **Priority:** separate topics and consumer pools for critical, standard and bulk, so a blast never delays "driver arrived".
- **Dedup:** caller `eventId` with Redis `SET NX` at ingest, a per-channel claim in workers, push collapse keys on devices.
- **Retries:** permanent versus transient errors; delay topics with jitter; re-check expiry before each retry.
- **Failover:** circuit breakers per provider, health includes delivery-receipt rate; no backup for APNs, so fall back to SMS.
- **Trap:** one shared queue for all traffic, or treating "API returned 200" as "delivered".
