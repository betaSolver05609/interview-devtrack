---
title: Design a Pub/Sub System (Kafka)
summary: A partitioned, replicated log moving a million messages a second from producers to consumer groups, with per-key ordering, no lost acknowledged writes and exactly-once options.
level: Hard
topics: [Message queues, Partitioning, Replication, Consumer groups, Exactly-once delivery, Log compaction]
---

## Clarify requirements

**Interviewer:** Design a distributed pub/sub system, something like Kafka. Producers publish to topics, consumers subscribe.

**You:** OK. First, is this a durable log where consumers can replay from any point in the retention window, or a traditional queue where a message disappears once it's acknowledged?

**Interviewer:** A durable log. Different teams read the same topic independently, and sometimes they rewind a day to reprocess.

**You:** That makes storage the center of the design. What ordering do producers need? Total order across a topic, or per key, like all events for one user in order?

**Interviewer:** Per key is enough.

**You:** What delivery guarantee? At-least-once by default, and exactly-once for some pipelines?

**Interviewer:** Yes. At-least-once by default, exactly-once available for pipelines that read from one topic and write to another, like billing.

**You:** Scale and retention?

**Interviewer:** A million messages a second at peak, 1 KB average. Retain 7 days by default. Some topics keep only the latest value per key forever, like a table of user settings.

**You:** Latency from publish to a consumer seeing it?

**Interviewer:** p99 under 50 ms within a region.

**You:** And durability: can we lose acknowledged messages if a single machine dies?

**Interviewer:** No. If we acknowledged it, it must survive any single broker failure.

**You:** Here's the summary.

- **Functional:** create topics with N partitions; publish with an optional key; subscribe as a consumer group with each partition read by one member; replay from any offset or timestamp; retention by time, size, or key compaction; idempotent and transactional publishing.
- **Non-functional:** 1M msgs/sec (1 GB/s) in; p99 publish-to-consume under 50 ms; acknowledged writes survive any single broker failure; per-key ordering; horizontally scalable.

**Interviewer:** Correct.

> **Coach:** "Log or queue?" is the question that decides everything else. A log keeps data after it's read, which is why Kafka-style systems use offsets instead of per-message acks. Ask it first.

## Estimate scale

**You:** Let me work out bandwidth and disk.

| Quantity | Working | Result |
|----------|---------|--------|
| Ingress | 1M × 1 KB | 1 GB/s |
| Replicated writes | × 3 replicas | 3 GB/s to disk |
| Egress | assume 3 consumer groups on average | ~3 GB/s, plus 2 GB/s for followers |
| Raw per day | 1 GB/s × 86,400 | ~86 TB / day |
| 7 days, replicated | 86 TB × 7 × 3 | ~1.8 PB |

**You:** So the constraints are disk capacity and network, not CPU. If a broker has 25 Gbps NICs and about 40 TB of usable disk, then 1.8 PB needs about 45 brokers for storage alone, while throughput would need far fewer. That suggests two things: compress batches on the producer, since logs and JSON often compress 3–5×, and consider tiered storage, keeping the last day on local disk and older segments in object storage. With compression I'd plan on 30–40 brokers.

**Interviewer:** How many partitions?

**You:** Partitions are the unit of parallelism. If one partition handles about 10 MB/s comfortably and one consumer thread processes 5 MB/s, a 100 MB/s topic needs about 20 partitions for consumers to keep up. I'd size per topic like that, with room to grow, rather than one global number.

## API design

**You:** Producer, consumer and admin:

```text
Produce(topic, [ {key?, value, headers} ], acks=all, producerId, epoch, seq)
  -> [ {partition, offset} ]

Fetch(topic, partition, fromOffset, maxBytes, maxWaitMs)
  -> { records: [...], highWatermark }

CommitOffsets(groupId, generation, { (topic, partition): offset })
JoinGroup(groupId, memberId, topics) -> { generation, assignment }

CreateTopic(name, partitions, replicationFactor=3,
            retention="7d" | cleanup="compact")
```

**You:** `Fetch` is long-polling: if no data is available, the broker holds the request up to `maxWaitMs`, which gives low latency without busy polling. `producerId`, `epoch` and `seq` are for idempotence, which I'll explain in a deep dive.

## Data model

**You:** A partition is an append-only log split into segment files.

```text
/topic-7/
  00000000000000000000.log     // batches of records, ~1 GB per segment
  00000000000000000000.index   // sparse: offset -> byte position, every 4 KB
  00000000000000000000.timeindex
  00000000034821239451.log     // active segment

record batch: baseOffset, producerId, epoch, baseSeq, crc, compression,
              records[ {offsetDelta, timestampDelta, key, value, headers} ]
```

**You:** Messages live on brokers' local disks as plain files, because the access pattern is sequential appends and sequential reads, which is the fastest thing a disk does, and the OS page cache serves tail reads from memory. Metadata, meaning topics, partition leaders, in-sync replica sets and group offsets, lives in a small consensus-backed controller quorum using Raft, the approach Kafka's KRaft mode takes. Consumer group offsets are stored in an internal compacted topic, partitioned by group ID.

## High-level design

**You:** Here's the overall shape.

```text
  producers                                         consumer group A
     |  key -> hash -> partition                    (3 members)
     v                                                   ^
 +----------+   +----------+   +----------+              | Fetch(offset)
 | Broker 1 |   | Broker 2 |   | Broker 3 |   ...  (~35 brokers)
 | P0 lead  |   | P0 foll  |   | P0 foll  |              |
 | P1 foll  |   | P1 lead  |   | P1 foll  |--------------+
 | P2 foll  |   | P2 foll  |   | P2 lead  |
 +-----+----+   +-----+----+   +-----+----+
       ^              ^              ^
       |   followers fetch from leader to replicate
       |              |              |
 +-----+--------------+--------------+-----+     +------------------+
 | Controller quorum (Raft, 3-5 nodes)     |     | Group coordinator|
 | topics, leaders, ISR, epochs            |     | offsets, members |
 +-----------------------------------------+     +------------------+
```

**You:** **Publish path:** the producer client fetches metadata, hashes the key to pick a partition, and batches records per partition for up to ~5 ms or 64 KB, then compresses the batch. It sends the batch to the partition's leader, which appends it to the active segment. Followers continuously fetch from the leader and append the same bytes. With `acks=all`, the leader responds once every in-sync replica has the batch.

**You:** **Consume path:** a consumer group's members join through the group coordinator, which assigns partitions so each partition goes to exactly one member. Each member long-polls its partitions from the last committed offset, processes records and periodically commits offsets. A broker serves tail reads from page cache and can copy file bytes straight to the socket without passing through user space, which is why one broker can push gigabytes a second.

**Interviewer:** Why does each partition go to only one consumer in a group?

**You:** That's what makes per-key ordering work: one partition, one reader, processed in order. It also means a group can't have more useful consumers than partitions, which is why partition count is a capacity decision you make up front. Adding partitions later changes `hash(key) mod partitions`, so keys move and ordering across the change breaks. For keyed topics I'd over-provision partitions at creation.

> **Coach:** Tying "consumers ≤ partitions" and "adding partitions breaks key ordering" back to the hashing scheme shows you understand the mechanism, not just the vocabulary.

## Deep dive: Replication and durability

**Interviewer:** Exactly how do you guarantee an acknowledged message survives a broker failure?

**You:** Each partition has a leader and, with replication factor 3, two followers. The leader tracks the **in-sync replica set**, ISR: followers that have caught up to the leader's log end within, say, 10 seconds. A message is **committed** when every member of the ISR has it, and the leader advances the **high watermark** to that offset. Consumers only see messages below the high watermark, so they never read something that could be lost.

**You:** Two settings make it safe: `acks=all` on the producer and `min.insync.replicas=2` on the topic. If the ISR shrinks to just the leader, writes are rejected instead of being acknowledged with one copy. So an acknowledged write is always on at least two brokers, which survives any single failure.

**Interviewer:** That's not majority quorum. Why not just use Raft per partition?

**You:** It's a different trade. With majority quorum, 3 replicas tolerate 1 failure. With the ISR model, the controller, which itself uses consensus, decides membership, and the leader waits for all current ISR members, so 3 replicas can keep accepting writes down to the configured minimum. The cost is that a slow follower can delay commits until it's dropped from the ISR. In exchange, we can tolerate f failures with f+1 replicas instead of 2f+1, which matters at petabyte scale.

**Interviewer:** The leader dies. What happens?

**You:** The controller notices through a missed session heartbeat within a few seconds, picks a new leader from the ISR, bumps the **leader epoch** and publishes new metadata. Any follower that has entries beyond the new leader's log, which can happen with uncommitted writes, truncates back to the point where its log matches the new leader's, using the epoch history. Those entries were never acknowledged with `acks=all`, so truncating them is safe. Producers retry against the new leader.

**Interviewer:** And if every ISR member is dead?

**You:** Then it's a choice: wait for an ISR member to return, which keeps the partition unavailable, or elect an out-of-sync replica, which loses data. I'd default to waiting, so unclean election is off, and let a topic owner opt in for topics like metrics where availability matters more.

## Deep dive: Ordering and exactly-once

**Interviewer:** Retries can duplicate messages. How do you get exactly-once?

**You:** In three layers.

**You:** **Idempotent producer.** Each producer gets a `producerId` and tags each batch with a per-partition sequence number. The leader remembers the last five sequence numbers per producer per partition. If a retry arrives with a sequence it has already written, it acknowledges without appending again. If there's a gap, it rejects, which also preserves order when several batches are in flight. That gives exactly-once *writes* into one partition.

**You:** **Transactions.** For read-process-write pipelines, the producer can write to several partitions **and** commit consumer offsets atomically. A transaction coordinator writes the transaction state to its own log, and on commit, writes commit markers into every partition touched. Consumers with `read_committed` skip records from aborted transactions and don't read past the first open transaction. If the processor crashes mid-transaction, a new instance with the same transactional ID bumps the epoch, fencing the old instance, and the open transaction is aborted.

**You:** **Sink side.** That covers topic-to-topic. If the consumer writes to an external database, the log can't make that atomic. The consumer has to make the write idempotent, for example by storing the offset in the same database transaction as the result, or upserting by a message ID.

**Interviewer:** What does exactly-once cost?

**You:** Transactions add a coordinator round trip per transaction and the commit markers. If a pipeline commits every 100 ms, throughput is barely affected, but latency for `read_committed` consumers rises by up to the commit interval. That's why it's opt-in.

> **Coach:** Saying "exactly-once ends at the boundary of the log, so the sink must be idempotent" is the honest answer and the one that impresses. Claiming end-to-end exactly-once without it is a red flag.

## Deep dive: Retention and compaction

**Interviewer:** How do time retention and compacted topics work?

**You:** Time or size retention is cheap because data is in segments: once a closed segment's newest record is older than 7 days, the broker deletes the whole file. No per-message work.

**You:** A **compacted** topic keeps at least the latest value for every key. A background cleaner thread reads the older, closed segments, builds a map of key to latest offset, and rewrites the segments keeping only records whose offset is the latest for their key. The active segment is never compacted, so recent history is preserved, and order within a key is preserved because records are never reordered. A delete is a record with a null value, a tombstone, kept for a configurable time, about a day, so consumers catching up see the delete before it's removed.

**Interviewer:** Why would anyone want that?

**You:** It turns a topic into a replayable table. A new service can build its state, say every user's settings, by reading the compacted topic from offset zero, and the topic size grows with the number of keys, not the number of updates.

## Bottlenecks and trade-offs

**You:** Here's where it strains:

- **Hot partitions:** a single heavy key concentrates on one partition. Producers can't split a key without breaking its ordering, so for keys that don't need ordering, use no key and let the producer spread batches.
- **Consumer lag:** the main operational signal. Alert when lag in time, not offsets, exceeds a per-group threshold.
- **Rebalances:** a member joining stops the whole group under eager rebalancing. I'd use incremental cooperative rebalancing, so only partitions that move are paused.
- **Broker failure:** leadership moves within seconds; re-replicating a dead broker's 40 TB is throttled so it doesn't hurt live traffic.
- **10× spike:** brokers buffer through disk, so producers keep writing and consumers fall behind, then catch up. Per-client quotas on bytes per second stop one producer from starving others.
- **Monitoring:** under-replicated partitions (page immediately), ISR shrink rate, produce and fetch p99, controller failover count, disk usage per broker.

**You:** The trade-offs: ordering only within a partition, which buys horizontal scale; ISR waiting for all in-sync replicas, which trades some latency on slow followers for fewer replicas; and exactly-once only as an opt-in, because it costs latency.

## Wrap-up

**Interviewer:** What would you add with more time?

**You:** To recap: topics are split into partitions, each an append-only segmented log replicated to three brokers with a leader and an ISR. Producers batch, compress and hash keys to partitions; consumer groups split partitions so each is read in order by one member; a Raft controller quorum owns metadata and leader election. Idempotent producers and transactions give exactly-once within the log, and segments make time retention and key compaction cheap. Next I'd add tiered storage to push old segments to object storage, which cuts broker disk roughly by the ratio of retention to hot window. I'd add cross-region mirroring with offset translation for disaster recovery. And a schema registry so producers can't publish incompatible messages.

**Interviewer:** Good, that's time.

## Cheat sheet

- **Core idea:** a partitioned, replicated, append-only log; consumers track offsets, so data stays after being read.
- **Numbers:** 1M msgs/sec × 1 KB = 1 GB/s in, 3 GB/s replicated writes, ~86 TB/day raw, ~1.8 PB for 7 days at RF 3.
- **Ordering:** per partition only; key hashing gives per-key order; adding partitions moves keys.
- **Durability:** `acks=all` plus `min.insync.replicas=2`; consumers read only below the high watermark; leader epochs truncate uncommitted tails.
- **Exactly-once:** idempotent producer (producer ID + sequence), transactions for multi-partition writes and offset commits, idempotent sinks outside the log.
- **Retention:** delete whole segments by time or size; compaction keeps the latest value per key, with tombstones for deletes.
- **Consumer groups:** one partition per member; parallelism is capped by partition count.
- **Trap:** promising global ordering or end-to-end exactly-once without explaining the sink.
