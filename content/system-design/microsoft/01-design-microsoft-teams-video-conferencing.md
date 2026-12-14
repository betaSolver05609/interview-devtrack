---
title: Design Microsoft Teams / Video Conferencing
summary: Real-time audio and video meetings with screen sharing, chat and recording, keeping mouth-to-ear latency under 150 ms on unreliable networks and in thousand-person meetings.
level: Hard
topics: [WebRTC, SFU media routing, Congestion control, WebSockets, Stream processing, Blob storage]
---

## Clarify requirements

**Interviewer:** Let's design a video conferencing product like Microsoft Teams meetings. People join a meeting, talk, share video and screens, chat alongside, and can record it.

**You:** OK. Scope first: should I focus on meetings, meaning audio, video, screen share, in-meeting chat and recording, and leave out the wider product like teams, channels and file collaboration?

**Interviewer:** Yes, meetings. Chat only as far as it lives inside a meeting.

**You:** How big can a meeting get? There's a big difference between "everyone can unmute" and "a few presenters, thousands watching".

**Interviewer:** Up to 1,000 interactive participants. Beyond that, up to 10,000 people can watch in view-only mode.

**You:** That changes the design, because I'd treat those as two different delivery systems. What latency are we aiming for?

**Interviewer:** Conversational. You tell me the number.

**You:** For interactive audio I'd target under 150 ms one-way mouth-to-ear, which is the ITU G.114 guideline where conversation still feels natural. Above about 300 ms people start talking over each other. For view-only attendees a few seconds is fine, since they can't speak anyway.

**Interviewer:** Fine.

**You:** What networks do clients come from? Corporate networks that block UDP, mobile on 4G, home Wi-Fi?

**Interviewer:** All of those. Assume plenty of people are on bad networks.

**You:** What about scale, and do we need end-to-end encryption?

**Interviewer:** Assume around 20 million concurrent meeting participants at the daily peak. Media must be encrypted in transit; E2EE is optional for 1:1 calls only.

**You:** Last one: is recording a composite video of the meeting, or separate tracks per person?

**Interviewer:** A composite, with a transcript later. Available within an hour.

**You:** Then here's what I have:

- **Functional:** create and join meetings; send and receive audio, video and screen share; in-meeting chat; recording to a single composite file; view-only mode for large audiences.
- **Non-functional:** under 150 ms one-way audio latency for interactive participants; graceful degradation on poor networks, where audio beats video; up to 1,000 interactive and 10,000 view-only participants; 99.99% availability for joining and staying in a call; recordings ready within an hour.

**Interviewer:** That's right.

> **Coach:** The 1,000-interactive vs 10,000-view-only question is the one that changes the architecture. Interactive media needs a sub-150 ms path; view-only can go through a streaming CDN with seconds of latency. Ask it early.

## Estimate scale

**You:** Media bandwidth dominates, so I'll size that.

| Quantity | Working | Result |
|----------|---------|--------|
| Uplink per sender | simulcast 180p + 360p + 720p ≈ 0.15 + 0.5 + 1.2 Mbps | ~1.9 Mbps |
| Downlink per receiver | ~9 visible tiles, mostly low layers, plus audio | ~2.5 Mbps |
| SFU egress | 20M participants × 2.5 Mbps | ~50 Tbps |
| SFU servers | 50 Tbps ÷ ~10 Gbps usable each, ×2 headroom | ~10,000 servers |
| Join spikes | half of 20M join in the 2 minutes around :00 | ~80k joins / sec |
| Recording | 1080p composite at ~2 Mbps | ~0.9 GB / hour |

**You:** Three things follow. First, the media plane is a bandwidth problem, not a CPU one, as long as the server only forwards packets and doesn't decode them. That pushes me toward an SFU. Second, servers have to sit close to users, in many regions, because every extra 50 ms of network distance eats a third of the latency budget. Third, joins are very spiky because meetings start on the hour, so signaling must absorb tens of thousands of joins a second.

## API design

**You:** Control plane calls over HTTPS; signaling over a WebSocket; media over SRTP.

```text
POST /v1/meetings                          { title, startTime, organizerId }
  -> 201 { meetingId, joinUrl }

POST /v1/meetings/{id}/join                { clientCaps, networkInfo }
  -> 200 { token, signalingUrl, iceServers: [stun, turn...], mediaRegion }

WS   signaling: offer/answer SDP, ICE candidates, "subscribe to tracks [..]",
     active-speaker events, roster changes, mute/raise-hand

POST /v1/meetings/{id}/messages            { clientMsgId, text }
  -> 201 { seq }

POST /v1/meetings/{id}/recording           { action: "start" | "stop" }
```

**You:** The chat send carries a client message ID so a retry on a flaky network doesn't post twice, and each message gets a per-meeting sequence number for ordering.

## Data model

**You:** Durable data is small; the live meeting state is the interesting part.

```text
meetings        (meeting_id PK, organizer_id, title, start, policy, e2ee)
participants    (meeting_id, user_id, role, joined_at, left_at)
chat_messages   (meeting_id, seq, sender_id, client_msg_id, body, ts)
recordings      (meeting_id, recording_id, blob_url, status, duration)

live state (in memory, per meeting, owned by one signaling node):
  roster, track list, assigned SFU(s), active speaker, recording on/off
```

**You:** Meetings and participants go in a relational store, since they're low volume and need consistency. Chat goes in a wide-column store like Cassandra partitioned by `meeting_id` and clustered by `seq`, because the access pattern is "append" and "read the last N for this meeting". Live state lives in memory on the signaling node that owns the meeting, chosen by consistent hashing on `meeting_id`, with a snapshot in Redis so another node can take over. Recordings go to blob storage.

## High-level design

**You:** Here's the overall shape.

```text
  clients (desktop / web / mobile)
     |  HTTPS          |  WebSocket          |  SRTP over UDP (TURN fallback)
     v                 v                     v
 +-----------+   +-------------+       +-------------------------+
 | Meeting   |   | Signaling   |------>| SFU cluster (regional)  |
 | API       |   | (owns live  | alloc | forwards, never decodes |
 +-----+-----+   |  state)     |       +-----+-------------+-----+
       |         +------+------+             |             |
       v                |               cascade        recording bot
 +-----------+   +------+------+        to other        +-----+------+
 | Meetings  |   | Chat svc    |        regions         | Compositor |
 | DB (SQL)  |   | -> Cassandra|                        +-----+------+
 +-----------+   +-------------+                              v
                                                   Blob storage -> CDN
```

**You:** **Join path:** the client calls the meeting API, which checks the user is allowed in and returns a token, the signaling URL, STUN/TURN servers and the media region nearest the client. The client opens a WebSocket to the signaling node that owns this meeting. Signaling picks an SFU in that region, or reuses the one already hosting the meeting, and they exchange SDP and ICE candidates. Then the client sends SRTP straight to the SFU.

**You:** **Media path:** each sender uploads one stream per simulcast layer. The SFU forwards to each receiver only the tracks and layers that receiver needs: the active speaker in high quality, gallery tiles in low quality, and nothing for tiles off screen. Audio is the exception: I'd forward only the top three loudest speakers' audio, chosen from the audio level header extension in each packet, so the SFU never decodes audio either.

**You:** **Chat path:** messages go over the same WebSocket to the chat service, get a sequence number, are written to Cassandra, and fan out to participants through the signaling nodes.

**Interviewer:** Why not peer-to-peer? It's cheaper for you.

**You:** For a 1:1 call it is, and I'd use direct P2P when ICE finds a path. But in a mesh, every sender uploads one copy per participant. With 6 people at 1.2 Mbps that's 6 Mbps uplink, which a home connection can't sustain. With an SFU every sender uploads once, whatever the meeting size. An MCU, which decodes and mixes everything into one stream, saves the client's downlink, but decoding and re-encoding costs a lot of CPU per meeting and adds 50–100 ms of latency. I'd use an SFU, and use mixing only where it's needed, such as dial-in phone participants who can only take one audio stream.

> **Coach:** Comparing mesh, SFU and MCU in terms of uplink bandwidth, server CPU and added latency is the core of this question. Name the numbers, not just the acronyms.

## Deep dive: Media routing for large meetings

**Interviewer:** One SFU can't handle 1,000 people. How do large meetings work, and what about participants spread across continents?

**You:** Two separate problems: capacity and geography. I'd solve both with **cascading SFUs**.

**You:** For geography: a participant in Sydney connects to an SFU in Australia, one in London to an SFU in the UK. The SFUs connect to each other over the backbone and forward each track once per remote SFU, not once per remote participant. So the London speaker's video crosses the ocean once, and the Sydney SFU fans it out locally. Each user gets a short first hop over the public internet, and the long haul runs on a managed network with lower jitter.

**You:** For capacity: a 1,000-person meeting is split across several SFUs in the same region, linked in a small tree. The fan-out of each SFU stays bounded, at a few hundred subscribers.

**Interviewer:** But 1,000 people sending video is 1,000 tracks. Nobody can receive that.

**You:** Right, and nobody needs to. The rule is **last-N**: the client subscribes to at most about 9–49 video tiles, depending on layout, and the SFU forwards video only for those plus the active speaker. Most participants in a big meeting have their camera off or are off screen, so the SFU drops their packets at ingress. Audio is the same: three loudest streams. So a 1,000-person meeting costs each receiver about the same as a 10-person one.

**You:** Beyond 1,000, view-only attendees don't connect to the SFU at all. A **streaming bot** joins as a participant, receives the composed view, encodes it once into an HLS or low-latency HLS ladder, and publishes it to a CDN. Viewers get 3–10 seconds of latency, which is fine because they can't speak, and the CDN scales to tens of thousands cheaply.

| Option | Latency | Server cost | Max audience |
|--------|---------|-------------|--------------|
| Mesh | lowest | none | ~4 |
| Single SFU | +10–30 ms | bandwidth only | a few hundred |
| Cascaded SFUs + last-N | +20–60 ms | bandwidth only | ~1,000 interactive |
| Encode once + CDN | 3–10 s | one encoder | 10,000+ view-only |

**Interviewer:** What happens when an SFU dies in the middle of a meeting?

**You:** Signaling notices within a couple of seconds from missed heartbeats, picks a new SFU in the same region and tells the affected clients to renegotiate. The clients do an ICE restart and reconnect, which takes about 1–3 seconds of frozen video and silence. There's no state to recover because the SFU holds none that matters: tracks and subscriptions get rebuilt from the signaling node's live state. If the signaling node dies instead, media keeps flowing, because it doesn't pass through signaling. A new owner loads the Redis snapshot, and clients reconnect their WebSockets.

> **Coach:** "Media keeps flowing if signaling dies" is a strong point. Separating the control plane from the media plane means each fails independently, and interviewers listen for that.

## Deep dive: Network adaptation

**Interviewer:** You said many users are on bad networks. How does the system adapt?

**You:** Several mechanisms, in priority order: keep audio alive, then keep video smooth, then make it sharp.

1. **Getting through at all.** ICE tries UDP direct first. If UDP is blocked, it falls back to a TURN relay over TCP or TLS on port 443, which gets through almost any corporate firewall at the cost of some latency and head-of-line blocking.
2. **Bandwidth estimation.** Receivers report packet arrival times (transport-wide congestion control feedback). The sender's estimator watches for rising delay, which signals queues building, and lowers its target bitrate before packets start dropping.
3. **Layer selection at the SFU.** Because senders simulcast, the SFU switches each receiver to the layer that fits that receiver's estimated bandwidth. One person on poor 4G gets 180p without forcing everyone else down.
4. **Loss recovery.** Audio uses Opus with in-band FEC and redundant encoding, so a lost packet can be rebuilt from the next one with no round trip. Video uses NACK and retransmission when the round trip is short, and asks for a new keyframe when it can't recover.
5. **Jitter buffer.** The receiver holds packets for an adaptive 20–80 ms to smooth arrival times, growing it only when jitter rises.
6. **Graceful degradation.** Under severe congestion the client turns off incoming video tiles first, then its own outgoing video, but keeps audio at even 16–24 kbps.

**Interviewer:** Why not just use TCP for everything and avoid the loss problem?

**You:** Because TCP's retransmission causes head-of-line blocking. One lost packet holds up every packet behind it for a round trip, and in a live call a late packet is a useless packet. Over UDP we can choose per packet: skip it, rebuild it with FEC, or retransmit it if there's still time. TCP via TURN is the fallback only, never the default.

**Interviewer:** And screen sharing?

**You:** It has the opposite needs from camera video. Text must be sharp, but the frame rate can be low, 5–15 fps. So the encoder is tuned for detail, and under congestion it drops frame rate rather than resolution. Screen share also gets priority over camera tiles in the SFU's bandwidth allocation.

## Bottlenecks and trade-offs

**You:** Where it strains:

- **Top-of-hour join storms:** signaling and the meeting API are stateless or sharded by meeting, and autoscale ahead of :00 and :30 on a predictable schedule. Joins are rate-limited per meeting so a 1,000-person all-hands doesn't hammer one signaling node with a thundering herd.
- **Regional SFU capacity:** placement prefers the nearest region but spills to the next nearest when it's near capacity. We'd keep around 30% headroom per region for failover.
- **Recording:** the recording bot joins as a hidden participant, receives the tracks, and the compositor renders the layout and encodes to MP4 in near real time. It writes segments to blob storage as it goes, so a crash loses at most a segment. Transcription runs afterward from the audio. Recording is unavailable with E2EE, because the server can't see the media.
- **Chat fan-out:** a 10,000-person meeting chat is fanned out through the signaling nodes, with per-meeting rate limits; view-only attendees get a Q&A feed rather than full chat.
- **Monitoring:** per-call quality from client telemetry: round-trip time, jitter, loss, freeze duration, and the share of calls under 150 ms. Alert on regional jumps in ICE failures or TURN-relay share, which usually mean a network problem.

**You:** The trade-offs: SFU over MCU, spending bandwidth to save CPU and latency; view-only through a CDN, giving up interactivity for scale; audio over video in every degradation decision; and short freezes on SFU failure rather than expensive hot-standby media servers.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: a control plane of meeting API, signaling and chat, and a separate media plane of regional SFUs that only forward packets, cascaded across regions and limited by last-N, with simulcast and congestion control keeping each receiver within its own bandwidth. Above 1,000 people we switch to encode-once streaming through a CDN, and recording is a bot participant writing segments to blob storage. With more time I'd add SVC codecs like AV1 so layers come from one encoded stream, server-side noise suppression and live captions, and end-to-end encryption for group meetings using insertable streams, accepting that it disables recording.

**Interviewer:** Good, that's time.

> **Coach:** The E2EE-vs-recording tension is a good closing note, because it shows you understand that an SFU can forward encrypted payloads but a compositor can't mix them.

## Cheat sheet

- **Core idea:** split control (API, signaling, chat) from media (regional SFUs that forward SRTP and never decode).
- **Numbers:** under 150 ms one-way audio; ~1.9 Mbps simulcast uplink; ~2.5 Mbps downlink; 20M participants means ~50 Tbps of SFU egress.
- **SFU vs MCU vs mesh:** mesh breaks the uplink after ~4 people; MCU costs CPU and adds 50–100 ms; SFU costs only bandwidth.
- **Large meetings:** cascaded SFUs plus last-N video and top-3 audio; beyond 1,000, encode once to HLS on a CDN.
- **Network adaptation:** UDP first, TURN over 443 as fallback; delay-based bandwidth estimation; simulcast layer switching per receiver; Opus FEC; adaptive jitter buffer.
- **Failure:** SFUs hold no important state, so clients do an ICE restart onto a new SFU in 1–3 s.
- **Trap:** using TCP for media, or pretending one SFU can serve 1,000 people.
