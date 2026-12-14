---
title: Design a Pub/Sub System (SNS)
summary: Accept a message on a topic and push it to every matching subscriber, at least once, even when some endpoints are slow, down or millions strong.
level: Medium
topics: [Fan-out, Message queues, Retries and backoff, Filtering, Ordering, Multi-tenancy]
---

## Clarify requirements

**Interviewer:** Let's design a pub/sub service like Amazon SNS. Publishers send messages to a topic, and the service delivers them to every subscriber.

**You:** OK. What kinds of subscribers? Other queues and functions inside our cloud, customer HTTPS webhooks, or also email, SMS and mobile push?

**Interviewer:** Queues, serverless functions and HTTPS endpoints are the core. Mention mobile push and SMS, but focus on the first three.

**You:** That matters because they fail differently. A queue in our own cloud is nearly always available, while a customer's webhook can be down for hours or respond in 20 seconds. Is it push-only? We deliver to them, they don't poll us?

**Interviewer:** Push only.

**You:** What delivery guarantee? I'd assume at-least-once, so subscribers must tolerate duplicates.

**Interviewer:** At-least-once. Some customers want ordering too.

**You:** Ordering per topic, or per key, like all events for one order?

**Interviewer:** Per key is enough, on a special FIFO topic type. Standard topics are unordered.

**You:** How big does fan-out get? Some topics with millions of subscribers, or mostly a handful?

**Interviewer:** Most topics have under 10. Some have hundreds of thousands, and mobile push topics can have tens of millions.

**You:** Do subscribers filter, so an "orders" topic only sends `order_cancelled` events to the refunds service?

**Interviewer:** Yes, filter policies on message attributes.

**You:** Here's what I have.

- **Functional:** create topics; subscribe and unsubscribe endpoints with an optional filter policy; publish; fan out to every matching subscription; retry with a per-subscription policy, then send to a dead-letter queue; FIFO topics ordered per message group.
- **Non-functional:** a published message, once acknowledged, is never lost; at-least-once delivery; typical publish-to-delivery under a second for healthy endpoints; one slow or broken subscriber never delays others; scales to huge fan-out.

**Interviewer:** That's right.

> **Coach:** The question about subscriber types is what unlocks the main design problem: isolation. Once you've said "a webhook can be down for hours", you've told the interviewer you'll design for the slowest subscriber, not the average one.

## Estimate scale

**You:** Let me size one region.

| Quantity | Working | Result |
|----------|---------|--------|
| Publishes | assume 1M / sec peak | 1M / sec |
| Average fan-out | most topics 1–5, a few huge | assume ~5 deliveries per publish |
| Deliveries | 1M × 5 | ~5M / sec |
| Bytes in | 1M × ~4 KB average (max 256 KB) | ~4 GB / sec |
| Subscriptions | assume 1M topics × ~10, plus push endpoints | ~10M+ rows, plus device tokens |

**You:** Two takeaways. Deliveries outnumber publishes by 5×, and they're the expensive part, because each is an outbound network call with its own latency and failure. So the delivery tier is where the hardware goes. And the averages hide the tails: a topic with 10 million device endpoints turns one publish into 10 million deliveries, which can't be done by one worker in a loop.

## API design

**You:** The main calls:

```text
CreateTopic  { name, fifo? }                        -> { topicArn }
Subscribe    { topicArn, protocol: sqs|lambda|https|sms|push,
               endpoint, filterPolicy?, redrivePolicy?: { dlqArn } }
                                                    -> { subscriptionArn,
                                                         pending: true? }
Publish      { topicArn, message, attributes,
               groupId?, dedupId? }                 -> { messageId }
Unsubscribe  { subscriptionArn }
```

**You:** HTTPS subscriptions start as pending: we POST a confirmation token to the endpoint, and only after the owner confirms do we deliver real messages. Otherwise anyone could subscribe a victim's URL to a high-volume topic and use us to flood it. Every delivery carries the `messageId` and a signature, so subscribers can dedupe and verify the message came from us.

## Data model

**You:** Two kinds of state: metadata and in-flight messages.

```text
topics         topicArn -> { owner, type, deliveryPolicy, policy }
subscriptions  (topicArn, subscriptionId) -> { protocol, endpoint,
                 filterPolicy, redrive, status }
messages       messageId -> { topicArn, body, attrs, groupId?, publishedAt }
deliveries     (subscriptionId, messageId) -> { attempts, nextAttemptAt }
```

**You:** Topics and subscriptions are small and read-heavy, so I'd use a KV store like DynamoDB with `topicArn` as the partition key and `subscriptionId` as the sort key; reading a topic's subscription list is one query and pages naturally. Delivery workers keep a cached copy per topic, invalidated on change. Messages go to a replicated, durable log before we acknowledge the publish. Per-delivery retry state only exists for deliveries that failed at least once, so it's small.

## High-level design

**You:** Here's the overall shape.

```text
 publishers
     | Publish
     v
 +-----------------+     +---------------------------+
 | Front end       |---->| Message store             |
 | auth, validate  |     | replicated log, 3 AZs     |
 +-----------------+     +-------------+-------------+
                                       |
                                       v
                         +---------------------------+   +-------------+
                         | Fan-out planner           |<--| Subscription|
                         | filter, split into batches|   | store +     |
                         +-------------+-------------+   | cache       |
                                       |                 +-------------+
                       delivery tasks, partitioned by endpoint class
                 +---------------------+---------------------+
                 v                     v                     v
         +--------------+     +----------------+     +--------------+
         | Internal     |     | HTTPS workers  |     | Push / SMS   |
         | (queues, fn) |     | per-endpoint   |     | gateways     |
         | workers      |     | rate + breaker |     |              |
         +------+-------+     +-------+--------+     +--------------+
                |                     | failed
                v                     v
           subscribers        +----------------+      +-------+
                              | Retry scheduler|----->|  DLQ  |
                              +----------------+      +-------+
```

**You:** **Publish path:** the front end authenticates the publisher, validates size and attributes, and appends the message to a replicated log across three AZs. Once a majority has it on disk, we return the message ID. From that moment, we own delivery.

**You:** **Delivery path:** the fan-out planner reads new messages, loads the topic's subscriptions from cache, evaluates filter policies, and writes delivery tasks. Tasks are grouped by protocol into separate worker pools, so a backlog of slow webhooks never sits in front of queue deliveries. Workers make the call; on success the task is done, and on failure it goes to the retry scheduler.

**Interviewer:** Why a separate planner instead of having the front end just call every subscriber?

**You:** Three reasons. The publisher would wait for the slowest subscriber, which could be 20 seconds. A crash mid-loop would leave us unsure who got the message. And a topic with a million subscribers would make one publish request do a million calls. Writing durably first and fanning out asynchronously gives us a fast publish, a clean recovery point and a place to parallelize.

> **Coach:** The "why not just loop over subscribers in the request" probe comes up in almost every pub/sub round. Answer with the concrete failure modes, not with "it's more scalable".

## Deep dive: Fan-out and delivery isolation

**Interviewer:** Let's go deeper on the delivery engine. How do you deliver to 10 million subscribers quickly?

**You:** Two-level fan-out. The planner doesn't create 10 million tasks itself. It splits the subscription list into pages of, say, 1,000 subscription IDs, using the sort key's pagination, and emits one **batch task** per page: 10,000 tasks for 10 million subscribers. Batch tasks spread across hundreds of workers, and each worker expands its page into individual deliveries. With 500 workers each doing a few thousand deliveries a second, 10 million deliveries take tens of seconds. For mobile push, the deliveries go to the platform push services, such as APNs and FCM, in batches with persistent connections.

**Interviewer:** And what happens when one customer's webhook is slow, say 10-second responses?

**You:** That's the isolation problem, and I'd handle it three ways.

- **Per-endpoint concurrency limits:** each HTTPS endpoint, keyed by host, gets a cap on concurrent in-flight requests, say 10, and a timeout, say 15 seconds. A slow endpoint consumes its own 10 slots, not the shared pool.
- **Circuit breaker:** if an endpoint's recent error rate crosses a threshold, we stop attempting it for a cooling-off period, and its deliveries go straight to the retry scheduler instead of tying up workers with timeouts.
- **Separate lanes:** deliveries to endpoints that are failing or throttled move to a "slow lane" worker pool. Healthy endpoints never queue behind them.

**You:** Without these, a dead webhook receiving 2,000 deliveries a second, each holding a worker for a 15-second timeout, would pin 30,000 concurrent requests and starve everyone else. That's the most common way pub/sub systems fail in production.

> **Coach:** Interviewers often push on "one bad subscriber". The answer they want names a mechanism (per-endpoint limits, circuit breakers, separate lanes), not just "retry with backoff".

## Deep dive: Retries, at-least-once and ordering

**Interviewer:** How do you guarantee at-least-once if workers crash?

**You:** A delivery task is only marked done after the subscriber acknowledges: a 2xx from HTTPS, or a successful send to the queue. Workers take tasks from a queue with a visibility timeout, so if a worker dies mid-delivery, the task reappears and another worker repeats it. That's where duplicates come from, and why every delivery carries the `messageId`. The planner itself checkpoints its position in the message log only after its tasks are durably written. A planner crash means replanning a few messages, which again is a duplicate, never a loss.

**You:** **Retry policy:** failures are classified. A 4xx like 403 or 404 is likely permanent, so after a couple of attempts it goes to the subscription's DLQ. 5xx, timeouts and 429s are transient and retried with exponential backoff and full jitter, for example 1 s, 2 s, 4 s up to a cap of a few minutes, over a total retry window that can be hours. Internal targets like queues get a much longer, more aggressive policy, since they're almost always recoverable. The retry scheduler stores due deliveries in time buckets, one bucket per second, so it only ever scans the bucket that's due now.

**You:** After the policy is exhausted, the message goes to the subscription's **dead-letter queue** if one is configured, with the error attached. Without a DLQ it's dropped and counted in a metric, and I'd make that loud in the console because it's silent data loss from the customer's point of view.

**Interviewer:** Now ordering. How does a FIFO topic work?

**You:** Ordering is per message group, set by the publisher, for example the order ID. On publish, messages are assigned a sequence number per group within the topic's log partition, hashed by group ID. On delivery, each `(subscription, group)` pair is a strictly serial lane: message N+1 isn't sent until message N is acknowledged. Different groups are delivered in parallel, so throughput scales with the number of active groups. Because a failing HTTPS endpoint would block a group indefinitely, a design like SNS's restricts FIFO topics to queue subscribers, and I'd do the same: queues are reliable, and they keep the order for the consumer to process at its own pace. FIFO topics also dedupe on publish using `dedupId` over a 5-minute window, so publisher retries don't create duplicates.

**Interviewer:** What if the planner is slow and messages pile up?

**You:** Then publish latency is unaffected, because publish only appends to the log. Delivery latency grows, and the planner scales out by log partition. I'd alarm on the age of the oldest unplanned message.

## Deep dive: Filter policies

**Interviewer:** How do you evaluate filters fast for a topic with 100,000 subscriptions?

**You:** Naively, we'd evaluate 100,000 JSON policies for each message, which at thousands of publishes a second is too slow. Instead, the planner compiles the topic's policies into an index when subscriptions change:

1. Each policy is a set of conditions that must all match, like `eventType in [order_cancelled]` and `amount > 100`.
2. For exact-match conditions, we build an inverted index: `(attribute, value) -> subscriptions that require it`.
3. For a message, we look up each of its attributes in the index and count matched conditions per subscription. A subscription matches when its count equals its number of conditions. Numeric ranges and prefixes use sorted structures per attribute.
4. Subscriptions without a filter policy always match.

**You:** The cost now scales with the number of message attributes, a handful, and the number of matching subscriptions, not with the total. We also cap policy complexity, the way SNS caps the number of value combinations a policy can expand to, so one customer can't upload a policy that's expensive to evaluate.

## Bottlenecks and trade-offs

**You:** Where it strains:

- **Huge topics:** two-level fan-out bounds planner work. Subscription lists are cached per topic and reloaded incrementally.
- **Dead endpoints:** circuit breakers and slow lanes stop them from consuming capacity; DLQs collect what can't be delivered.
- **Retry storms:** when a popular endpoint comes back after an outage, a backlog of retries could hit it at once. Jittered backoff and per-endpoint concurrency limits make the drain gradual.
- **Message store:** replicated across three AZs; we keep messages until every delivery task for them completes or expires.
- **Monitoring:** publish latency, publish-to-delivery latency per protocol, delivery success rate per subscription, retry queue depth, DLQ inflow and circuit-breaker trips. We alert on delivery latency, not only on errors, because a stuck lane fails silently.

**You:** The trade-offs I made: at-least-once with duplicates instead of exactly-once; per-group rather than total order, and only for queue subscribers; push with per-endpoint throttling instead of letting subscribers pull at their own pace.

## Wrap-up

**Interviewer:** What would you add with more time?

**You:** To recap: publishes are written to a replicated log and acknowledged, a planner fans each message out against a compiled filter index into batch tasks, and protocol-specific worker pools deliver with per-endpoint limits, circuit breakers, jittered retries and a DLQ per subscription. FIFO topics serialize per message group into queues. With more time, I'd add message archiving and replay, so a subscriber can request the last 7 days again after a bug. I'd add payload-based filtering on the message body, not just attributes. And I'd add cross-region topic replication for disaster recovery.

**Interviewer:** Good. That's time.

> **Coach:** Replay is a strong extension because it follows naturally from the durable log you already have, and it answers the question every subscriber eventually asks after an outage.

## Cheat sheet

- **Core idea:** durably log the publish, acknowledge, then fan out asynchronously; never deliver on the publish path.
- **Numbers:** ~5 deliveries per publish on average, but tails reach millions; two-level fan-out with pages of ~1,000 subscriptions.
- **Isolation:** per-endpoint concurrency caps, timeouts, circuit breakers and a slow lane, so one dead webhook can't starve others.
- **Retries:** classify 4xx as permanent and 5xx, 429 and timeouts as transient; exponential backoff with jitter; DLQ per subscription.
- **At-least-once:** tasks complete only on subscriber acknowledgment; include `messageId` so subscribers dedupe.
- **Ordering:** per message group, serial per subscription and group, restricted to queue subscribers.
- **Filters:** compile policies into an inverted index; cost scales with message attributes, not subscription count.
- **Trap:** a single shared worker pool, where one slow endpoint ties up every delivery.
