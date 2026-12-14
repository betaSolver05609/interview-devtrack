---
title: Design a Chat System (Group + 1:1)
summary: Deliver 1:1 and group messages in order to every device of every member, from two-person chats to 100k-member groups, without losing or duplicating any.
level: Hard
topics: [WebSockets, Fan-out, Message ordering, Sharding, Idempotency]
---

## Clarify requirements

**Interviewer:** Design a chat system that supports 1:1 conversations and groups of very different sizes.

**You:** OK. How big do groups get? A family chat of 6 and a community of 100,000 need very different delivery strategies.

**Interviewer:** Most groups are under 50. We support up to 100k members in large community groups.

**You:** Do users have multiple devices, and should every device see the same history, including what's been read?

**Interviewer:** Yes. Phone, desktop, web, tablet. All of them should converge on the same messages and the same read state.

**You:** What ordering do we promise? I'd assume everyone in a chat sees its messages in the same order, but there's no ordering across different chats.

**Interviewer:** That's right. Same order for everyone within a chat.

**You:** Is end-to-end encryption in scope? It changes what the server can see, especially for groups.

**Interviewer:** Mention where it would plug in, but design the server as if it can see message envelopes.

**You:** Scale and latency?

**Interviewer:** 500M daily users, about 10B messages a day. Delivery to online recipients in under 500 ms. Messages are kept indefinitely.

**You:** And receipts: delivered and read for everyone, even in a 100k group?

**Interviewer:** You decide for large groups.

**You:** Here's what I have.

- **Functional:** 1:1 and group chats up to 100k members; send text and media references; delivered and read receipts; full history on every device; membership changes (add, remove, leave).
- **Non-functional:** under 500 ms to online recipients; no lost or duplicated messages; a single total order per chat; offline devices catch up on reconnect; highly available, since chat being down is very visible.

**Interviewer:** Yes.

> **Coach:** "Same order within a chat, nothing across chats" is the most valuable thing to pin down. A global order would be impossibly expensive; per-chat order is cheap if you design for it.

## Estimate scale

**You:** Let me size it.

| Quantity | Working | Result |
|----------|---------|--------|
| Messages | 10B/day ÷ 86,400 | ~115k/sec avg, ~350k/sec peak |
| Recipient deliveries | avg ~5 recipients × ~2 devices | ~1.2M/sec avg |
| Concurrent connections | ~25% of DAU online at peak | ~125M WebSockets |
| Storage | 10B × ~300 bytes | ~3 TB/day, ~1 PB/year before replicas |

**You:** Takeaways: 125M concurrent connections means a fleet of connection gateways, maybe 500 to 1,000 machines at 150k to 250k connections each. The message store is write-heavy and grows about a petabyte a year, so it needs a wide-column or LSM-based store partitioned by chat. And deliveries outnumber sends by about 10×, so fan-out is where the work is.

## API design

**You:** The client keeps one WebSocket. The main frames:

```text
-> send     { chatId, clientMsgId, body, mediaRef? }
<- ack      { clientMsgId, chatId, seq, serverTs }
<- message  { chatId, seq, senderId, body, serverTs, inboxSeq? }
-> sync     { inboxCursor, largeChatCursors: { chatId: seq } }
<- syncResp { messages: [...], nextInboxCursor, hasMore }
-> read     { chatId, upToSeq }

REST: POST /v1/chats, POST /v1/chats/{id}/members, DELETE .../members/{uid}
```

**You:** `clientMsgId` is the idempotency key: a client that times out and resends gets the same `seq` back, not a duplicate. Read receipts are "read up to seq N", one number per chat, not one per message.

## Data model

**You:** Four tables.

```text
messages      PK (chat_id, seq)           sender_id, body, server_ts, client_msg_id
chats         PK chat_id                  type, size_class, last_seq, member_version
members       PK (chat_id, user_id)       role, joined_seq, left_seq
user_inbox    PK (user_id, inbox_seq)     chat_id, seq       -- small chats only
read_state    PK (user_id, chat_id)       read_up_to_seq, delivered_up_to_seq
```

**You:** `messages` is partitioned by `chat_id` and clustered by `seq`, so "the last 50 messages of chat X" is one sequential read on one partition. Cassandra or HBase fits: high write throughput, and range scans within a partition. Very active chats get bucketed, `(chat_id, seq / 100k)`, so no partition grows without bound. `user_inbox` is a per-user log of pointers; it's what makes multi-device sync cheap. Membership is small and needs strong consistency, so it lives in a sharded SQL store, with a cache in front.

## High-level design

**You:** Here's the overall shape.

```text
 devices <---- WebSocket ----> +------------------+     +---------------+
                               | Connection       |<--->| Presence      |
                               | gateways (stful) |     | user->gateway |
                               +--------+---------+     +---------------+
                                        | send / deliver       ^
                                        v                      |
                               +------------------+     +------+--------+
                               | Chat service     |---->| Fan-out       |
                               | (owner per chat, |     | workers       |
                               |  assigns seq)    |     +------+--------+
                               +---+---------+----+            |
                                   |         |                 v
                                   v         v          +---------------+
                           +-----------+ +---------+    | user_inbox    |
                           | messages  | | members |    | + push notif  |
                           +-----------+ +---------+    +---------------+
```

**You:** **Send path:** the sender's gateway forwards the message to the chat service instance that owns that `chat_id`; ownership comes from consistent hashing with leases. The owner checks the sender is a member, dedupes on `clientMsgId`, assigns the next `seq`, writes to `messages`, and acks the sender. Only after the durable write do we ack, so an acked message is never lost. It then puts a fan-out task on a Kafka topic partitioned by `chat_id`.

**You:** **Delivery path:** fan-out workers expand the chat into members. For each member they append a pointer to `user_inbox`, look up which gateways the member's devices are connected to in the presence service, and push the message there. Offline devices get an APNs or FCM push notification and catch up via sync later.

**Interviewer:** Why a single owner per chat? That sounds like a bottleneck.

**You:** It's how I get a total order cheaply. One owner means `seq` is just an in-memory counter, persisted with each write. Even the busiest chat sends maybe a few hundred messages a second, far below what one process handles. The risk is ownership changing: if the old owner is partitioned but still alive, two owners could assign the same `seq`. So writes are conditional, "insert `(chat_id, seq)` if not exists", and the lease carries a fencing token. A stale owner's write fails, and it steps down.

> **Coach:** Interviewers often push on "single owner equals bottleneck". The answer is to compare the per-chat rate with one machine's capacity and then explain how you fence a stale owner.

## Deep dive: Ordering and exactly-once delivery

**Interviewer:** Let's go deeper on ordering. Why not just use timestamps?

**You:** Server clocks drift by milliseconds, and two messages in the same millisecond on different servers have no defined order. Comparing the options:

| Approach | Ordering | Problem |
|----------|----------|---------|
| Server timestamp | Approximate | Clock skew reorders close messages; ties |
| Snowflake-style IDs | Roughly time-ordered | Same issue across generator nodes |
| Per-chat sequence from one owner | Exact, gap-free | Needs owner failover, covered above |

**You:** The per-chat sequence also gives clients a gap detector. If a device has seq 41 and receives 43, it knows 42 is missing and asks for it, instead of silently showing a hole.

**Interviewer:** The sender sends A then B quickly. Can B get a lower seq?

**You:** Not if the client sends them in order over one connection and the gateway forwards to the owner in order, which it does because a single connection's frames are processed sequentially. If A's ack times out and the client resends A after B, the owner's dedupe on `clientMsgId` returns A's original seq, so the order still holds. Locally, the sender's app shows pending messages at the bottom, in send order, until acks assign real positions.

**You:** For delivery, the guarantee is at-least-once with dedupe on the client by `(chatId, seq)`. Gateways may deliver a message twice after a reconnect; the client simply ignores a seq it already has.

## Deep dive: Large-group fan-out

**Interviewer:** A 100k-member group. Each message writes 100k inbox rows?

**You:** That's the problem. One message a second in that group would be 100k inbox writes a second and 100k pushes. So I'd use different strategies by size.

| Size class | Strategy | Inbox writes per message |
|------------|----------|--------------------------|
| 1:1 and small groups (up to ~500) | Fan-out on write: pointer in every member's `user_inbox`, push to online devices | N |
| Large groups (more than ~500) | Fan-out on read: message stored once; members read the chat log by cursor | 0 |

**You:** For large groups, online members whose app has the chat open get the message pushed directly to their gateways. Everyone else gets a lightweight "chat X now at seq N" hint, coalesced to at most one every few seconds per chat. The client pulls `messages` from its last cursor when it opens the chat. Push notifications for large groups are off by default or limited to mentions, which also protects users from notification storms.

**Interviewer:** Even pushing to online viewers, a busy 100k group could have 20k people looking at it.

**You:** Fan-out workers group recipients by gateway first. 20k viewers spread over ~1,000 gateways means 1,000 messages from the worker, and each gateway fans out locally to its own connections. A hot chat's fan-out is parallelized across workers by splitting the member list into chunks of a few thousand.

**Interviewer:** And receipts in that group?

**You:** Per-member read receipts in a 100k group would be 100k writes per message read cycle, and nobody can display them. I'd keep `read_up_to_seq` per user per chat, which drives their own unread badge across devices, but not broadcast it. Group members see a read count only in groups below a threshold, say 100 members.

**You:** Membership changes go through the same chat owner and are written into the chat log as system messages with their own seq. So "Bob was removed at seq 5,000" is ordered with respect to every message: Bob's devices get everything up to 4,999 and nothing after, and a new member's `joined_seq` defines where their visible history starts. If membership were updated in a separate system, a message and a removal racing each other could leak a message to someone just removed.

> **Coach:** Making membership changes part of the ordered log is the detail that separates strong answers. It turns a race condition into a non-issue.

## Deep dive: Multi-device sync

**Interviewer:** A laptop has been closed for three days. How does it catch up?

**You:** With two kinds of cursors. Each device stores one `inboxCursor`, the last `inbox_seq` it saw in its user's inbox. Because every small-chat message for this user appends to one per-user log, catching up on all small chats is a single range read: "inbox entries after 98,231, page of 500". It doesn't have to ask about each of its 300 chats separately.

**You:** For large groups, which don't write to the inbox, the device keeps a per-chat seq cursor and fetches only the chats the user opens, plus the latest few messages of each for the chat list preview.

**Interviewer:** The user has 2 million old messages. Does a new device download all of them?

**You:** No. A new device gets the chat list with the latest ~50 messages per recent chat and pages older history on scroll. Sync is about convergence of recent state, not mirroring the archive.

**Interviewer:** And read state across devices?

**You:** When the phone reads up to seq 120 in a chat, it sends `read {chatId, upToSeq: 120}`. The server stores it in `read_state` with a max-wins update, so out-of-order updates can't move it backward, and pushes the new value to the user's other online devices. The laptop's unread badge clears within a second. It's a single integer per chat, so it's cheap to sync.

**You:** If we add end-to-end encryption, the server still sees envelopes, sequence numbers and membership; only the body is opaque. Each device has its own keys. For groups, a sender-keys scheme, where each sender distributes one group key to members once, avoids encrypting every message N times.

## Bottlenecks and trade-offs

**You:** Where it strains:

- **Gateway failure:** 150k+ connections drop at once. Clients reconnect with jittered backoff to other gateways and resync by cursor; presence entries expire after a missed heartbeat, about 30 s.
- **Chat owner failure:** its lease expires within a few seconds, and another instance takes over by reading `last_seq` from storage. Sends to those chats stall for that window, and clients retry with the same `clientMsgId`.
- **Hot partition:** one huge, busy chat is one partition, hence the seq-range bucketing.
- **10× spike** (New Year's Eve): Kafka absorbs fan-out backlog; delivery latency rises but nothing is lost, since messages are durable before they're acked.
- **Monitoring:** send-to-deliver p99, inbox lag, sequence gap requests per client (a rising rate means a delivery bug), and Kafka consumer lag.

**You:** Trade-offs: per-chat order only, no global order; at-least-once delivery with client dedupe instead of exactly-once transport; and no rich receipts in large groups.

## Wrap-up

**Interviewer:** What would you change with more time?

**You:** To recap: one owner per chat assigns a gap-free sequence and writes durably before acking; small chats fan out on write into per-user inbox logs, while large groups are read from the chat log with coalesced hints; devices sync with an inbox cursor plus per-large-chat cursors; and membership changes are ordered in the chat log itself. Next I'd move media to direct-to-blob uploads with CDN delivery, add full-text search, which for end-to-end encrypted chats has to run on the device, and add multi-region placement of chat owners near most of each chat's members.

**Interviewer:** Good.

## Cheat sheet

- **Core idea:** a single owner per chat assigns `seq`; storage is `(chat_id, seq)`; that gives per-chat total order and gap detection.
- **Numbers:** 10B messages/day ≈ 115k/sec, ~350k peak; ~125M concurrent WebSockets; ~1 PB/year.
- **Fan-out:** on write into `user_inbox` for chats up to ~500 members; on read from the chat log for large groups; batch by gateway.
- **Sync:** one inbox cursor per device covers all small chats in one range read; per-chat cursors for large groups.
- **Idempotency:** `clientMsgId` dedupe on send; clients dedupe deliveries by `(chatId, seq)`.
- **Membership:** changes are ordered entries in the chat log, so there's no add/remove race.
- **Trap:** ordering by timestamps, or writing 100k inbox rows per message in a large group.
