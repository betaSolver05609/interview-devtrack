---
title: Design Push Notification Fanout
summary: Turn one event into push notifications for up to tens of millions of devices, meeting per-priority latency targets while staying inside APNs and FCM throughput limits.
level: Medium
topics: [Fan-out, Priority queues, Rate limiting, Batch processing, Key-value storage]
---

## Clarify requirements

**Interviewer:** Let's design push notification fanout. One event should trigger notifications to many users or drivers at once.

**You:** What kinds of events? I'm thinking of very different shapes: "all drivers near the airport, demand is high" might be 20,000 drivers, while a marketing campaign could be 30 million riders.

**Interviewer:** Both. Also safety or service alerts to everyone in a city, say during a storm.

**You:** So audiences are defined three ways: an explicit list, a segment such as "riders in São Paulo who ordered food this month", or a live geographic query against driver locations. Who resolves the segment, the caller or us?

**Interviewer:** The caller gives you a segment ID or a geo area. You resolve it.

**You:** What latency target per type?

**Interviewer:** Operational alerts to drivers: within 30 seconds. Safety alerts: a city of 5 million users within about 2 minutes. Marketing: within an hour is fine, but it shouldn't look like a slow trickle either.

**You:** Do we personalize each message, for example with the user's name or local currency, or is it one identical payload?

**Interviewer:** Usually templated per user, with locale.

**You:** That rules out relying only on provider-side topic messaging, since topics send one identical payload. Last one: do we have to respect per-user preferences and frequency caps here, or is that upstream?

**Interviewer:** Here. Marketing must respect opt-outs and caps.

**You:** Here's what I have.

- **Functional:** accept a fanout request with an audience (list, segment or geo area), template, priority and expiry; resolve the audience to users and their devices; filter by preferences and caps; render per user; send through APNs and FCM; track progress and delivery counts; allow cancelling a fanout in flight.
- **Non-functional:** priority lanes with SLAs (30 s operational, ~2 min safety for 5M, ~1 h marketing for 30M); never exceed provider limits; resumable after crashes without re-sending everything; no duplicate notifications per device per fanout in normal operation.

**Interviewer:** Good.

> **Coach:** Asking "identical payload or personalized?" changes the design. Identical payloads could use provider topics and skip most of this system; personalization forces per-device sends and puts the provider rate limits at the center.

## Estimate scale

**You:** Let me work out the throughput the SLAs imply.

| Quantity | Working | Result |
|----------|---------|--------|
| Marketing campaign | 30M users × ~1.3 devices ÷ 3,600 s | ~11k sends / sec |
| Safety alert | 5M users × 1.3 ÷ 120 s | ~55k sends / sec |
| Operational alerts | many small fanouts, 1k–50k drivers each | bursts of ~10k / sec |
| Design capacity | overlapping lanes plus headroom | ~100k sends / sec |
| Device registry | 150M devices × ~300 bytes | ~45 GB |

**You:** So the safety SLA, not marketing, sets peak capacity: about 55k sends a second for one city. At 100k a second we need many parallel HTTP/2 connections to the providers, and we need to know their limits. FCM's HTTP v1 API has a per-project quota, by default on the order of 600k messages a minute, so 100k a second would need a quota increase or spreading across projects. APNs doesn't publish a fixed rate, so we'd measure and back off when it pushes back. The registry fits easily in a key-value store with a cache.

## API design

**You:** The caller describes an audience, not a list of millions of IDs.

```text
POST /v1/fanouts
  { "fanoutId": "storm-sp-2026-12-13",          (idempotency key)
    "audience": { "type": "segment", "segmentId": "sp_riders_active" },
    "priority": "safety", "template": "storm_alert_v3",
    "expiresAt": "2026-12-13T20:00:00Z" }
  -> 202 { "fanoutId": "...", "status": "RESOLVING" }

GET  /v1/fanouts/{fanoutId}
  -> { "status": "SENDING", "targeted": 6400000, "sent": 3100000,
       "failed": 12000, "skippedPrefs": 210000 }
POST /v1/fanouts/{fanoutId}/cancel

PUT  /v1/devices/{token}   { "userId": ..., "platform": "ios", "locale": ... }
```

**You:** Putting millions of recipient IDs in a request body would make the API itself the bottleneck. A segment ID or geo polygon is a few bytes, and the system resolves it where the data lives.

## Data model

**You:** Three main pieces.

```text
devices      user_id -> [ { token, platform, app_id, locale, last_seen } ]
token_owner  token -> user_id                  (one user per token)
fanouts      fanout_id -> { audience, template, priority, expires_at,
                            status, chunk_count }
chunks       (fanout_id, chunk_no) -> { status, users_file_offset,
                                        sent, failed }
```

**You:** The device registry is DynamoDB or Cassandra keyed by `user_id`, because workers batch-read devices for thousands of users at a time. The `token_owner` reverse index matters because a token can move between accounts when someone logs out and another person logs in on the same phone. Without it, the new user receives the old user's notifications. Fanout and chunk state is small and needs conditional updates, so it lives in a strongly consistent store, for example a Postgres table or DynamoDB with conditional writes.

## High-level design

**You:** Here's the overall shape.

```text
 caller --> +-------------+      +-------------------+
            | Fanout API  |----->| Audience resolver |<-- segment store
            +-------------+      | (segment / geo /  |    (warehouse export)
                                 |  list -> chunks)  |<-- live driver
                                 +---------+---------+    geo index
                                           | chunk tasks (~5k users)
                 +-------------------------+-----------------------+
                 v                         v                       v
          [ops lane topic]          [safety lane topic]   [marketing topic]
                 |                         |                       |
                 +------------+------------+-----------------------+
                              v
                 +--------------------------+   +-----------------+
                 | Fanout workers           |<->| Device registry |
                 | expand chunk, filter     |   | + prefs cache   |
                 | prefs/caps, render       |   +-----------------+
                 +------------+-------------+
                              | token leases
                 +------------v-------------+
                 | Rate limiter (per        |
                 | provider / app / lane)   |
                 +------------+-------------+
                              v
                      APNs / FCM (HTTP/2)  --> feedback: invalid tokens,
                                               counters per chunk
```

**You:** **Fanout path:** the API stores the fanout record and hands it to the audience resolver. For a segment, the resolver reads a precomputed snapshot of user IDs, exported from the warehouse to object storage, and cuts it into chunks of about 5,000 users. For a geo audience, it queries the live driver location index by cell. Each chunk becomes one small message, `{fanoutId, chunkNo, offset range}`, on the topic for that priority lane.

**You:** **Send path:** a worker takes a chunk, batch-reads devices and preferences for its 5,000 users, drops opted-out or capped users, renders the template per locale, and sends over persistent HTTP/2 connections, acquiring rate-limit tokens as it goes. It updates the chunk's counters and marks it done. Provider responses that say a token is invalid, such as APNs `410 Unregistered` or FCM `UNREGISTERED`, delete that token from the registry.

**Interviewer:** Why two stages? Why not have the resolver enqueue one message per user?

**You:** 30 million per-user messages means 30 million queue writes before we send anything, and it takes minutes just to enqueue. With chunk tasks, a 30M campaign is 6,000 messages, which enqueue in a second. All the per-user work happens in parallel inside the workers, and the chunk becomes the natural unit for retries and progress.

> **Coach:** "Fan out in two stages: coarse tasks first, expand at the edge" is the core pattern for any large broadcast. Say it explicitly; it's what the interviewer is waiting for.

## Deep dive: Fanout at millions of recipients

**Interviewer:** Let's go deeper. A worker dies halfway through a 5,000-user chunk. What happens?

**You:** The chunk message isn't acknowledged, so it's redelivered to another worker. To avoid re-sending the first half, the worker checkpoints progress in the chunk record every few hundred sends, something like `sent_through_offset = 2400`. The new worker resumes from the checkpoint. That bounds duplicates to at most one checkpoint interval, a few hundred users. And the push payload carries a collapse ID equal to the fanout ID, so even those duplicates replace the first notification on the device instead of stacking.

**Interviewer:** Why not track exactly who got it, per user?

**You:** That's a write per recipient, 30 million writes per campaign, just for dedup bookkeeping. For a push notification, a duplicate that the OS collapses costs almost nothing. The checkpoint gives near-exactly-once for a tiny fraction of the cost. For something where duplicates really mattered, I'd use a per-chunk bitmap: 5,000 bits is 625 bytes, which is cheap to store per chunk.

**Interviewer:** How do you resolve a segment of 30 million quickly?

**You:** Not at send time. Segments are computed ahead of time by the data platform and exported as sharded files of user IDs. The resolver just lists file offsets, so producing chunk tasks for 30M users takes seconds. For safety alerts by geography, "everyone in this city" maps to a precomputed city-membership list based on users' last known city, and "drivers in this area" is a live query over H3 cells in the driver location index, which returns tens of thousands of IDs in milliseconds.

**Interviewer:** And cancellation? Marketing sent the wrong text.

**You:** The fanout record has a status. Workers check it when they pick up a chunk and every checkpoint, so a cancel stops new sends within seconds. Messages already delivered can't be recalled, but with a collapse ID we can send a corrected notification that replaces the wrong one on devices that haven't opened it yet.

## Deep dive: Priority lanes and rate limiting

**Interviewer:** A 30M marketing campaign is running and a storm alert comes in. What happens?

**You:** This is why the lanes exist. Each lane is its own topic with its own consumer group. But workers share one thing: provider capacity. So the rate limiter allocates provider throughput by lane with strict priority:

| Lane | Guarantee | Behavior under contention |
|------|-----------|---------------------------|
| Safety | Can take up to 100% of capacity | Preempts everything |
| Operational | Reserved floor, say 20% | Borrows idle capacity |
| Marketing | Leftover only | Slows down, never fails |

**You:** When the storm alert arrives, marketing's token allowance drops toward zero and marketing chunks wait in their topic. They're not lost, just delayed, and they still have an expiry, so a "lunch deal" that would arrive at 4 p.m. is dropped instead.

**Interviewer:** How does the rate limiter work across hundreds of workers without becoming a bottleneck itself?

**You:** A per-message call to a central Redis would add 100k calls a second and a network hop per send. Instead, a limiter service holds the global token bucket per provider, app credential and lane, and grants **leases**: a worker asks for, say, 500 tokens for the next second and spends them locally. Leases expire, so a dead worker's unused tokens return to the pool within a second. The global rate is then enforced to within one lease interval.

**Interviewer:** How do you know what the limit is, if APNs doesn't publish one?

**You:** We make it adaptive. The limiter starts at a configured ceiling, and when providers respond with 429s or connection resets, or latency climbs, it cuts the rate multiplicatively, say by half, then increases it additively when responses are clean. That's AIMD, the same idea as TCP congestion control. FCM's documented quota sets a hard ceiling; within it, AIMD finds the real sustainable rate. We also respect per-device behavior: providers throttle bursts to a single device, so per-user frequency caps help us as well as the user.

> **Coach:** Leases instead of per-request checks is the practical answer to "distributed rate limiter at 100k/sec." Naming AIMD for unknown limits shows you've dealt with real providers that don't tell you their limits.

## Bottlenecks and trade-offs

**You:** Here's where it gets strained.

- **Provider limits** are the real ceiling. Safety SLAs depend on having quota headroom agreed in advance, not on adding workers.
- **Registry reads:** a 55k/sec send rate means ~40k device reads a second, done as batched multi-gets of 100 users at a time, which a key-value store handles easily.
- **Hot partition:** a single huge fanout spreads across thousands of chunks and partitions, so there's no single hot key.
- **10× spike:** chunks queue and drain at provider speed. Lanes guarantee the important ones drain first.
- **Stale tokens:** sending to dead tokens wastes quota, so we prune on provider feedback and on `last_seen` older than 90 days.
- **Monitoring:** time-to-complete per fanout versus its SLA, lane backlog, provider 429 and error rates, invalid-token rate, and the duplicate rate from chunk retries.

**You:** The trade-offs: chunk checkpoints accept a few duplicates in exchange for avoiding per-user state; strict priority can starve marketing during a long emergency, which is intended; precomputed segments mean an audience can be minutes old.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: callers describe an audience rather than listing it; a resolver turns it into chunk tasks on priority-lane topics; workers expand chunks against the device registry, filter, render and send; and a lease-based, adaptive rate limiter shares provider capacity by lane. Next I'd add provider-side topic messaging for truly identical broadcasts, which offloads the fanout to FCM entirely, staggered delivery by time zone for marketing, and an in-app inbox so users who missed or dismissed a push can still see it.

**Interviewer:** Good, that's time.

## Cheat sheet

- **Core idea:** two-stage fanout: audience to ~5k-user chunk tasks, then workers expand each chunk to devices and send.
- **Numbers:** a 5M-user safety alert in 2 min needs ~55k sends/sec; a 30M campaign in 1 h needs ~11k/sec; registry ~45 GB.
- **Lanes:** separate topics per priority, strict priority on provider capacity, expiry drops stale marketing.
- **Rate limiting:** a central bucket per provider, app and lane, handed out as short leases; AIMD when limits are unknown.
- **Recovery:** chunk checkpoints plus collapse IDs give near-exactly-once without per-user bookkeeping.
- **Registry hygiene:** `token -> user` reverse index, prune on `410`/`UNREGISTERED`.
- **Trap:** sending millions of IDs in the request, or enqueueing one message per user before anything is sent.
