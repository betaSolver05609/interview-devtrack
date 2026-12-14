---
title: Design a Message Queue (SQS)
summary: A fully managed queue that never loses an acknowledged message, delivers at least once with visibility timeouts, and scales one queue to huge throughput.
level: Hard
topics: [Message queues, Sharding, Replication, Idempotency, Backpressure, Ordering]
---

## Clarify requirements

**Interviewer:** Let's design a managed message queue like Amazon SQS. Producers send messages; consumers receive and process them.

**You:** OK. First, the delivery model. Is it pull-based, where consumers poll and then explicitly delete a message once processed, rather than a broker pushing to them?

**Interviewer:** Pull. Receive, process, delete.

**You:** Then "receive" can't remove the message, or a consumer crash would lose it. So a received message is hidden for a while, and reappears if it isn't deleted: a visibility timeout. Is that the semantics you want?

**Interviewer:** Yes. Configurable per queue.

**You:** What guarantees? At-least-once with best-effort ordering, or do some customers need strict ordering and no duplicates?

**Interviewer:** Two queue types. Standard: at-least-once, best-effort ordering, nearly unlimited throughput. FIFO: strict ordering and deduplication, lower throughput is acceptable.

**You:** Message size and retention?

**Interviewer:** Assume up to 256 KB per message, retention up to 14 days, default 4 days.

**You:** Scale: how many queues, and how hot can one queue get?

**Interviewer:** Millions of queues across customers, most nearly idle. A single standard queue might see 100k messages a second.

**You:** And when a message keeps failing, say a poison message that crashes every consumer, should we move it aside automatically?

**Interviewer:** Yes, a dead-letter queue after N receives.

**You:** So here's the list.

- **Functional:** create and delete queues; send, receive (batch up to 10, with long polling), delete, and change visibility; dead-letter queue after `maxReceiveCount`; FIFO queues with ordering per message group and deduplication.
- **Non-functional:** an acknowledged send is never lost (durable across AZs); at-least-once delivery; send and receive p99 in tens of milliseconds; one queue scales horizontally; multi-tenant isolation so one noisy queue doesn't hurt others.

**Interviewer:** Correct.

> **Coach:** Deriving the visibility timeout from "receive can't remove the message" shows you understand why the API looks the way it does, instead of reciting it.

## Estimate scale

**You:** Let me size a region.

| Quantity | Working | Result |
|----------|---------|--------|
| Messages | assume 10M sends / sec region-wide at peak | 10M / sec |
| API calls | send + receive + delete per message, batching ~5 per call | ~6M calls / sec |
| Bytes in | 10M × ~2 KB average | ~20 GB / sec |
| Backlog | 10 min of peak in flight or waiting, ×3 replicas | ~36 TB |
| Hot queue | 100k msgs / sec on one queue | needs many shards |

**You:** What matters: total data in flight is modest, tens of terabytes, because most messages live seconds to minutes. But one queue at 100k messages a second is far beyond what a single replicated log can do with per-message state, so a queue has to be split across many shards. And with millions of mostly idle queues, the per-queue overhead has to be near zero, which rules out one process or one Kafka partition per queue.

> **Coach:** The two numbers that shape this design pull in opposite directions: one hot queue needs many shards, and millions of idle queues need almost none. Naming both early justifies shards that are shared across queues.

## API design

**You:** The calls, SQS-shaped:

```text
SendMessage    { queue, body, attrs, delaySec?,
                 groupId?, dedupId? }              -> { messageId }
ReceiveMessage { queue, max: 1..10, waitSec: 0..20,
                 visibilityTimeout? }              -> [ { messageId, body,
                                                          receiptHandle,
                                                          receiveCount } ]
DeleteMessage  { queue, receiptHandle }            -> 200
ChangeMessageVisibility { queue, receiptHandle, timeoutSec }
CreateQueue    { name, fifo?, visibilityTimeout, retentionDays,
                 redrive: { dlq, maxReceiveCount } }
```

**You:** The **receipt handle** is opaque and differs on every receive. It encodes the shard, the message, and which receive attempt this is, so a consumer whose timeout already expired, and whose message went to someone else, can't delete the newer delivery by accident. `waitSec` enables long polling: the call blocks up to 20 seconds until a message arrives, which removes the flood of empty receives.

## Data model

**You:** Per queue, metadata in a small strongly consistent store:

```text
queue       queueId -> { type, visibilityTimeout, retention, redrive,
                         shards: [shardId...] }
```

**You:** Messages live in **shards**. A shard is a replicated storage unit owned by one storage node group and holds messages for many queues, so idle queues cost nothing. Within a shard, per queue:

```text
message     (queueId, msgId) -> { body, attrs, sentAt, visibleAt,
                                  receiveCount, groupId?, dedupId? }
ready set   messages with visibleAt <= now, roughly in send order
in-flight   min-heap keyed by visibleAt
```

**You:** The shard persists a write-ahead log replicated to three nodes in three AZs; a send is acknowledged only after two of three have it on disk. The ready set and in-flight heap are in-memory indexes rebuilt from the log on restart. A plain database table with a "find the next visible row" query, which is what a naive version does, turns every receive into an indexed update with lock contention on the hottest rows, so I'd avoid it.

## High-level design

**You:** Here's the overall shape.

```text
 producers                                         consumers
     |  SendMessage                       ReceiveMessage |  ^ Delete
     v                                                   v  |
 +-------------------------------------------------------------+
 |  Front-end fleet (stateless): auth, throttling, routing     |
 +---------+------------------------+-----------------------+--+
           | pick shard             | fan-in from shards    |
           v                        v                       |
 +----------------+  +----------------+  +----------------+ |
 | Shard 1        |  | Shard 2        |  | Shard N        | |
 | leader + 2     |  | leader + 2     |  | leader + 2     | |
 | replicas, 3 AZ |  | replicas, 3 AZ |  | replicas, 3 AZ | |
 +--------+-------+  +----------------+  +----------------+ |
          |                                                 |
          v                                                 |
 +----------------+    +--------------------------------+   |
 | Queue metadata |    | Control plane: shard placement, |<--+
 | (consensus)    |    | splitting, DLQ redrive, metrics |
 +----------------+    +--------------------------------+
```

**You:** **Send path:** the front end looks up the queue's shard list from a cached copy of the metadata and picks a shard, randomly or round-robin. The shard leader appends to its log, replicates to two followers, waits for a majority, adds the message to the ready set, and the front end returns the message ID.

**You:** **Receive path:** the front end asks one or more shards for up to 10 ready messages. Each shard pops them from its ready set, sets `visibleAt = now + timeout`, increments `receiveCount`, logs that change, and puts them in the in-flight heap. **Delete** goes straight to the shard named in the receipt handle and removes the message, writing a tombstone to the log.

**Interviewer:** With 50 shards, does a receive query all 50?

**You:** Not for a short poll. It samples a few shards and returns what it finds, which is why a short poll on a nearly empty queue can come back empty even though messages exist. SQS's documentation describes exactly this behavior for short polling. A long poll is different: the front end registers a waiter on all of the queue's shards, and the first shard with a message wakes it. That's why long polling is both cheaper and more complete, and why I'd make it the recommended default.

> **Coach:** Explaining why short polls can return empty when the queue isn't empty is a nice concrete detail. It shows the sharding choice has visible consequences for the API.

## Deep dive: Visibility timeout and dead-letter queues

**Interviewer:** Walk me through what happens when a consumer dies holding a message.

**You:** The message is in the shard's in-flight heap with `visibleAt = receivedAt + 30 s`. The shard runs a timer loop: every 100 ms or so it pops everything at the top of the heap whose `visibleAt` has passed and moves it back to the ready set. There's no table scan, so it's O(log n) per message. The next receive delivers it again, with a new receipt handle and `receiveCount` incremented.

**You:** If the dead consumer comes back and tries to delete with its old handle, the shard compares the receive attempt in the handle with the current one, sees it's stale, and rejects or ignores it, so it can't delete a message someone else is now processing. A consumer doing long work calls `ChangeMessageVisibility` periodically to extend the timeout, like a heartbeat, up to a maximum of 12 hours.

**Interviewer:** Where does the dead-letter queue fit?

**You:** On receive, the shard checks `receiveCount`. If it's about to exceed `maxReceiveCount`, say 5, instead of delivering the message the shard moves it to the DLQ: a send to the DLQ queue followed by a delete from the source. Those two steps cross shards, so they're not atomic. If we crash between them, the message ends up in both places, which is a duplicate, never a loss. That's consistent with at-least-once. The DLQ is a normal queue with longer retention; operators inspect it and can redrive messages back to the source once the bug is fixed.

**Interviewer:** How should the visibility timeout be chosen?

**You:** At least the p99 processing time plus a margin, typically about 6× the average. Too short and slow-but-healthy consumers cause duplicate processing; too long and a crash delays retries by that much. That's a customer setting, but we expose `ApproximateAgeOfOldestMessage` and receive counts so they can see when it's wrong.

## Deep dive: Ordering, deduplication and exactly-once

**Interviewer:** Now FIFO. How do you give strict ordering without killing throughput?

**You:** By making ordering per **message group**, not per queue. The producer sets `groupId`, say an order ID. Messages with the same group ID hash to the same shard and are appended in order. On receive, the shard hands out messages from a group only if that group has nothing in flight. So group A's second message isn't delivered until its first is deleted or times out, while groups B, C and D proceed in parallel on other consumers. Throughput scales with the number of active groups. A queue with one group is strictly serial, which is the honest cost of total order. As a reference point, SQS documents FIFO throughput limits per queue that are much lower than standard queues for exactly this reason, with a high-throughput mode that scales by partitioning on group ID.

**You:** **Deduplication on send:** each FIFO message carries a `dedupId`, either explicit or a SHA-256 of the body. The shard that owns the group keeps a map of `dedupId -> messageId` for a 5-minute window, persisted in its log. A retried send with the same `dedupId` within the window returns the original message ID without enqueuing again. That covers the common case of a producer timing out and retrying a send that actually succeeded.

**Interviewer:** So FIFO is exactly-once?

**You:** Exactly-once *enqueue* within the dedup window, and a message isn't redelivered while it's legitimately in flight. But end-to-end exactly-once processing is impossible with a remote consumer: if a consumer writes to its database and then crashes before calling delete, the message will be delivered again after the timeout, and nothing in the queue can know the side effect happened. So the guarantee I'd sell is "at-least-once delivery plus tools to make processing idempotent". Consumers make processing idempotent with a processed-message table keyed by message ID, written in the same transaction as the side effect, or by making the operation naturally idempotent, like "set status to shipped" rather than "increment count".

**Interviewer:** What about duplicates in standard queues?

**You:** They happen rarely, for example if a shard leader fails over after delivering but before the in-flight state replicated. We don't dedupe there, because doing it at 100k messages a second per queue would cost a global lookup on every send. That's exactly the trade standard queues make: throughput in exchange for occasional duplicates and loose order.

> **Coach:** Saying plainly that end-to-end exactly-once is impossible, and then offering idempotent consumers, is what the interviewer is grading here. Claiming the queue alone guarantees exactly-once is a red flag.

## Bottlenecks and trade-offs

**Interviewer:** What happens when consumers fall behind?

**You:** In a pull model, backpressure is natural: consumers take only what they can process, and the backlog grows in the queue, which is the queue doing its job. The risks are elsewhere:

- **Backlog growth:** shards hold messages on disk, not just in memory, so a 14-day backlog is fine. We publish queue depth and age of the oldest message so customers can autoscale consumers on them.
- **Producer floods:** per-queue and per-account send rate limits return throttling errors, and the SDK retries with exponential backoff and jitter. That's the backpressure signal to producers, and it protects other tenants.
- **Hot queues:** when a queue's shards run hot, the control plane adds shards. For standard queues that's easy: new sends spread over more shards, and old shards drain. For FIFO, new shards only get new groups, so existing groups keep their order.
- **Shard leader failure:** a follower in another AZ takes over in seconds via leader election. Acknowledged sends are on two of three replicas, so nothing is lost. In-flight state might be slightly stale, causing a few early redeliveries, which at-least-once allows.
- **Monitoring:** send and receive latency, throttling rate, replication lag, shard CPU and disk, and DLQ inflow per queue. A rising DLQ inflow is the best early signal of a consumer bug.

**You:** The trade-offs: per-message replication to three AZs for durability, which costs some latency; loose ordering and rare duplicates in standard queues for unlimited scale; per-group serialization in FIFO for strict ordering.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: stateless front ends over many replicated shards, each with a log plus in-memory ready and in-flight indexes, so receive and visibility expiry are cheap. Standard queues spread messages over shards for scale; FIFO queues hash message groups to shards and serialize per group, with a 5-minute dedup window, and poison messages move to a DLQ after N receives. With more time I'd add large-payload support by storing bodies over 256 KB in object storage and queuing a pointer. I'd add delay queues and per-message timers, which reuse the in-flight heap. And I'd add automatic consumer scaling hooks driven by queue age.

**Interviewer:** Good, let's stop.

## Cheat sheet

- **Core idea:** receive hides, delete removes; a visibility timeout turns a crash into a redelivery, not a loss.
- **Storage:** sharded, 3-AZ replicated logs with in-memory ready sets and an in-flight min-heap keyed by `visibleAt`.
- **Numbers:** 256 KB messages, 4-day default and 14-day max retention, batches of 10, 20 s long poll, 5-minute FIFO dedup window.
- **Receipt handles:** new on every receive, so a stale consumer can't delete someone else's delivery.
- **FIFO:** order per message group, one in-flight batch per group; throughput scales with the number of groups.
- **Exactly-once:** impossible end to end; offer dedup on send plus idempotent consumers.
- **Trap:** a database table polled with "find next visible row" for every receive, or claiming exactly-once delivery.
