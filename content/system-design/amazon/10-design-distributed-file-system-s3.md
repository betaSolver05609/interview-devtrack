---
title: Design a Distributed File System (S3)
summary: Store trillions of objects with eleven nines of durability and strong read-after-write consistency, while disks fail every day and data spans regions.
level: Hard
topics: [Blob storage, Erasure coding, Replication, Consensus, Sharding, Versioning]
---

## Clarify requirements

**Interviewer:** Let's design an object store like Amazon S3. Clients put and get objects by bucket and key.

**You:** OK. Let me check the API surface first. Is it PUT, GET, DELETE and LIST by prefix on a flat key space, with no real directories, renames or in-place appends?

**Interviewer:** Yes. Flat keys, whole-object writes. LIST by prefix with pagination.

**You:** How big can objects get, and what's the typical size?

**Interviewer:** From zero bytes up to 5 TB. Most objects are small, a median of maybe 100 KB, but most bytes are in large objects.

**You:** Then large uploads have to be multipart: no client streams 5 TB in one request and survives a network blip. What durability and availability targets?

**Interviewer:** Design for 99.999999999% durability per object per year, and 99.99% availability.

**You:** Consistency: after a successful PUT, must every subsequent GET and LIST see it, including overwrites and deletes?

**Interviewer:** What do you think?

**You:** I'd make it strongly consistent. S3 itself moved from eventual consistency on overwrites to strong read-after-write for all operations in 2020, and the reason is that clients like data lakes kept tripping over stale LISTs. It costs us a carefully designed metadata layer, but it's what users expect now.

**Interviewer:** Agreed. Strong consistency within a region.

**You:** Do we need versioning and cross-region replication?

**Interviewer:** Versioning per bucket, opt-in. Cross-region replication is opt-in per bucket and asynchronous.

**You:** Here's what I have.

- **Functional:** PUT (single and multipart), GET (with byte ranges), DELETE, LIST by prefix; optional versioning with delete markers; optional async replication to another region.
- **Non-functional:** 11 nines durability; 99.99% availability; strong read-after-write consistency in a region; scale to trillions of objects and exabytes; survive the loss of a whole data center.

**Interviewer:** That's right.

> **Coach:** Pinning down "flat keys, no rename, no append" early saves you from designing a POSIX file system by accident. Object storage is simpler precisely because objects are immutable once written.

## Estimate scale

**You:** Let me size one large region.

| Quantity | Working | Result |
|----------|---------|--------|
| Objects | assume 1 trillion | 10¹² |
| Bytes | 1T objects, but bytes skew to big ones | assume ~1 EB |
| Metadata | 1T × ~1 KB (key, size, checksums, locations) | ~1 PB |
| Requests | assume 10M / sec peak, ~70% GET | ~7M GET, ~3M PUT/DELETE/LIST |
| Disk failures | ~1M disks × ~1.5% annual failure rate | ~40 dead disks / day |

**You:** Three implications. First, metadata alone is a petabyte, so the index is itself a large distributed database, not a single master like early GFS. Second, raw storage dominates cost, so 3× replication across an exabyte is very expensive; that's the argument for erasure coding. Third, a few dozen disks die every day, so repair is a continuous background process, not an incident.

## API design

**You:** The core calls, S3-shaped:

```text
PUT    /{bucket}/{key}          body, Content-MD5     -> 200 ETag, VersionId
GET    /{bucket}/{key}          Range?, versionId?    -> 200/206 body
DELETE /{bucket}/{key}          versionId?            -> 204 (or delete marker)
GET    /{bucket}?list-type=2&prefix=logs/2026/&continuation-token=...&max-keys=1000

POST   /{bucket}/{key}?uploads                        -> uploadId
PUT    /{bucket}/{key}?partNumber=7&uploadId=...      -> ETag of part
POST   /{bucket}/{key}?uploadId=...  [parts + ETags]  -> completes object
```

**You:** Multipart allows up to 10,000 parts of 5 MB to 5 GB each, uploaded in parallel and retried individually; the object only becomes visible on `Complete`. `Content-MD5` lets the server reject a corrupted upload before acknowledging it, which is the first line of durability.

## Data model

**You:** Two layers: a metadata index and a data layer.

```text
object_index   (bucket, key, versionId desc) ->
                 { size, etag, checksum, storageClass, createdAt,
                   isDeleteMarker, chunks: [ { extentId, offset, len } ] }

extent_map     extentId -> { ecScheme: "9+6",
                 fragments: [ { node, disk, az, checksum } x 15 ] }
```

**You:** The index is range-partitioned by `(bucket, key)`, not hash-partitioned, because LIST by prefix has to be an ordered scan. Partitions split automatically when they get large or hot. Each partition is replicated across three availability zones with a consensus protocol like Paxos or Raft, so it's strongly consistent and survives an AZ loss.

**You:** Data lives on storage nodes as **extents**, large append-only units of, say, 64 MB. Small objects are packed into extents together and large objects span many; the extent is the unit we erasure-code and repair. That indirection matters: erasure-coding a 4 KB object directly into 15 fragments would be absurd.

## High-level design

**You:** Here's the overall shape.

```text
 clients
    |
    v
 +----------------------+
 | Front end (stateless)|  auth, routing, checksums, multipart assembly
 +----+------------+----+
      |            |
      | metadata   | bytes
      v            v
 +-----------+   +------------------------------------------+
 | Index     |   | Storage nodes (extents, EC fragments)    |
 | partitions|   |   AZ-a        AZ-b        AZ-c           |
 | (Raft x3) |   |  [n][n][n]   [n][n][n]   [n][n][n]       |
 +-----+-----+   +-------------------+----------------------+
       |                             ^
       v                             | rebuild, scrub
 +-----------+   +-----------+   +---+-------------+
 | Change    |-->| Replicator|   | Repair / scrub  |
 | log       |   | (to other |   | workers         |
 +-----------+   |  regions) |   +-----------------+
                 +-----------+
```

**You:** **Write path:** the front end authenticates the request, streams the body while computing a checksum, and asks a placement service for an open extent. It writes the bytes, erasure-coded into fragments across nodes in three AZs, and waits until enough fragments are durable on disk. Only then does it commit a new index entry `(bucket, key, versionId) -> chunks` through the partition's consensus group. The commit is the moment the object exists. Then it returns 200.

**You:** **Read path:** the front end reads the latest version from the index partition's leader, gets the extent locations, and reads the data fragments it needs. In the normal case that's the 9 systematic fragments, which hold the original bytes unencoded, so there's no decoding cost. If a node is slow or down, it reads parity fragments instead and decodes.

**Interviewer:** What happens if the front end crashes after writing the data but before committing the index?

**You:** Then the bytes are orphaned: nothing points to them, the client never got a 200, and it retries. A background garbage collector finds extent ranges with no index reference older than some grace period, like a day, and reclaims them. The order "data durable first, then index" means we can leak space but never return a pointer to missing data.

> **Coach:** "Write data, then commit metadata; garbage-collect orphans" is the pattern interviewers look for in any blob store. The reverse order can produce a visible object with no bytes, which is the one failure that's unacceptable.

## Deep dive: Durability and erasure coding

**Interviewer:** Eleven nines. How do you actually get there?

**You:** By combining redundancy, fast repair and checks against silent corruption. Let me start with the redundancy choice.

| Scheme | Storage overhead | Survives | Cost |
|--------|------------------|----------|------|
| 3× replication | 3.0× | 2 lost copies | Simple, fast reads, very expensive at EB scale |
| Reed-Solomon 6+3, 3 per AZ | 1.5× | any 3 fragments, an AZ with no margin | Cheap, but an AZ loss leaves zero slack |
| Reed-Solomon 9+6, 5 per AZ | 1.67× | any 6 fragments; an AZ loss plus 1 more | Good balance, more CPU and fan-out |

**You:** I'd use something like 9+6 for durable storage, with five fragments in each of three AZs. Any 9 of the 15 rebuild the data, so losing an entire AZ (5 fragments) still leaves one fragment of slack. Compared with 3× replication across AZs, that's about 45% less raw disk, which at an exabyte is a very large number. For hot, tiny objects, the first write can go to a replicated buffer and get packed into erasure-coded extents later, so small PUTs stay fast.

**Interviewer:** Show me the durability math.

**You:** A rough version. With ~1.5% annual disk failure and repair finishing within about an hour, the chance that a given fragment's disk fails during a one-hour repair window is around 1.5% ÷ 8,760, roughly 2 × 10⁻⁶. Losing data needs 7 of 15 fragments to fail before repair finishes, and that probability is vanishingly small, far beyond 11 nines. So independent disk failures are not what threatens durability. The real threats are:

- **Correlated failures:** a rack's power, a bad batch of disks, a whole AZ. Placement spreads fragments across AZs, racks and disk batches.
- **Slow repair:** durability falls fast if repair takes days. Repair is parallel: a dead 20 TB disk's fragments are rebuilt by hundreds of nodes each doing a little, so it finishes in under an hour, not a day.
- **Silent corruption:** bit rot or a firmware bug. Every fragment carries a checksum verified on every read, and scrubbers re-read all data on a cycle of a few weeks.
- **Software bugs and operator error:** arguably the biggest risk. Changes roll out one AZ at a time, and deletes are delayed so a bad deployment can be reversed.

**You:** AWS has published that S3 is designed for 11 nines and that it uses formal methods on its storage node software, ShardStore, which tells you they consider bugs a durability risk on par with hardware.

**Interviewer:** What if a whole AZ goes dark for a day?

**You:** Reads still work from the other two AZs: 10 fragments remain, and we need 9. New writes go to extents placed only in the two healthy AZs with a temporary scheme, and get re-encoded across three AZs when the third returns. I wouldn't start rebuilding an entire AZ's worth of data immediately; that's petabytes of network traffic for something that's probably coming back. Repair priority goes to extents that have lost more than the AZ's fragments.

> **Coach:** The strong move here is saying that independent disk failures are not the threat and naming what is: correlation, repair speed, corruption and bugs. That's what separates a memorized "use erasure coding" from understanding durability.

## Deep dive: Consistency and versioning

**Interviewer:** How do you make LIST and GET strongly consistent when there are thousands of front ends?

**You:** All consistency lives in the index. Each key belongs to exactly one partition, and each partition is a consensus group with a leader. A PUT commits through the leader, which assigns a monotonically increasing sequence number. A GET or LIST goes to the leader too, or to a follower that has proved it's caught up to the leader's latest commit index. Because commit and read go through the same ordered log, a read that starts after a write's 200 always sees it.

**Interviewer:** Doesn't sending every read to a leader cap your read throughput?

**You:** It would, so front ends cache metadata, and that's where the subtlety is: a cache can serve stale entries. The fix is to validate cheaply. The front end keeps a cache of `key -> (entry, sequence number)` and, on each read, asks the partition a tiny question: "what's the latest sequence for this key?" If it matches, the cached entry is served. AWS's public description of S3's strong consistency talks about a similar idea: a replicated "witness" that tracks the latest write per object so caches can be checked without a full lookup. For reads per partition beyond what one leader can answer, we split the partition, which is the same mechanism that gives S3 its published per-prefix rates of thousands of requests per second that scale as prefixes split.

**You:** **Concurrent writers:** two clients PUT the same key at once. Both data writes succeed; both index commits succeed in some order; the later commit wins. Last writer wins, decided by the partition's log order, not by client clocks. There's no locking, because whole-object PUTs never partially overwrite each other.

**You:** **Versioning:** with versioning on, every PUT appends a new `versionId` under the key instead of replacing it. Version IDs sort newest-first, so "get latest" is reading the first row. A DELETE without a version ID writes a **delete marker** as the newest version, so GET returns 404 but older versions remain retrievable. A DELETE with a specific version ID removes that version permanently. Lifecycle rules can expire old versions after N days. With versioning off, an overwrite replaces the entry and the old extent ranges are handed to garbage collection.

**Interviewer:** How does LIST stay fast over a billion keys in one bucket?

**You:** It's a range scan on one or a few partitions starting at the prefix, returning 1,000 keys and an opaque continuation token encoding the last key returned. With versioning, the scan skips non-latest versions and keys whose latest version is a delete marker. Since partitions are ordered by key, a LIST never touches partitions outside the prefix's range.

## Deep dive: Cross-region replication

**Interviewer:** Last piece: replicating a bucket to another region.

**You:** It's asynchronous, driven by the index's change log. Each committed index mutation is appended to a durable, per-partition change stream. Replicator workers consume it, read the object's bytes, and PUT them into the destination bucket with the same version ID and metadata, preserving per-key order. Deletes replicate as delete markers if configured.

**You:** Since it's asynchronous, the destination lags, typically seconds to minutes. That's a real RPO: if the source region is lost, recent writes might be gone. AWS sells a replication time control option with a published target of 99.99% of objects replicated within 15 minutes, which tells you what's realistic. If someone needs zero RPO across regions, the honest answer is a synchronous cross-region commit, which adds tens of milliseconds to every PUT. That should be a different storage class, not the default.

**Interviewer:** What about two-way replication with writes in both regions?

**You:** Then the same key can be written in both. With versioning on, both versions are kept and the newest by timestamp becomes "latest" in both regions, so no data is lost, only the ordering is decided by clock. Replicated writes are tagged with their origin so they aren't replicated back in a loop.

## Bottlenecks and trade-offs

**You:** Where it strains:

- **Hot prefixes:** a workload writing `logs/2026-12-13/...` hits one index partition. Partitions split on load, but splitting takes minutes, so we also rate-limit per partition with 503 Slow Down responses and document that clients should spread keys and use exponential backoff.
- **Repair storms:** a rack failure creates many rebuild jobs at once. Repair traffic is throttled and prioritized by how many fragments an extent has lost, so it never starves customer traffic.
- **Metadata partition loss:** each partition is a 3-AZ consensus group, so it survives one AZ. Losing the majority stops writes to that key range but never loses committed data.
- **Garbage collection bugs:** deleting data that's still referenced is the worst bug possible, so GC uses delayed deletes and cross-checks the index before reclaiming.
- **Monitoring:** durability metrics (extents below full redundancy, repair queue age, scrub coverage), p99 latency per operation, 503 rate per partition, and replication lag per bucket.

**You:** The trade-offs: erasure coding's CPU and fan-out for half the disk cost of replication; strong consistency through partition leaders, at the cost of a more complex metadata layer; asynchronous cross-region replication, which accepts a nonzero RPO to keep PUT latency low.

## Wrap-up

**Interviewer:** What would you add with more time?

**You:** To recap: a stateless front end over a range-partitioned, consensus-replicated metadata index, and storage nodes holding 9+6 erasure-coded extents spread across three AZs. Data is written durably before metadata is committed, durability comes from fast parallel repair, checksums and scrubbing, and cross-region copies come from an async change stream. With more time I'd add storage tiers, moving cold objects to denser, cheaper media with wider erasure codes. I'd add object lock for compliance, where versions can't be deleted until a retention date. And I'd add event notifications off the same change log.

**Interviewer:** Good, that's time.

> **Coach:** Every extension here reuses something already in the design: the change log, the version list, the extent layer. That's a sign the design's foundations are sound.

## Cheat sheet

- **Core idea:** a consensus-replicated, range-partitioned metadata index pointing at erasure-coded extents on storage nodes across 3 AZs.
- **Numbers:** 1T objects, ~1 PB of metadata; ~40 disks die per day per million; 9+6 RS costs 1.67× and survives an AZ plus one more failure.
- **Write order:** data durable first, then index commit; orphaned data is garbage-collected, never the reverse.
- **Durability:** threats are correlation, slow repair, bit rot and bugs, not independent disk failures; repair in parallel, checksum everything, scrub.
- **Consistency:** every key belongs to one ordered partition log; reads validate cached entries against the latest sequence number.
- **Versioning:** append versions newest-first; DELETE writes a delete marker.
- **Trap:** a single-master metadata server, or erasure-coding tiny objects one by one instead of packing them into extents.
