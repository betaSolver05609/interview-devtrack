---
title: Design Nearby Friends Feature
summary: Show opted-in friends who are near you, updating within seconds as people move, without leaking location to the wrong person or draining phone batteries.
level: Medium
topics: [Real-time updates, Pub/sub, WebSockets, Geospatial indexing, Privacy]
---

## Clarify requirements

**Interviewer:** Let's design a Nearby Friends feature. Show a user which of their friends are currently near them.

**You:** OK. First, is this opt-in on both sides? Do I see a friend only if they've chosen to share with me, and only while I'm sharing too?

**Interviewer:** Yes. Off by default. A user turns it on and picks an audience: all friends or a custom list. You see someone only if they share with you and you've turned it on yourself.

**You:** What does "near" mean and what do we show: an exact pin on a map, or something like "0.8 km away"?

**Interviewer:** Within a radius of a few kilometers, default 5 km. Show approximate distance and a rough neighborhood. Exact location only if a friend explicitly shares a precise location for a limited time.

**You:** How fresh does it need to be? Live movement, or "where they were in the last few minutes"?

**Interviewer:** While the screen is open, updates within a few seconds of a friend moving. In the background, a notification when a friend comes nearby is a nice-to-have, but it can't wreck battery life.

**You:** Scale: how many people have it turned on, and how many friends do they have?

**Interviewer:** 100M users opted in, about 10M sharing at any moment. Users have a few hundred friends on average, up to a 5,000 cap.

**You:** Do we need location history?

**Interviewer:** No. Only current location. Less stored is better.

**You:** Then let me summarize.

- **Functional:** opt in with an audience; list friends within R km who share with me, with approximate distance; live updates while open; optional "friend nearby" notification; instant revoke.
- **Non-functional:** update-to-screen under ~5 s; never show location to someone not allowed, and revocation takes effect within seconds; keep only the latest location, expiring within minutes; client updates must be battery-cheap.

**Interviewer:** Sounds right.

> **Coach:** Asking "exact pin or approximate distance?" early is worth it. The answer shapes the privacy design and lets you compute distance on the server, so friends' coordinates never have to reach the viewer's phone.

## Estimate scale

**You:** Let me work through the numbers.

| Quantity | Working | Result |
|----------|---------|--------|
| Location updates | 10M active ÷ one every 30 s | ~330k/sec |
| Opted-in friends per user | a few hundred × ~10% opted in | ~40 |
| Of those, active right now | ~10% of 40 | ~4 |
| Fan-out deliveries | 330k × ~4 active friends | ~1.3M/sec |
| Live state | 10M × ~100 bytes | ~1 GB |

**You:** So the state is tiny, about 1 GB, and fits in memory. The write rate is high, but the real cost is fan-out: each update has to be checked against each active friend. On average that's only about 4, but a user with 5,000 friends might have 50 active ones. And the location data is throwaway, so nothing on the hot path belongs on disk.

**Interviewer:** What's driving the 30 seconds?

**You:** Battery. It's the foreground rate when moving; I'll make it adaptive later. At 30 s, someone walking moves about 40 m between updates, which is well below the precision we display.

## API design

**You:** One WebSocket for the live view, plus REST for settings.

```text
PUT  /v1/nearby/settings
  { "enabled": true, "audience": "all_friends" | { "listId": "l_9" },
    "precise": { "untilTs": 1765616400 }? }

WS   /v1/nearby/stream
  client -> { "type": "loc", "lat": 51.51, "lng": -0.12,
              "accuracyM": 25, "ts": 1765612800 }
  server -> { "type": "friend", "userId": "u_7", "distanceKm": 1.5,
              "area": "Shoreditch", "updatedAgoS": 12 }
  server -> { "type": "gone", "userId": "u_7" }       (left radius or revoked)
```

**You:** The server sends distance rounded to 0.5 km and a neighborhood name, not coordinates. Coordinates are only included for a friend's active precise share. Background location uses a plain `POST /v1/nearby/location` because the WebSocket isn't open then.

## Data model

**You:** Three pieces of state.

```text
location cache (Redis, key = userId, TTL 10 min)
  loc:{userId} -> { lat, lng, accuracyM, ts }

sharing settings (replicated KV, key = userId)
  userId -> { enabled, audience, preciseUntil, version }

allowed-viewers (derived, key = sharerId)
  sharerId -> set of viewerIds who may see them
```

**You:** The location cache is keyed by user because every access is "where is user X". The TTL is our data-minimization policy: if the app stops sending updates, the location is gone in 10 minutes, so there's no stale location lying around. Settings are durable and rarely written. The allowed-viewers set is the sharer's audience intersected with their friends, recomputed whenever settings or friendships change, so the hot path doesn't evaluate privacy rules from scratch.

## High-level design

**You:** Here's the overall shape.

```text
  phone (A) ---- WebSocket ----+         +---- WebSocket ---- phone (B)
                               v         |
                    +----------------+   |   +----------------+
                    | WS server 1    |   +---| WS server 2    |
                    | (A's session)  |       | (B's session)  |
                    +---+--------+---+       +---+--------+---+
                        |        |  publish      ^ subscribed to
                        |        +-------+       | channel "A"
                        v                v       |
              +----------------+   +--------------------+
              | Location cache |   | Pub/sub cluster    |
              | (Redis, TTL)   |   | (channel per user) |
              +----------------+   +--------------------+
                        ^
              +---------+--------+    +-------------------+
              | Settings / ACL   |<---| Friend graph svc  |
              +------------------+    +-------------------+
```

**You:** **Opening the screen:** B connects to a WebSocket server. That server loads B's opted-in friends who allow B, and does a batch read of their cached locations, typically a few dozen keys in one `MGET`. It computes distances, sends B the initial list, and subscribes to each of those friends' channels.

**You:** **A moves:** A's phone sends a location over its WebSocket. A's server writes `loc:A` to the cache with the 10-minute TTL and publishes it to channel "A". Every server with a subscriber on channel "A", including B's, receives it, checks that B is still allowed, computes the distance between A and B's last known position, and pushes an update to B only if A is within the radius or just left it.

**Interviewer:** Why pub/sub? Why not just put everyone in a geo-index and query "who's within 5 km of B"?

**You:** A geo-index answers "who is near this point", but our question is "which of my friends is near me". In a dense city, a 5 km query returns tens of thousands of sharers, and we'd intersect that with a friend list of ~40 to keep maybe 2. The friend list is the much smaller filter, so it should come first. A geo-index is the right tool for "people nearby" among strangers. Here, the friends list is already the index.

> **Coach:** Pushing back on the obvious geo-index is a strong move here, but only because you gave the numbers: thousands of candidates versus about 40.

## Deep dive: Real-time fan-out

**Interviewer:** Let's go deeper on delivery. Compare the options.

**You:** Three ways to keep B's screen current:

| Option | Work per second | Latency | Problem |
|--------|-----------------|---------|---------|
| B polls every 30 s, MGET friends' locations | 10M/30 × 40 = 13M reads | up to 30 s | Wasteful; most friends haven't moved |
| Geo-index query per B | 330k radius queries | seconds | Huge candidate sets in cities |
| Pub/sub channel per sharer | ~1.3M deliveries | under 1 s | Many subscriptions to manage |

**You:** Pub/sub does work only when someone actually moves and someone is actually watching. Each WebSocket server subscribes on behalf of all its connected users, so with 10M users × ~40 friends we have about 400M logical subscriptions, but they collapse per server: if 30 of A's watchers sit on 25 servers, A's publish goes to 25 servers, not 30.

**Interviewer:** 400M subscriptions in Redis? How do you shard that?

**You:** I'd be careful with classic Redis Cluster pub/sub, because `PUBLISH` there is broadcast to every node in the cluster, which doesn't scale with node count. Redis 7's sharded pub/sub (`SSUBSCRIBE`/`SPUBLISH`) routes a channel to the node owning its hash slot, which is what we want. Alternatively, run many independent Redis instances and place channels by consistent hashing on user ID, using a ring stored in etcd. Each node holds a few million subscriptions in memory, and 1.3M messages a second spread over ~30 nodes is comfortable.

**Interviewer:** What if a pub/sub node dies?

**You:** We lose its in-flight messages and subscriptions; nothing durable is lost because there's nothing durable. WebSocket servers detect the dropped connection, look up the new owner from the hash ring, and resubscribe. Meanwhile they re-read affected friends' locations from the location cache so screens don't go stale. Missing one location update is harmless; the next arrives within 30 seconds.

**Interviewer:** And the user with 5,000 friends, 500 of them active?

**You:** Their publish fans out to at most a few hundred servers, which is fine for a moving user. The heavier side is when they open the screen: subscribing to 500 channels and an `MGET` of 500 keys. That's a one-off cost of tens of milliseconds, and I'd cap the visible list at the 100 closest anyway.

## Deep dive: Privacy, battery and accuracy

**Interviewer:** Privacy is the scary part. Where is it enforced?

**You:** On the server, in two places, never on the client.

1. **At subscribe time:** a server only subscribes B to A's channel if B is in A's allowed-viewers set.
2. **At delivery time:** before pushing A's update to B, the server checks a cached copy of A's settings version. When A narrows their audience or turns sharing off, the settings service publishes a revoke event on channel "A". Every subscribed server drops ineligible viewers, unsubscribes and sends B a `gone` message. So revocation takes effect in about a second, and the delivery-time check covers the case where the revoke event is lost.

**You:** Beyond access control, we minimize what's exposed. B gets a distance rounded to 0.5 km plus a neighborhood name, not coordinates. Rounding alone isn't enough, because someone could walk around and triangulate from distance changes, so the server also adds a small, stable random offset per pair, changed every few hours. And we store only the latest location, expiring after 10 minutes, so there's no history to leak or subpoena.

**Interviewer:** Now battery. 30-second GPS fixes all day would drain a phone.

**You:** The client adapts.

- **Foreground and moving:** every 30 s, or on 100 m of movement, whichever comes later.
- **Stationary:** no updates. The phone's motion sensors tell us it's still, and the server keeps the last location until the TTL.
- **Background:** use the OS's significant-change APIs (on iOS, significant location changes; on Android, low-power fused location). These use Wi-Fi and cell towers rather than GPS and fire roughly every 500 m.
- **No one is watching:** the server tells the client how many of its viewers are online. If none are, the client drops to background rates even in the foreground.

**Interviewer:** And accuracy? Wi-Fi location can be off by hundreds of meters.

**You:** Every update carries `accuracyM`. We drop fixes worse than ~1 km, and we discard impossible jumps implied by speeds over about 300 km/h. For the "friend nearby" notification we use hysteresis: notify when the distance drops below 1 km, and don't consider them "left" until they're past 1.5 km, with at most one notification per pair per few hours. Without hysteresis, two friends sitting 1 km apart flicker in and out with every noisy fix.

> **Coach:** The "nobody's watching" signal is the kind of cross-cutting idea interviewers remember: the server's knowledge saves the client's battery. Mention it before you're asked.

## Bottlenecks and trade-offs

**You:** Where it strains:

- **Event spikes:** a festival or stadium puts thousands of friends near each other, and everyone opens the screen at once. Fan-out per publish is still bounded by friends, not crowd size, so it's fine; we can raise the update interval server-side for overloaded regions.
- **WebSocket server failure:** clients reconnect with jittered backoff to another server, which rebuilds subscriptions from settings and the location cache. Losing a server loses no data.
- **Hot pub/sub node:** channels are spread by user hash, so a single hot channel is one user's 500 watchers at most.
- **Monitoring:** publish-to-push latency p99, pub/sub node memory, revoke-to-`gone` latency (a privacy SLO I'd alert on), and client update rates per platform to catch battery regressions.

**You:** Trade-offs: no persistence, so a failure means a few seconds of blank state rather than stale data; approximate distance in exchange for privacy; and adaptive updates that make background accuracy coarser in exchange for battery life.

## Wrap-up

**Interviewer:** What would you add with more time?

**You:** To recap: phones send adaptive location updates over WebSockets into an in-memory cache with a 10-minute TTL; each sharer has a pub/sub channel that only allowed friends' servers subscribe to; servers compute distance and push rounded results; and privacy is enforced at subscribe time and again at delivery, with revocations propagating in about a second. Next I'd add regional deployment so a user's location never leaves their home region, time-boxed "share precise location for an hour" with automatic expiry, and a privacy review of the notification feature, since a notification can reveal location after a friend has revoked access.

**Interviewer:** Good.

## Cheat sheet

- **Core idea:** a pub/sub channel per sharer; viewers' WebSocket servers subscribe to allowed friends and compute distance server-side.
- **Numbers:** 10M active ÷ 30 s ≈ 330k updates/sec; ~4 active friends each, so ~1.3M deliveries/sec; live state ~1 GB.
- **Why not a geo-index:** a 5 km query in a city returns thousands of strangers; your ~40 opted-in friends are the smaller filter.
- **Privacy:** enforce at subscribe and at delivery; revoke via a channel event; send rounded distance, not coordinates; TTL instead of history.
- **Battery:** adaptive rates, OS significant-change APIs in the background, stop when stationary or when no one is watching.
- **Accuracy:** drop low-accuracy fixes and impossible jumps; use hysteresis for enter and leave events.
- **Trap:** classic Redis Cluster `PUBLISH` broadcasts to every node; use sharded pub/sub or consistent hashing.
