---
title: Design an Event Tracking / Analytics System
summary: Collect millions of user-action events per second from apps, keep them clean as schemas change, and serve both real-time dashboards and accurate batch analytics.
level: Medium
topics: [Stream processing, Message queues, OLAP, Schema evolution, Data quality]
---

## Clarify requirements

**Interviewer:** Design a system that tracks user actions, like clicks, views and shares, for product analytics.

**You:** Who are the consumers? Product teams looking at dashboards and running ad hoc queries, or also systems like experimentation or alerting that need data quickly?

**Interviewer:** Both. Product teams want dashboards and SQL over months of history. Engineering wants to see a metric drop within minutes of a bad release. A/B experiment results are computed daily.

**You:** That's two freshness tiers: minutes for monitoring, and accurate daily numbers for experiments. Which matters more when they disagree?

**Interviewer:** The daily numbers are the record. Real-time can be approximate.

**You:** What's the volume, and from which platforms?

**Interviewer:** iOS, Android and web. About 1 million events a second on average, peaking around 3 million.

**You:** How do schemas get defined? Can any engineer start logging a new event with any fields, or is there a review?

**Interviewer:** Hundreds of teams add events. You decide how to keep it from becoming a mess.

**You:** Is dropping some events acceptable? For example, sampling high-volume impression events, or losing events when a phone is offline for a week?

**Interviewer:** Sampling is fine if it's explicit. Losing data silently is not. Offline events should arrive late rather than never, within reason.

**You:** Let me summarize.

- **Functional:** client SDKs log typed events; ingest; real-time dashboards for recent data; SQL over full history; daily aggregates for experiments; schemas owned and versioned.
- **Non-functional:** 1M events/sec average, 3M peak; real-time lag under ~1 minute; no silent loss, with counts of dropped or invalid events; late events up to ~7 days old are still counted in batch; raw data retained for 90 days and aggregates for years.

**Interviewer:** Good.

> **Coach:** Asking "which number wins when they disagree?" settles the real-time versus batch debate before it starts. It tells you batch is the source of truth and real-time is a fast approximation.

## Estimate scale

**You:** Let me size the data.

| Quantity | Working | Result |
|----------|---------|--------|
| Events/day | 1M/sec × 86,400 | ~86B |
| Raw bytes | 86B × ~300 bytes (Protobuf) | ~26 TB/day |
| Columnar, compressed | ~5–8× compression | ~4 TB/day |
| 90-day raw retention | 4 TB × 90 | ~360 TB, ~1 PB with replicas |
| Ingest bandwidth at peak | 3M × 300 bytes | ~900 MB/sec |

**You:** At 900 MB/sec peak, Kafka is comfortable with a few hundred partitions over tens of brokers. A petabyte of history means a data lake on object storage with a query engine over it, not a single database. And at 86 billion events a day, any per-event state we keep in stream processing, like a dedupe set, has to be bounded carefully.

## API design

**You:** One ingestion endpoint and one query endpoint.

```text
POST /v1/events              (gzip, Protobuf; SDK sends batches)
  { "batchId": "b_7f..", "sentTs": 1765612800500,
    "events": [ { "eventId": "e_01J..", "name": "feed_post_click",
                  "schemaVersion": 4, "clientTs": 1765612790123,
                  "deviceId": "d_9", "userId": "u_4"?, "sessionId": "s_2",
                  "sampleRate": 1.0, "props": { ... } } ] }
  202 -> { "accepted": 48, "rejected": 2 }

POST /v1/query
  { "metric": "count", "event": "feed_post_click", "groupBy": ["country"],
    "filters": { "appVersion": "412.0" }, "range": "last_1h" }
```

**You:** `eventId` is generated on the device, and it's the dedupe key for retries. `sentTs` lets the server correct the device's clock, which I'll come back to. `sampleRate` is recorded on every event so queries can scale sampled counts back up.

## Data model

**You:** The event envelope is fixed; the `props` are typed per event and come from the schema registry.

```text
envelope:   event_id, name, schema_version, device_id, user_id, session_id,
            client_ts, server_ts, corrected_ts, platform, app_version,
            country, sample_rate
props:      typed fields from registry, e.g. post_id int64, surface enum

storage:
  Kafka      topic per event family, partitioned by device_id
  lake       Parquet/Iceberg, partitioned by (event_date, event_name)
  real-time  Druid or Pinot, 1-minute rollups, last 48 hours
```

**You:** Kafka is partitioned by `device_id`, so all of a device's events land in order on one partition, which makes sessionization in the stream processor straightforward. The lake is partitioned by event date and name, since nearly every query says "event X between these dates". Real-time is a separate rollup store because dashboards need sub-second slice-and-dice over recent data, which an object-store lake can't give.

## High-level design

**You:** Here's the overall shape.

```text
 apps (SDK: batch, persist, retry)
      |  HTTPS batches
      v
 +-------------+   validate    +-----------------+
 | Collectors  |-------------->| Schema registry |
 | (stateless) |               +-----------------+
 +------+------+
        | valid            | invalid
        v                  v
 +-------------+      +-----------+
 | Kafka (raw) |      | DLQ topic |
 +--+-------+--+      +-----------+
    |       |
    v       v
 +------+  +-------------------+     +--------------------+
 |Flink |  | Lake writer       |---->| Lake (Iceberg)     |
 +--+---+  | (hourly files)    |     +---------+----------+
    |      +-------------------+               | Spark daily jobs
    v                                          v
 +------------------+                  +--------------------+
 | Druid/Pinot      |<- dashboards     | Warehouse tables   |<- SQL
 | (last 48 h)      |                  | (Presto/Trino)     |
 +------------------+                  +--------------------+
```

**You:** **Ingest path:** the SDK batches events, sends them to a collector, and only deletes its local copy after a 202. The collector validates each event against the registry, stamps `server_ts`, routes valid events to Kafka and invalid ones to a dead-letter topic, and responds only after Kafka acks the write.

**You:** **Two consumers read the same raw topic.** Flink deduplicates, enriches with geography and corrected timestamps, computes one-minute rollups and loads them into Druid or Pinot for dashboards. Separately, a lake writer lands every event as Parquet files in Iceberg tables. Daily Spark jobs build deduplicated, sessionized warehouse tables and experiment metrics from the lake.

**Interviewer:** Why not do everything in the stream and skip the batch layer?

**You:** Two reasons. Late data: a phone that was offline for three days sends yesterday's events today, and a streaming job that has already emitted yesterday's numbers would have to keep that window open for days. And reprocessing: when someone finds a bug in a metric definition, we need to recompute 90 days, which is a batch job over the lake either way. So I'd keep one ingest stream, but let the lake be the source of truth and the streaming output be the fast view.

> **Coach:** This is the real-time versus batch question in its honest form. Name the specific things streaming handles badly, late data and backfills, rather than reciting "Lambda architecture".

## Deep dive: Schema evolution and data quality

**Interviewer:** Hundreds of teams logging events. How do you stop it becoming garbage?

**You:** Make schemas code. Each event is defined in a Protobuf (or Thrift) file in a central repo, with an owner, a description and a privacy tag on every field. The registry is built from that repo. The SDK generates typed logging functions from it, so a typo in an event name is a compile error, not a silent new event.

**You:** Compatibility rules are checked in CI:

| Change | Allowed? | Why |
|--------|----------|-----|
| Add an optional field | Yes | Old readers ignore it; new readers see a default |
| Remove a field | Deprecate only | Old app versions keep sending it for months |
| Change a field's type | No | Breaks every downstream query; add a new field instead |
| Reuse a field number | Never | Old clients' data would decode as the wrong field |
| Change meaning | New event name | Otherwise historical data silently means two things |

**Interviewer:** Old app versions keep sending old schemas for months. How does that work in storage?

**You:** That's why each event carries `schema_version`. The collector validates against that exact version. The lake table's schema is the union of all versions, with new columns nullable, which Iceberg supports natively through schema evolution. Queries over a column added in version 4 just see nulls for earlier versions, which is correct.

**You:** Validation at the collector catches structural errors: unknown event name, wrong types, required envelope fields missing. Those go to the dead-letter topic with the reason, and we count them per event and app version. Semantic errors, like a click event logged twice per tap after a release, need monitoring rather than validation. A data-quality job compares each event's hourly volume per app version against the previous version's, and alerts the owning team when a new version's ratio is off by more than, say, 30%.

> **Coach:** Separating structural validation (reject at the door) from semantic quality (monitor and alert the owner) shows you know validation alone doesn't keep data clean.

## Deep dive: Duplicates, clocks and late data

**Interviewer:** The SDK retries. How do you avoid double counting?

**You:** Retries create exact duplicates with the same `eventId`. In Flink, I'd dedupe with keyed state over a one-hour window, since nearly all retries happen within minutes. Keeping every ID for a full day would be 86B IDs, over a terabyte of state; one hour is about 3.6B IDs at ~20 bytes, roughly 70 GB spread across the cluster in RocksDB, which is manageable. Duplicates that arrive later than an hour are rare, and the daily batch job dedupes exactly with a `GROUP BY event_id` over the day. Streaming is near-exact and batch is exact, matching what we agreed.

**Interviewer:** Phone clocks are wrong. How do you trust timestamps?

**You:** Each batch has `sentTs` from the device clock, and the collector records `server_ts` on receipt. The difference is the device's clock offset plus network time, which is usually well under a second. So `corrected_ts = client_ts + (server_ts - sentTs)`. That fixes a phone set an hour wrong without trusting its absolute time. If the correction is implausibly large, more than a day, we flag the event rather than guess.

**Interviewer:** And events that arrive three days late?

**You:** In streaming, Flink uses event-time windows with a watermark about 5 minutes behind. Events later than that skip the real-time rollups but are still counted in a "late" metric. They always land in the lake, in the partition for their event date. The lake writer records which date partitions changed, and the daily jobs recompute any day touched in the last 7 days. Experiment metrics for a day are marked final after that 7-day window closes.

## Deep dive: The client SDK

**Interviewer:** Briefly: what does the SDK need to do well?

**You:** It has to avoid losing data and stay cheap on the device.

- **Batching:** flush every 30 seconds or 50 events, whichever comes first, and on app backgrounding. One request per batch saves radio wake-ups and battery.
- **Durability:** events are written to an on-device queue (SQLite) before sending, capped at about 5 MB. If the cap is hit, the oldest low-priority events are dropped first, and the next batch reports how many were dropped, so loss is counted, not silent.
- **Backoff:** exponential with jitter. The server can return a `Retry-After` or a remote-config sample rate, so during an incident we can shed load at the source rather than at the collectors.
- **Sampling:** high-volume events like impressions are sampled on the client at a per-event rate from remote config, and the rate travels with the event.

## Bottlenecks and trade-offs

**You:** Where it strains:

- **Traffic spikes:** collectors are stateless and autoscale; Kafka buffers hours of data, so slow consumers fall behind without losing data. If Kafka itself is saturated, collectors return 503 with `Retry-After` and the SDK holds events on the device.
- **Hot partitions:** a misbehaving device spamming events lands on one partition; collectors rate-limit per device.
- **Lake small-files problem:** writing every minute would create millions of tiny Parquet files. The writer rolls hourly files per partition and a compaction job merges them.
- **Monitoring:** end-to-end lag from `client_ts` to queryable in Druid, Kafka consumer lag, DLQ rate per event, client-reported drops, and the gap between streaming and batch counts per day.

**You:** Trade-offs: streaming numbers are near-exact, not exact; we accept a 7-day finalization delay for accuracy; and strict schemas slow teams down a little in exchange for data people can trust.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: SDKs batch and persist events, stateless collectors validate them against a versioned schema registry and write to Kafka; Flink feeds a real-time rollup store for the last 48 hours, and a lake writer feeds Iceberg tables that daily jobs turn into exact, deduplicated warehouse tables. Next I'd add a self-serve event catalog with lineage so people can find the right event, PII-aware retention that deletes or hashes tagged fields automatically, and anomaly detection on top-level metrics so a bad release pages its owners within minutes.

**Interviewer:** Good.

## Cheat sheet

- **Core idea:** one ingest stream (Kafka), two outputs: a real-time rollup store for the last 48 h and a lake as the source of truth.
- **Numbers:** 1M events/sec avg, 3M peak; ~86B/day; ~26 TB/day raw, ~4 TB compressed; ~900 MB/sec peak.
- **Schemas:** Protobuf in a repo with owners and privacy tags; add-optional-only; never reuse field numbers; changed meaning means a new event.
- **Dedupe:** client `eventId`; one-hour keyed state in Flink, exact dedupe in the daily batch.
- **Time:** correct client clocks with `server_ts - sentTs`; event-time windows; late data recomputes affected days for 7 days.
- **SDK:** batch, persist on device, backoff, explicit sampling, and report drops.
- **Trap:** pretending streaming alone gives exact daily numbers; late data and backfills need batch.
