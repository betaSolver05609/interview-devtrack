---
title: Design Facebook Messenger / WhatsApp
summary: Deliver end-to-end encrypted 1:1 and group messages in real time to billions of devices, in order, even when recipients are offline.
level: Hard
topics: [WebSockets, End-to-end encryption, Message queues, Ordering, Sharding]
---

## Clarify requirements

**Interviewer:** Let's design a messaging app like WhatsApp or Messenger. Users send text messages to each other, one-to-one and in groups.

**You:** OK. Let me scope it first. Is end-to-end encryption required, meaning the server can never read message content?

**Interviewer:** Yes, for all chats.

**You:** That changes a lot, because the server can't search, filter or index content. Next: does the server keep message history, or does it only hold messages until they're delivered?

**Interviewer:** You decide. Explain the choice.

**You:** I'll go with store-and-forward: the server holds encrypted messages until every recipient device has acknowledged them, with a 30-day cap for devices that never come back. That's the model WhatsApp documents publicly. It keeps storage small, and with end-to-end encryption a server-side archive is just ciphertext anyway. Long-term history lives on devices, with optional encrypted backups as a separate feature. Does that work?

**Interviewer:** Fine.

**You:** How many devices per user? A phone only, or phone plus web and desktop?

**Interviewer:** Up to five devices per user, all receiving every message.

**You:** How big can groups get, and which delivery states do we show: sent, delivered, read?

**Interviewer:** Groups up to 1,000 members. Show sent, delivered and read.

**You:** Scale and latency?

**Interviewer:** 2 billion users, about 100 billion messages a day. Delivery to an online recipient in under 500 ms.

**You:** Last one: what ordering guarantee do we need? Global order is impossible, but within a conversation, should everyone see the same order?

**Interviewer:** Yes, everyone in a conversation should see the same order.

**You:** Here's the summary.

- **Functional:** 1:1 and group messaging (up to 1,000 members); end-to-end encrypted; multi-device (up to 5 per user); offline delivery when a device reconnects; sent, delivered and read receipts; media by reference.
- **Non-functional:** under 500 ms delivery to online devices; no message loss once the server acks; consistent order within a conversation; highly available; the server stores only ciphertext and holds it only until delivered.

**Interviewer:** Correct.

> **Coach:** Settling "store-and-forward vs server-side history" early is the most useful question here. It decides your storage size, your sync protocol and how encryption interacts with multiple devices.

## Estimate scale

**You:** Let me work out the load.

| Quantity | Working | Result |
|----------|---------|--------|
| Messages | 100B / day ÷ 86,400 s | ~1.2M / sec avg, ~3M / sec peak |
| Device deliveries | ~2.5 devices per recipient, groups average ~5 recipients | ~10M+ envelopes / sec peak |
| Concurrent connections | ~25% of 2B users × ~1.5 devices online | ~750M sockets |
| Connection servers | at ~1M sockets per tuned server | ~750–1,000 servers |
| Pending storage | assume ~5% undelivered for ~1 day, ~300 B ciphertext | ~1.5 TB in flight |

**You:** The conclusions: the hard part isn't storage, since store-and-forward keeps only a few TB in flight. It's the number of long-lived connections and the rate of small envelopes, about 10 million a second. So the connection tier and the routing layer are where the design effort goes.

## API design

**You:** Everything runs over one persistent connection per device: WebSocket or a custom binary protocol over TLS. These are the frames.

```text
client -> server
  SEND   { clientMsgId, convId, envelopes: [ { deviceId, ciphertext } ] }
  ACK    { serverSeq }                     // "I have stored this envelope"
  RECEIPT{ convId, upToSeq, type: "delivered" | "read" }
  SYNC   { lastAckedSeq }                  // on reconnect

server -> client
  SENT   { clientMsgId, convId, convSeq, ts }
  MSG    { serverSeq, convId, convSeq, senderDevice, ciphertext }
  RECEIPT{ convId, userId, upToSeq, type }

HTTP: GET /v1/keys/{userId}   -> identity key + one-time prekeys per device
```

**You:** `clientMsgId` is the idempotency key, so a resend after a dropped connection doesn't create a second message. Receipts carry a watermark, `upToSeq`, instead of one receipt per message: "I've read everything up to 512" is one frame, not fifty.

## Data model

**You:** Three stores.

```text
conversations   conv_id (PK), type, members[], next_seq     sharded by conv_id
device_inbox    (device_id) partition, server_seq clustering
                -> conv_id, conv_seq, sender, ciphertext, expires_at (30 d)
key_directory   (user_id, device_id) -> identity_key, signed_prekey,
                                        one_time_prekeys[]
presence        device_id -> connection_server_id, last_seen     (in memory)
```

**You:** `device_inbox` is the message store. Its access pattern is "append for a device" and "read everything after cursor N for a device", then delete on ack. That's a perfect fit for a wide-column store like Cassandra, partitioned by `device_id` with TTL handling the 30-day expiry. `conversations` needs an atomic sequence counter per conversation, so it lives in a strongly consistent store sharded by `conv_id`. The presence map is a routing table of which server holds which socket, kept in memory with a Redis-like store, because it changes constantly and losing it only costs a lookup miss.

## High-level design

**You:** Here's the overall shape.

```text
 device A                                              device B
    |  TLS socket                                 TLS socket  ^
    v                                                         |
 +---------------+   SEND    +---------------+   MSG    +---------------+
 | Connection    |---------->| Chat service  |--------->| Connection    |
 | server (A)    |<----------| (owner of     |          | server (B)    |
 +---------------+   SENT    |  conv shard)  |          +---------------+
                             +--+---------+--+                  ^
                                |         |                     |
                       append   v         v lookup              | if offline:
                       +--------------+  +-----------+          | wake B, then
                       | device_inbox |  | presence  |          | B pulls on
                       | (Cassandra)  |  | (memory)  |          | reconnect
                       +--------------+  +-----------+          |
                                |                               |
                                +--> push service (APNs/FCM) ---+
```

**You:** **Send path:**

1. Device A encrypts the message separately for every recipient device and for A's own other devices, then sends one `SEND` frame.
2. The connection server forwards it to the chat service instance that owns that conversation's shard.
3. The chat service checks `clientMsgId` for a duplicate, assigns the next `convSeq`, and appends one envelope per target device to `device_inbox`, with a quorum write.
4. Only after that write succeeds does it reply `SENT` to A. That's the "no loss once acked" guarantee: if we crash before the write, A never got `SENT` and retries with the same `clientMsgId`.

**You:** **Deliver path:** for each target device, the chat service looks up presence. If the device is online, it pushes `MSG` to that connection server, which writes it to the socket. The device replies `ACK`, and we delete the envelope. If the device is offline, we send a content-free push notification through APNs or FCM to wake the app, and the envelope waits in the inbox.

**Interviewer:** What if the push to device B is in flight and B's connection server dies?

**You:** Then no `ACK` arrives and the envelope stays in `device_inbox`. When B reconnects, to any server, it sends `SYNC` with its last acked `serverSeq` and receives everything after it in order. Delivery is at-least-once, so B may see an envelope twice; it dedupes by `(convId, convSeq)`. Push is only an optimization for latency. The inbox is the source of truth.

> **Coach:** "Ack only after the durable write" plus "client dedupes by ID" is the core reliability pattern in any messaging design. Say both halves out loud; interviewers listen for them.

## Deep dive: End-to-end encryption with multiple devices

**Interviewer:** Go deeper on encryption. How does it work if the server can't read anything?

**You:** I'd use the Signal Protocol, which WhatsApp and Messenger both document publicly. Each device has its own identity key pair and uploads a signed prekey plus a batch of one-time prekeys to the key directory. To start a session with a device, the sender fetches its prekey bundle and runs X3DH to agree on a shared secret, without the recipient being online. After that, the Double Ratchet derives a new key for every message, so compromising one key doesn't expose past messages (forward secrecy) or, after a round trip, future ones.

**You:** Multi-device falls out of that: every device is a separate Signal endpoint. A 1:1 message to Bob with 3 devices, from Alice who has 2, is encrypted 4 times: once for each of Bob's 3 and once for Alice's other device. That's why `SEND` carries a list of envelopes.

**Interviewer:** That's fine for 1:1. In a 1,000-member group with 2,500 devices, does the sender encrypt 2,500 times per message?

**You:** No, that's where Sender Keys come in. Each sender generates a sender key for the group and distributes it once to every member device over the pairwise sessions. After that, each message is encrypted once with the sender key, and the server fans out one ciphertext to all 2,500 devices. The sender key ratchets forward per message. When someone leaves the group, every remaining member rotates their sender key, so the departed member can't read new messages.

| Approach | Encryptions per message | Upload size | Cost |
|----------|-------------------------|-------------|------|
| Pairwise per device | N devices | N ciphertexts | Fine for 1:1 and small groups |
| Sender Keys | 1 | 1 ciphertext | Rekey on every membership change |

**Interviewer:** How does the sender know when Bob adds a new laptop?

**You:** The sender's client keeps Bob's device list. When the server receives a `SEND` whose envelope set doesn't match Bob's current devices, it rejects it with the up-to-date list, and the client establishes the missing session and resends. The UI shows a security notice when a contact's keys change, and users can compare safety numbers to rule out the server injecting a device.

**Interviewer:** What do you lose by doing this?

**You:** Server-side features. We can't search messages on the server, can't scan content for spam, and can't rebuild history for a new device from the server. Spam defense has to rely on metadata, such as send rate, how many recipients a new account messages, and user reports, which include the reported messages decrypted by the reporter. History for a new device is transferred from an existing device, also end-to-end encrypted.

> **Coach:** Naming Sender Keys for groups and "rotate on leave" is what separates a real answer from "we use public keys". Also say what encryption costs you; it shows you see the product trade-off, not just the crypto.

## Deep dive: Ordering, offline sync and receipts

**Interviewer:** How do you guarantee everyone sees the same order?

**You:** Each conversation has a single owner: the chat service shard for `conv_id`. That owner assigns `convSeq` with a monotonic counter, so the order is decided in one place. Clients display by `convSeq`, not by device clock, because phone clocks drift and two people typing at the same moment would otherwise see different orders.

**Interviewer:** What if the owner shard fails? Does the counter go backwards?

**You:** The counter lives in a strongly consistent store, replicated with Raft or similar. A new owner takes a lease on the shard, reads `next_seq`, and continues. To avoid a write per message, the owner can reserve blocks, say 100 sequence numbers at a time, and on failover the new owner starts after the reserved block. Gaps are fine. Clients only need numbers to be increasing, not contiguous.

**Interviewer:** Gaps mean a client can't tell "missing message" from "skipped number."

**You:** Right, so gap detection doesn't use `convSeq`. It uses the per-device `serverSeq` in `device_inbox`, which the sync protocol relies on: "give me everything after `serverSeq` N". `convSeq` is for display order; `serverSeq` is for completeness. Each has one job.

**You:** **Offline sync**, end to end: a phone comes back after 3 days. It connects, sends `SYNC lastAckedSeq=88123`, and the server streams the inbox partition from 88124 in pages of 500, oldest first. The client decrypts, stores and acks in batches, and we delete the acked envelopes. If the device has been gone more than 30 days, the TTL has dropped those envelopes, and the client shows "some messages couldn't be delivered".

**You:** **Receipts:** when a device stores a message, it sends `RECEIPT delivered upToSeq`. When the user opens the chat, it sends `RECEIPT read upToSeq`. These are routed exactly like messages, as tiny encrypted envelopes, to the sender's devices. For groups, the sender's client tracks a watermark per member and shows "read" when all members are past that message. Watermarks keep this at one frame per member per chat open, not one per message, which matters in a busy group.

## Bottlenecks and trade-offs

**You:** Where it breaks first:

- **Connection server loss:** about a million sockets drop at once and reconnect. Clients reconnect with jittered exponential backoff, and the load balancer spreads them across the fleet, so we don't get a thundering herd on one server. Nothing is lost, because pending envelopes are in the inbox.
- **Hot conversations:** a 1,000-member group with a flood of messages puts all its sequencing on one shard. That's about 1,000 recipients times a few messages a second, which one shard can handle, and the fan-out of the ciphertext to 2,500 devices is spread across delivery workers.
- **10× spike** (New Year's midnight): sends spike in every time zone. The inbox write path is the limit, so I'd provision Cassandra for peak and let presence-based pushes lag slightly. Delivery latency rises, but messages aren't lost.
- **Push provider outages:** APNs or FCM being slow only delays waking offline phones. Online devices are unaffected.
- **Monitoring:** send-to-`SENT` p99, send-to-delivered p99, inbox backlog per device, reconnect rate per server, key-fetch errors and push failure rate.

**You:** Trade-offs I chose: store-and-forward instead of server history, which gives privacy and small storage but makes multi-device history harder; at-least-once delivery with client dedupe instead of exactly-once; and a single sequencer per conversation, which bounds any one conversation's throughput.

## Wrap-up

**Interviewer:** What would you add with more time?

**You:** To recap: every device keeps one persistent connection to a connection server; a chat service shard per conversation assigns order and appends Signal-encrypted envelopes to per-device inboxes before acking; online devices get pushed immediately and offline devices sync from their inbox cursor on reconnect; receipts are watermarks sent like messages. Next I'd add encrypted backups with a user-held key, media via encrypted blobs in object storage referenced from the message, and calls over WebRTC using the same identity keys.

**Interviewer:** Good, we'll stop there.

> **Coach:** For messaging, the recap should mention the three guarantees you designed for: durability (ack after write), order (one sequencer per conversation), and privacy (per-device sessions plus Sender Keys).

## Cheat sheet

- **Core idea:** a persistent socket per device; a chat shard per conversation assigns `convSeq`; per-device inboxes hold ciphertext until acked.
- **Numbers:** 100B messages/day ≈ 1.2M/sec avg; ~10M device envelopes/sec at peak; ~750M sockets at ~1M per server.
- **Durability:** ack `SENT` only after the inbox write; `clientMsgId` makes resends idempotent; clients dedupe.
- **Encryption:** Signal Protocol with X3DH plus Double Ratchet per device pair; Sender Keys for groups, rotated when a member leaves.
- **Ordering:** a server-assigned per-conversation sequence for display, and a per-device `serverSeq` for gap-free sync.
- **Receipts:** watermarks (`upToSeq`), not per-message acks.
- **Trap:** ordering by client timestamps, or treating the push notification as delivery. The inbox is the truth.
