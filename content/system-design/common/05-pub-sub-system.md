---
title: Design a Pub/Sub System (Kafka)
summary: Build a durable, partitioned message log that takes a million messages a second, keeps per-key order, and lets many consumer groups read at their own pace.
level: Medium
topics: [Message queues, Partitioning, Replication, Consumer groups, Delivery guarantees]
---

## Clarify requirements

**Interviewer:** Design a pub/sub system like Kafka. Producers publish to topics; consumers subscribe.

**You:** OK. First, is this a log, where messages are kept for a retention period and several independent consumers can each read everything and even replay, or a queue, where a message disappears once one consumer has handled it?

**Interviewer:** A log, like Kafka. Several teams consume the same topic independently, and they want to replay after a bug.

**You:** That changes the storage model completely, so I'm glad to settle it. Next, ordering. Do consumers need global order across a topic, or order per key, like all events for one order ID in sequence?

**Interviewer:** Per key is enough.

**You:** What delivery guarantee do consumers expect? At-most-once, at-least-once, or exactly-once?

**Interviewer:** At-least-once by default. Some teams want exactly-once for pipelines that read a topic and write another.

**You:** Scale and retention?

**Interviewer:** About 1 million messages a second at peak, average 1 KB, max 1 MB. Retention is 7 days by default. Thousands of topics.

**You:** Last one: when we tell a producer "written", can that message ever be lost? And what end-to-end latency is acceptable?

**Interviewer:** Acknowledged messages must survive a broker failure. Latency of tens of milliseconds is fine; throughput matters more.

**You:** So here's my summary.

- **Functional:** create topics with N partitions; publish with an optional key; messages with the same key stay in order; consumer groups share a topic's partitions, each group reading independently with its own offsets; replay from any retained offset; 7-day time or size retention, plus compacted topics that keep the latest value per key.
- **Non-functional:** 1M msgs/sec peak, about 1 GB/s in; acknowledged writes survive a broker loss; at-least-once by default and exactly-once available; tens of milliseconds end to end; the cluster tolerates broker failure without losing availability.

**Interviewer:** Good.

> **Coach:** "Log or queue?" is the most important clarifying question here. A log with consumer-owned offsets is why Kafka can serve many consumer groups cheaply; a queue design would need per-message acknowledgment state instead.

## Estimate scale

**You:** Let me size storage and network.

| Quantity | Working | Result |
|----------|---------|--------|
| Ingress (peak) | 1M × 1 KB | ~1 GB/s |
| Ingress (average) | assume ~30% of peak | ~300 MB/s |
| 7-day retention | 300 MB/s × 604,800 s | ~180 TB raw |
| Replicated | × 3 | ~550 TB |
| Brokers by disk | 12 TB usable each, ~60% full | ~75 brokers |
| Disk writes per broker at peak | 3 GB/s ÷ 75 | ~40 MB/s |
| Egress | 3 consumer groups avg per topic | ~3 GB/s at peak |

**You:** The conclusion is that **disk capacity drives broker count**, not CPU. About 40 MB/s of sequential writes per broker is easy for disks. Egress is the bigger network number, because every consumer group reads every byte, so 10 Gbps NICs and serving reads from the OS page cache are what keep this cheap. Disk sizing also tells me that tiered storage, moving old segments to object storage, would cut broker count a lot. I'll come back to that.

## API design

**You:** The real protocol is binary over TCP with batching, but here's its shape.

```text
CreateTopic(name, partitions: 64, replicationFactor: 3,
            retention: "7d", cleanup: "delete" | "compact")

Produce(topic, [ { key?, value, headers } ... ],
        acks: "all", producerId, epoch, baseSequence)
  -> [ { partition, offset } ]

Fetch(topic, partition, fromOffset, maxBytes: 1MB, maxWaitMs: 500)
  -> { records: [...], highWatermark }

JoinGroup(groupId, memberId, topics) -> { assignedPartitions }
CommitOffsets(groupId, { partition: nextOffset, ... })
```

**You:** Fetch is a long poll: if there's nothing new, the broker holds the request for up to 500 ms, so idle consumers don't spin. The `producerId` and sequence fields are for idempotent produce, which I'll cover in the delivery deep dive.

## Data model

**You:** A topic is split into partitions; a partition is an append-only log stored as segment files.

```text
partition dir: orders-17/
  00000000000004200000.log        segment: records, ~1 GB or 1 hour
  00000000000004200000.index      sparse: offset -> byte position
  00000000000004200000.timeindex  timestamp -> offset
record: offset, timestamp, key, value, headers, producerId, sequence

cluster metadata (Raft quorum of 3-5 controllers):
  topics, partition -> [replicas], leader, leaderEpoch, ISR
consumer offsets: internal compacted topic, key = (group, topic, partition)
```

**You:** Why files rather than a database: every write is an append and almost every read is sequential from some offset. Plain files on XFS give sequential disk I/O and let the OS page cache serve recent data, so most consumers never touch disk. Retention is cheap: delete whole old segment files. The sparse index lets a fetch at any offset find its position with a binary search plus a short scan.

**You:** The partition for a message is `hash(key) mod partitions`, which is what gives per-key ordering. Messages without a key are batched to one partition at a time and then rotated, which balances load while keeping batches big.

## High-level design

**You:** Here's the overall shape.

```text
 producers                                         consumer group A
 (client lib: batch,                               (3 members)
  compress, pick partition)                              ^
     |                                                   | Fetch
     | Produce (to partition leader)                     |
     v                                                   |
 +-----------+     +-----------+     +-----------+       |
 | broker 1  |     | broker 2  |     | broker 3  |-------+
 | P0 leader |<--->| P0 follow |<--->| P0 follow |
 | P1 follow |     | P1 leader |     | P1 follow |  ... ~75 brokers
 +-----+-----+     +-----+-----+     +-----+-----+
       ^ followers fetch from leaders (replication)
       |
 +-----+-----------------------------+
 | controller quorum (Raft, 3-5)     |  leaders, ISR, topic config
 +-----------------------------------+
```

**You:** **Produce path:** the producer library fetches metadata to learn which broker leads each partition. It hashes the key to pick a partition, batches messages for up to about 5 ms or 64 KB, compresses the batch with LZ4 or zstd, and sends it to that partition's leader. The leader appends to its log. Followers fetch from the leader continuously, like consumers. Once all in-sync replicas have the batch, the leader advances the **high watermark** and acknowledges the producer.

**You:** **Consume path:** each member of a consumer group owns some partitions. It fetches from the leader starting at its committed offset, processes records, and periodically commits the next offset to the offsets topic. Consumers only see records below the high watermark, so they never read something that could still be lost.

**Interviewer:** Why do consumers pull instead of brokers pushing?

**You:** Pull lets each consumer go at its own speed. A slow consumer just falls behind in the log, which is retained anyway, without the broker tracking per-consumer flow control or buffering. Pull also lets consumers fetch big batches, which is where the throughput comes from. Long-poll fetches keep latency low when traffic is light.

> **Coach:** Explaining *why* this design is fast (sequential appends, page cache, batching, compression, and zero-copy `sendfile` to the network) matters more than naming Kafka. The interviewer is checking that you understand the throughput comes from the log structure.

## Deep dive: Replication and durability

**Interviewer:** How exactly do you make sure an acknowledged message survives a broker failure?

**You:** With **leader-based replication and an in-sync replica set**. Each partition has 3 replicas on brokers in different racks. One is the leader; followers fetch from it. The **ISR** is the set of replicas that are caught up, meaning they've fetched within the last, say, 30 seconds. The controller tracks it.

**You:** The producer's `acks` setting is the durability knob:

| Setting | Leader acknowledges after | Risk |
|---------|---------------------------|------|
| `acks=0` | nothing, fire-and-forget | loses data on any hiccup |
| `acks=1` | leader's own write | loss if the leader dies before followers copy |
| `acks=all` + `min.insync.replicas=2` | every ISR member has it, and ISR ≥ 2 | survives one broker loss |

**You:** For our requirement, it's `acks=all` with `min.insync.replicas=2` and replication factor 3. If the ISR shrinks to 1, the partition refuses writes rather than silently degrading to a single copy. That's a choice of consistency over availability for that partition, and it's the right default for "acknowledged means durable". Note that we don't fsync every write. Durability comes from being in the page cache of several machines in different racks, which is much faster than fsync and safe unless all racks lose power at once.

**Interviewer:** The leader for partition 17 dies. Walk me through it.

**You:**

1. The controller notices the broker's session has expired, after about 10 seconds without heartbeats.
2. It picks a new leader from the partition's ISR, increments the **leader epoch**, and writes that to the Raft-replicated metadata log.
3. Brokers and clients learn the new leader through metadata updates. Producers retry their in-flight batches to the new leader.
4. Followers truncate any records above the new leader's high watermark for the old epoch, so all replicas agree again. Those records were never acknowledged, so nothing acknowledged is lost.

**You:** The partition is unavailable for writes for roughly the detection time plus a second or so. And we disable **unclean leader election**: if every ISR member is gone, we wait for one to come back rather than promoting an out-of-date replica and silently losing acknowledged data.

**Interviewer:** Why a Raft controller quorum? Couldn't brokers coordinate among themselves?

**You:** Leader choice must be agreed by everyone, or two brokers could both think they lead partition 17 and accept conflicting writes. A Raft quorum of 3 to 5 controllers gives one ordered, durable log of metadata changes. Kafka itself moved from ZooKeeper to a built-in Raft quorum, KRaft, to remove a separate system and speed up failover with many partitions. Leader epochs then act as fencing: a deposed leader's stale epoch is rejected.

## Deep dive: Consumer groups and delivery guarantees

**Interviewer:** How do consumer groups divide work, and what happens when a member dies?

**You:** Within a group, each partition is assigned to exactly one member, which is what preserves per-key order. One broker acts as the **group coordinator** for each group, chosen by hashing the group ID onto the offsets topic. Members send heartbeats. When a member joins or misses heartbeats for about 10 seconds, the coordinator triggers a **rebalance** and reassigns partitions.

**You:** The old "stop the world" rebalance revoked every partition from every member, which stalls a big group for seconds. I'd use **cooperative sticky assignment**: only the partitions that need to move are revoked, everyone else keeps processing. A consequence of one-owner-per-partition is that **parallelism is capped by partition count**. A topic with 64 partitions can't use more than 64 consumers in one group, so we size partitions for future consumer counts, within limits, since each partition costs file handles and metadata.

**Interviewer:** Now delivery semantics. Where do duplicates come from?

**You:** Two places.

- **Producer retries:** the broker wrote the batch, but the ack was lost, so the producer resends. The fix is the **idempotent producer**: each producer gets a `producerId`, and each batch has a per-partition sequence number. The broker keeps the last 5 sequences per producer per partition and drops duplicates. That's cheap and should be always on.
- **Consumer crashes:** a consumer processes records 100–199, crashes before committing offset 200, and its replacement reprocesses them. That's inherent to at-least-once: commit after processing.

**You:** So the three guarantees are about when you commit:

- **At-most-once:** commit, then process. A crash loses messages.
- **At-least-once:** process, then commit. A crash reprocesses. This is the default, and consumers should be idempotent, for example by upserting on a business key.
- **Exactly-once for read-process-write:** the consumer uses a **transaction** that writes its output records *and* its offset commit atomically. A transaction coordinator writes commit markers into each partition, and downstream consumers with `isolation=read_committed` skip aborted records.

**Interviewer:** Is that truly exactly-once?

**You:** Only within the system. If the consumer's side effect is an email or a payment API call, our transaction can't roll that back. For external effects, you still need idempotency keys at the destination. I'd say that clearly so no team assumes otherwise.

> **Coach:** "Exactly-once only covers writes back into the log" is the precise answer interviewers want. Claiming end-to-end exactly-once delivery to arbitrary systems is a red flag.

## Bottlenecks and trade-offs

**You:** Where it strains:

- **Hot partitions:** one key with huge volume, like a single tenant, overloads one partition, and we can't split it without breaking per-key order. Options are a better key (tenant plus sub-key) where order isn't needed across the whole tenant, or a dedicated topic.
- **Slow or lagging consumers:** reading old data falls out of the page cache and hits disk, which can hurt brokers serving live traffic. Quotas per client, and tiered storage, help.
- **Disk cost:** tiered storage moves segments older than a few hours to object storage, so brokers hold only recent data. That could cut the broker count from about 75 to the number needed for throughput.
- **10× spike:** producers batch more, which helps. Brokers are network-bound first, so we'd add brokers and reassign partitions, throttling the data movement.
- **Monitoring:** under-replicated partitions, ISR shrink events, produce and fetch p99, consumer lag per group, controller failovers, disk usage. Under-replicated partitions is the alert that should page someone.

**You:** What I traded: availability of a single partition when its ISR drops below 2, for durability; per-key rather than global ordering, for parallelism; consumer-side idempotency instead of a heavier broker-side "delivered" tracking.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: topics are split into partitions, each an append-only segmented log replicated three times with an in-sync replica set, acks after all in-sync replicas, and leaders chosen by a Raft controller quorum with epochs for fencing. Consumers pull in batches, consumer groups give each partition to one member, and offsets live in a compacted topic. At-least-once is the default; idempotent producers and transactions give exactly-once within the log. Next, I'd add tiered storage to object storage, geo-replication between clusters for disaster recovery, and a schema registry so producers can't break consumers with incompatible message formats.

**Interviewer:** OK, that's time.

## Cheat sheet

- **Core idea:** a partitioned, replicated, append-only log; consumers pull and own their offsets, so many groups can read the same data cheaply.
- **Numbers:** 1M msgs/sec × 1 KB ≈ 1 GB/s; 7 days ≈ 180 TB raw, ~550 TB with 3 replicas; disk drives broker count.
- **Ordering:** per partition only; same key, same partition, same order.
- **Durability:** RF=3, `acks=all`, `min.insync.replicas=2`; no unclean leader election; leader epochs fence stale leaders.
- **Consumer groups:** one owner per partition; parallelism ≤ partition count; cooperative sticky rebalancing.
- **Semantics:** process then commit = at-least-once; idempotent producer removes retry duplicates; transactions give exactly-once read-process-write inside the log only.
- **Speed comes from:** sequential appends, page cache, batching, compression, zero-copy reads.
- **Trap:** promising end-to-end exactly-once to external systems; you still need idempotent consumers.
