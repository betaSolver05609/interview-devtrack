---
title: Design an Online Multiplayer Game System
summary: Match a million concurrent players into fair 10-player games and run each match at 64 ticks a second so the action feels instant despite 50–100 ms of network lag.
level: Hard
topics: [Real-time simulation, Client prediction, Matchmaking, UDP networking, Autoscaling]
---

## Clarify requirements

**Interviewer:** Let's design the backend for an online multiplayer game.

**You:** "Multiplayer" covers very different things, so let me narrow it. Is this a fast-paced action game, like a team shooter, or something turn-based or slower, like a strategy or card game?

**Interviewer:** A competitive team shooter. Five versus five, matches last about 25 minutes, on PC and consoles.

**You:** That means every millisecond of latency matters and cheating is a big concern. Should the server be authoritative, meaning it decides what really happened, or can clients be trusted?

**Interviewer:** Server authoritative. Cheating is the top complaint in this genre.

**You:** What scale? Concurrent players at peak, and how many regions?

**Interviewer:** One million concurrent players at peak across five regions. Launch day and new seasons can bring sudden spikes.

**You:** For matchmaking, what makes a good match? Skill, latency, parties of friends?

**Interviewer:** All three. Players can queue in parties of up to five. We want matches that are close in skill and play well on ping, and queue times under a minute for most players.

**You:** What counts as playable latency, and how big a hit is a server crash mid-match?

**Interviewer:** Under 80 ms round trip is the goal. A crashed match is bad but rare; don't build heavy machinery to save it.

**You:** Anything else in scope? Chat, stores, progression?

**Interviewer:** Text chat and stores are out. Match results should feed ratings and stats.

**You:** Here's what I have.

- **Functional:** queue solo or as a party; form balanced 5v5 matches by skill and latency; run each match on an authoritative dedicated server; handle reconnects; record results and update ratings.
- **Non-functional:** 1M concurrent players, 100k concurrent matches; input-to-response feels instant despite 30–80 ms of round-trip time; match-found within ~60 s for most players; cheat resistant; survives spikes and a lost region.

**Interviewer:** Yes.

> **Coach:** Asking about genre first is essential. A turn-based game and a shooter share almost no design, and naming "server authoritative" early frames every later decision about networking and anti-cheat.

## Estimate scale

**You:** Let me work out the real-time side first.

| Quantity | Working | Result |
|----------|---------|--------|
| Concurrent matches | 1M players ÷ 10 | 100k matches |
| Server tick budget | 1 s ÷ 64 ticks | 15.6 ms per tick |
| Downstream per player | 64 snapshots/s × ~300 bytes (delta-compressed) | ~150 kbps |
| Upstream per player | 64 inputs/s × ~60 bytes | ~30 kbps |
| Total egress | 1M × 150 kbps | ~150 Gbps across 5 regions |
| Compute | ~2 matches per core | ~50k cores, ~1,600 32-core hosts |
| Matchmaking rate | 1M players ÷ ~27 min per match cycle | ~600 players/s, ~2k/s at peak |

**You:** What these say: the hard parts are per-match CPU and bandwidth, not database writes. Ratings get written once per match, about 60 matches finishing a second, which is trivial. The fleet is large and spiky, so server allocation and autoscaling matter. And matchmaking at a couple of thousand players a second is fine for a single process per region and mode, which keeps that logic simple.

## API design

**You:** There are two very different interfaces: a normal request-response API for matchmaking, and a custom UDP protocol for gameplay.

```text
POST /v1/matchmaking/tickets
  { partyId, mode: "ranked_5v5", members: [playerId...],
    pings: { "eu-west": 24, "eu-central": 38 } }       -> { ticketId }
GET  /v1/matchmaking/tickets/{ticketId}   (or pushed over a WebSocket)
  -> { status: "searching" | "found",
       server: "203.0.113.7:7777", matchToken: "<signed, 5 min>" }

UDP client -> server  (64/s)
  { seq, ackSnapshot, inputs: [ {tick, buttons, aimYaw, aimPitch} x3 ] }
UDP server -> client  (64/s)
  { serverTick, lastProcessedSeq, baselineTick, entityDeltas[] }
```

**You:** Each input packet repeats the last three inputs, so a single lost packet costs nothing. Snapshots are encoded as deltas against the last snapshot the client acknowledged. The match token is signed by the matchmaker, so the game server can admit players without calling back to a database.

## Data model

**You:** Persistent data is small:

```text
players:  playerId -> { rating: mu, sigma, region, banStatus }
tickets:  ticketId -> { members[], avgRating, pings{}, enqueuedAt }   (in memory)
matches:  matchId  -> { serverId, players[], startedAt, result }
```

**You:** Player ratings live in a key-value store such as DynamoDB, keyed by `playerId`, since they're only read at queue time and written once per match. Tickets live in the memory of the matchmaker that owns a region and mode, with a Redis copy so a restart can rebuild the pool. **The live game state lives only in the game server's memory.** It changes 64 times a second, so writing it to Redis or a database every tick would only add latency and cost. Results go to Kafka at match end for ratings, stats and anti-cheat analysis.

## High-level design

**You:** Here's the overall shape.

```text
 game client
   |  HTTPS: queue, status          UDP 64 Hz: inputs / snapshots
   v                                          |
 +--------------+    +---------------+        v
 | API gateway  |--->| Matchmaker    |   +-------------------------+
 +--------------+    | per region +  |   | Edge relays (DDoS shield)|
                     | mode          |   +------------+------------+
                     +-------+-------+                |
                             | allocate               v
                             v              +--------------------+
                     +---------------+      | Dedicated game     |
                     | Fleet manager |----->| server process     |
                     | (warm pool)   |      | (1 match, 64 Hz)   |
                     +---------------+      +---------+----------+
                                                      | match result
                                                      v
                                    Kafka --> ratings, stats, anti-cheat
```

**You:** **Getting into a match:** the client fetches the list of regions and pings each one, then creates a ticket with those pings. The matchmaker for that region and mode adds the ticket to its pool. When it forms a match, it asks the fleet manager for a server from the warm pool, a process already running and waiting. It sends the server's address and a signed match token to all ten players, who connect over UDP through the edge relays.

**You:** **During the match:** clients send inputs, never positions. The server simulates the world at 64 ticks a second and sends each client a snapshot of what it should see. At the end, the server publishes the result to Kafka, and the ratings service updates everyone's skill.

**Interviewer:** Why dedicated servers instead of having one player host?

**You:** Three reasons. The host would have zero latency, an unfair advantage. The host would have the authoritative state on their own machine, so they could cheat easily. And if the host quits, the match dies. Peer-to-peer also struggles with NAT traversal. Dedicated servers cost money, but in a competitive game they're the norm.

**Interviewer:** And why UDP rather than WebSockets?

**You:** WebSockets run over TCP. When one packet is lost, TCP holds back every later packet until the retransmit arrives, which is head-of-line blocking. In a game, a snapshot from 50 ms ago is useless once a newer one has arrived, so I'd rather drop it and move on. On UDP we build only the reliability we need: redundant inputs, and deltas against acknowledged snapshots. TCP is still fine for the matchmaking API.

> **Coach:** Separating the two traffic types, request-response for matchmaking and an unreliable 64 Hz stream for gameplay, is the structural insight here. Candidates who push everything through one WebSocket gateway usually never recover.

## Deep dive: Tick-based simulation and client prediction

**Interviewer:** Let's go deeper on the gameplay loop. How does it feel instant when every round trip is 60 ms?

**You:** Through three techniques layered on a fixed-tick server. First, the server loop. Every 15.6 ms the server:

1. Takes the inputs that arrived for this tick from each player, in sequence order, dropping duplicates.
2. Applies them and steps physics, movement and hit detection.
3. Builds a snapshot per client, including only entities that client should know about.
4. Delta-encodes it against that client's last acknowledged snapshot and sends it.

**You:** That is deterministic and authoritative. A cheating client can only send button presses, never "I teleported here" or "I hit him".

**You:** Second, **client-side prediction** for the player's own character. The client applies its input immediately and draws the result, without waiting for the server. It keeps a buffer of inputs the server hasn't confirmed yet. Each snapshot says "I've processed up to input 1,042", so the client rewinds to the server's position for that point, replays inputs 1,043 onward, and smoothly corrects any difference. Usually the difference is zero, so the player sees instant movement.

**You:** Third, **entity interpolation** for everyone else. The client renders other players about 100 ms in the past, interpolating between two snapshots it already has. Motion looks smooth even with jitter and an occasional lost packet.

**Interviewer:** But then I'm aiming at where an enemy was 100 ms plus half my ping ago. When I shoot, the server says I missed.

**You:** That's what **lag compensation** fixes. The server keeps about a second of history of everyone's hitboxes. When a shot arrives, it rewinds the other players to where this shooter saw them, at their render time, computed from the shooter's latency and interpolation delay. It checks the hit there, then moves back to the present. The cost is "shot behind a wall": the target already reached cover on their screen but still gets hit. So the rewind is capped at around 200 ms, and players with worse latency get less help.

**Interviewer:** What about packet loss?

**You:** Inputs travel with the previous two inputs, so up to two consecutive lost packets cost nothing. For snapshots, deltas are against the last *acknowledged* snapshot, never the previous one sent, so a lost snapshot just makes the next delta slightly bigger. If a client stops acknowledging for about a second, the server sends a full snapshot. If the server receives no input for a tick, it repeats that player's last input, a standard trick.

**Interviewer:** You said the server only sends what each client should know about. Why?

**You:** For anti-cheat. Wallhacks read the positions of enemies the player can't see. If the server never sends an enemy until they're nearly visible, by checking line of sight and distance per client, there's nothing for the hack to show. It also saves bandwidth. Aimbots and speed hacks are handled differently: the server validates movement speeds, and an offline anti-cheat pipeline looks for inhuman aim patterns in the recorded inputs.

> **Coach:** Prediction, reconciliation, interpolation and lag compensation are the four words this deep dive is graded on. Explaining the "shot behind a wall" cost of lag compensation shows you know it's a trade-off, not a free win.

## Deep dive: Matchmaking and server allocation

**Interviewer:** Now matchmaking. How do you form fair matches quickly?

**You:** Each region and mode has a pool owned by one matchmaker process. One owner per pool means a ticket can't be put into two matches at once, without distributed locking. Ownership is a lease in a coordination store, and if the owner dies, a standby takes over the pool from the Redis copy within a few seconds.

**You:** Every second the matchmaker runs a pass:

1. Drop tickets whose ping to this region is over 80 ms. Those players are matched elsewhere.
2. Sort tickets by rating. Each ticket has an acceptable window, starting at ±50 rating and widening by 25 every 10 seconds it waits.
3. Walk the sorted list greedily, building groups of 10 players whose windows overlap, where parties count as one block.
4. Split each group into two teams of five with the closest average ratings. With 10 players it's quick to try every split.

**You:** For ratings, I'd use a Bayesian system such as Glicko-2 or TrueSkill, which tracks both skill and uncertainty. New players have high uncertainty, so their rating moves fast and settles in after a handful of matches.

**Interviewer:** What about 4 a.m., when only a few hundred people are queuing?

**You:** Then the trade-off between quality and wait time shifts. The windows widen faster, and after about 90 seconds the matchmaker can consider a neighboring region if the player's ping there is still acceptable. I'd show an honest estimated wait time. At peak, windows rarely need to widen at all.

**Interviewer:** Allocation: how do you have 100k servers ready?

**You:** The fleet manager, which works like Agones on Kubernetes, keeps a **warm buffer** of idle server processes in each region, say 5–10% above current demand. Allocation is just marking an idle process "allocated" and sending it the match details, which takes milliseconds instead of a 30-second container start. A process hosts one match, and when the match ends it resets or exits. Autoscaling adds hosts based on the buffer level, with a forecast for known peaks such as evenings and season launches.

**Interviewer:** And if a game server crashes mid-match?

**You:** Players' clients see the snapshots stop, the match is voided with no rating change for anyone, and they're offered a fast requeue. As agreed, I wouldn't replicate the state every tick: it would double the cost of the most expensive part of the system to protect against a rare event. *Client* disconnects are different and common. The server keeps the player's slot and character for two minutes, and the client reconnects with its match token.

## Bottlenecks and trade-offs

**You:** Here's where it gets strained.

- **Launch-day 10× spike:** the matchmaking API and fleet scale out; if server capacity runs out, the matchmaker shows a queue position rather than failing. We keep extra cloud capacity reserved for planned launches.
- **Tick overruns:** if a server's tick takes more than 15.6 ms, the game stutters for all ten players. Alert on tick-time p99 per host, and bin-pack fewer matches per host if needed.
- **DDoS on game servers:** players can learn a server's IP and flood it. Routing gameplay traffic through edge relays hides real IPs and filters floods close to the source.
- **Region outage:** matchmakers redirect new tickets to the next-nearest region with acceptable ping; matches on the dead region are lost and voided.
- **Hot ratings writes:** trivial at 60 matches a second; Kafka buffers them if the store is slow.

**You:** I'd monitor queue time per region and rating band, match-quality spread, tick-time p99, packet loss and round-trip time per region, warm buffer size, and crash rates per build.

**You:** Trade-offs I chose: dedicated servers at high cost for fairness and anti-cheat; in-memory match state that's lost on a crash instead of per-tick replication; lag compensation that occasionally favors the shooter; and wider skill windows at quiet times in exchange for shorter waits.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: one matchmaker per region and mode forms balanced 10-player matches by rating and ping, and a fleet manager hands each match a warm, dedicated server. That server runs an authoritative 64 Hz simulation over UDP, while clients use prediction, interpolation and server-side lag compensation to hide latency, and results flow through Kafka into ratings. With more time I'd add replays and a spectator mode built from the server's input stream. I'd also add a machine-learning anti-cheat pipeline over recorded inputs, and smarter placement that picks the server location to minimize the worst ping among the ten players rather than the average.

**Interviewer:** Good, that's time.

> **Coach:** "Minimize the worst ping, not the average" is a nice closing touch. It shows you're thinking about fairness, which is what competitive players actually care about.

## Cheat sheet

- **Core idea:** authoritative dedicated servers running a fixed-tick simulation over UDP, with matchmaking as a separate request-response system.
- **Numbers:** 64 Hz means a 15.6 ms tick budget; ~150 kbps down per player; 1M players means 100k matches and ~150 Gbps of egress.
- **Latency hiding:** client prediction plus reconciliation for yourself, interpolation ~100 ms in the past for others, server-side lag compensation capped near 200 ms.
- **Loss handling:** redundant inputs in every packet, deltas against acknowledged snapshots, full snapshot after ~1 s without acks.
- **Matchmaking:** one owner per region and mode pool, a pass every second, rating windows that widen with wait time, ping filter, Glicko-2 or TrueSkill ratings.
- **Allocation:** a warm pool of idle server processes; a crash voids the match rather than replicating state every tick.
- **Trap:** using TCP or WebSockets for gameplay, or trusting client-reported positions and hits.
