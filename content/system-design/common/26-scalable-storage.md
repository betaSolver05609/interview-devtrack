---
title: Design a Scalable Storage System (Bigtable / S3)
summary: Store 100 billion objects with eleven nines of durability and strongly consistent reads and listings, without paying for three full copies of every byte.
level: Hard
topics: [LSM trees, Erasure coding, Replication, Sharding, Strong consistency, Blob storage]
---

## Clarify requirements

**Interviewer:** Let's design a large-scale storage system, something in the spirit of S3 or Bigtable.

**You:** Those two are quite different, so let me pin down which. Is the product an object store, where you put and get whole blobs by key, or a table store with rows, columns and range scans?

**Interviewer:** The product is an object store like S3. But the metadata layer underneath has to handle billions of keys and prefix listings, so I'd like to see how you'd build that part too, Bigtable style.

**You:** Good, so two layers: a sorted metadata index and a blob layer. What object sizes should I expect?

**Interviewer:** From a few bytes up to 5 TB. Median around 100 KB, average around 1 MB.

**You:** And total scale?

**Interviewer:** About 100 billion objects and 100 PB of logical data in one region. Peak around 200k GETs and 20k PUTs a second.

**You:** What consistency do clients get? If I PUT an object and immediately GET or LIST, must I see it?

**Interviewer:** Yes. Strong read-after-write for GET, and LIST must include it too.

**You:** That's the guarantee S3 itself moved to in 2020, and it rules out lazily updated indexes. On durability, is eleven nines the target, and should we survive losing a whole availability zone?

**Interviewer:** Eleven nines a year, and yes, a full zone outage must lose no data. Availability can dip during one.

**You:** Last one: versioning, and very large uploads?

**Interviewer:** Optional versioning per bucket. Multipart upload for large objects. Cross-region replication is out of scope.

**You:** So, to confirm:

- **Functional:** PUT, GET (including byte ranges), DELETE and LIST by prefix with pagination; multipart upload; optional versioning.
- **Non-functional:** 100B objects, 100 PB, 200k GET/s and 20k PUT/s at peak; strong read-after-write and list-after-write; eleven nines durability and survival of one lost zone; storage overhead well below 3×; GET first-byte latency in the tens of milliseconds.

**Interviewer:** That's it.

> **Coach:** Asking "object store or table store?" up front stops you designing the wrong system. It also lets you bring in the Bigtable ideas (sorted tablets, LSM trees) where they belong, in the metadata layer.

## Estimate scale

**You:** Let me size the two layers separately.

| Quantity | Working | Result |
|----------|---------|--------|
| Metadata | 100B objects × ~500 bytes | ~50 TB of index |
| Raw data with 3× replication | 100 PB × 3 | 300 PB |
| Raw data with erasure coding (9+6) | 100 PB × 15/9 | ~167 PB |
| Ingest | 20k PUT/s × 1 MB avg | ~20 GB/s, ~33 GB/s after coding |
| Egress | 200k GET/s × ~1 MB | ~200 GB/s |
| Disks (20 TB each) | 167 PB ÷ 20 TB | ~8,500 disks, before headroom |

**You:** Three conclusions. The metadata is 50 TB with hundreds of thousands of operations a second, so it has to be sharded, and it has to stay sorted because LIST is a prefix scan. The data layer is all about cost: erasure coding saves about 130 PB of raw disk compared with triple replication, which is real money. And bandwidth, about 200 GB/s out, means data must flow from many storage nodes in parallel, never through a central component.

## API design

**You:** It's the familiar S3-shaped REST API.

```text
PUT    /{bucket}/{key}                body=bytes      -> 200 { etag, versionId }
GET    /{bucket}/{key}   Range: bytes=0-1048575       -> 206 bytes
DELETE /{bucket}/{key}                                -> 204
GET    /{bucket}?prefix=logs/2026/&delimiter=/&max-keys=1000
                         &continuation-token=...      -> { keys[], commonPrefixes[],
                                                            nextToken }
POST   /{bucket}/{key}?uploads                        -> { uploadId }
PUT    /{bucket}/{key}?uploadId=..&partNumber=7       -> { etag }
POST   /{bucket}/{key}?uploadId=..  { parts[] }       -> { etag, versionId }
```

**You:** The continuation token is just the last key returned, so the next page is a range scan starting after it. Multipart parts are stored independently and only become visible on Complete, which is atomic.

## Data model

**You:** The metadata row:

```text
row key:  bucket \0 key \0 (MAX - versionTs)    <- newest version sorts first
value:    { versionId, size, etag, state: PENDING|COMMITTED|DELETED,
            extents: [ { extentId, offset, length } ], createdAt }

extent map:  extentId -> { stripe: [ (node, disk) x 15 ], sealed: bool }
```

**You:** The index lives in a sorted, range-partitioned key-value store that I'll build from LSM-tree tablets. It has to be sorted because LIST is a prefix range scan, and that rules out hash partitioning. The partition unit is a tablet, a contiguous key range of about 1 GB, that splits and merges on size and load.

**You:** Object bytes live in **extents**: large append-only containers of about 1 GB on the storage nodes. Small objects are packed into extents, so a 2 KB object doesn't become a file of its own and 100 billion objects don't become 100 billion files. Once an extent is full it's **sealed** and erasure coded.

## High-level design

**You:** Here's the overall shape.

```text
 clients
    |
    v
 +--------------------+  lookup / commit  +----------------------------+
 | Front-end fleet    |------------------>| Metadata: tablet servers   |
 | (stateless, auth,  |                   | LSM tablets, Raft x3 AZs   |
 |  chunk + stream)   |                   +-------------+--------------+
 +---------+----------+                                 |
           | bytes, in parallel                         | tablet map
           v                                            v
 +---------------------------+            +---------------------------+
 | Storage nodes (3 AZs)     |<-----------| Placement / extent manager|
 | open extents: 3 replicas  |  repair,   | (which disks, health)     |
 | sealed extents: EC 9+6    |  re-encode +---------------------------+
 +---------------------------+
```

**You:** **Write path for a PUT:**

1. The front end authenticates, then asks the extent manager for an open extent with free space, getting three replica locations in three zones.
2. It streams the bytes to all three replicas, which append them and checksum every block with CRC32C. Large objects are cut into 64 MB pieces written to different extents in parallel.
3. Once all three replicas have acknowledged durably, the front end writes the metadata row as COMMITTED through the tablet's Raft leader.
4. Only then does it return 200. **The metadata commit is the commit point**: until that row exists, the object doesn't exist.

**You:** **Read path for a GET:** the front end reads the row from the tablet leader, gets the extent locations, and reads the byte range from the storage nodes, verifying checksums as it streams. Hot metadata can be cached in the front end, but only with a version check against the leader, to keep read-after-write.

**Interviewer:** What if the front end crashes after writing the data but before the metadata commit?

**You:** Then the bytes are orphaned: they're in an extent but nothing points to them. Nothing is visible to clients, so correctness is fine. A background garbage collector compares extent contents against metadata and reclaims unreferenced ranges older than, say, 24 hours. Deletes work the same way. DELETE writes a tombstone row instantly, and space is reclaimed later by compacting extents, copying the live objects out of mostly dead extents.

**Interviewer:** And overwrites? Two clients PUT the same key at the same time.

**You:** Each PUT writes its own bytes, so the bytes never conflict. The two metadata commits are serialized by the tablet's Raft log, and the last commit wins. With versioning on, both survive as versions. Clients that need compare-and-set can send `If-Match: <etag>`, which the tablet leader checks during the commit.

> **Coach:** Saying "the metadata commit is the commit point" in one sentence is what makes the write path convincing. It shows you know which step makes the object exist, and why the half-finished cases are just garbage collection.

## Deep dive: The metadata index on LSM trees

**Interviewer:** Let's go deeper on the metadata layer. Why an LSM tree, and how does it work?

**You:** The workload is heavy on writes: every PUT and DELETE is a write, deletes are tombstones, and versions pile up. We need fast point reads for GET and ordered scans for LIST. Here are the options:

| Option | Writes | Reads | Fit |
|--------|--------|-------|-----|
| B-tree (InnoDB, Postgres) | In-place random page writes | One tree walk | Good reads, but random I/O and page splits at 50 TB scale |
| LSM tree (RocksDB, Bigtable) | Sequential appends, batched | Memtable plus a few SSTables, aided by Bloom filters | Great write throughput, sorted, cheap tombstones |
| Hash index | O(1) | O(1) point reads | No ordered scans, so LIST is impossible |

**You:** I'd use an LSM tree per tablet. Each write goes like this:

1. Append to the write-ahead log. In my design that's the tablet's Raft log, replicated to three zones.
2. Insert into the **memtable**, an in-memory sorted skip list.
3. When the memtable reaches ~64 MB, freeze it and flush it as an immutable sorted **SSTable** file, with a block index and a **Bloom filter**.
4. **Compaction** merges SSTables in the background, keeping the newest version of each key and dropping tombstones once nothing older remains below them.

**You:** A point read checks the memtable, then each level's SSTable whose key range covers the key. The Bloom filter, at about 10 bits per key, rules out ~99% of SSTables that don't hold the key without touching disk. I'd choose **leveled compaction**: each level is 10× the previous, and within a level files don't overlap, so a read touches at most one file per level. That costs more write amplification than size-tiered compaction, roughly 10–30× against ~5×, but our reads need predictable latency. A LIST is a merge of sorted iterators across the memtable and the levels, which is exactly what sorted SSTables make cheap.

**Interviewer:** Bigtable puts SSTables on GFS and has one server per tablet. You're replicating with Raft. Why?

**You:** Either works. Bigtable gets durability from the shared file system underneath, and a single tablet server serves each tablet. If that server dies, the tablet is unavailable until the master reassigns it and the new server replays the log, which usually takes seconds. I'd rather have three Raft replicas per tablet in three zones. Writes are linearizable through the leader, and a leader failure costs one election of about a second, with no log replay. It also directly answers the zone-loss requirement for metadata. The cost is three copies of the 50 TB index, which is small next to 167 PB of data.

**Interviewer:** What about a hot prefix? Say a customer writes `logs/2026-12-13/<timestamp>` at 20k PUTs a second.

**You:** That's the classic weakness of range partitioning: monotonically increasing keys all land at the end of one tablet. Splitting the tablet by load helps with random keys, but a pure append pattern keeps hitting the newest tablet. Three things help. First, the tablet splits as soon as its write rate passes a threshold, say 5k writes a second, not just on size. Second, the hot tail tablet can be split at the current key, so the next writes land on a fresh tablet that the balancer moves to an idle server. Third, as S3's own guidance does, we document per-prefix throughput limits and recommend spreading load across prefixes. I'd rather be explicit about that limit than pretend range partitioning has no hot spots.

> **Coach:** Hash partitioning would fix hot spots but break LIST. Saying out loud that you chose range partitioning for LIST and accepted hot-tail risk is the trade-off interviewers want to hear named.

## Deep dive: Durability with replication and erasure coding

**Interviewer:** Now the data layer. How do you get eleven nines without storing three copies?

**You:** With erasure coding. Reed-Solomon with *k* data fragments and *m* parity fragments can rebuild the data from any *k* of the *k+m*.

| Scheme | Overhead | Survives | Repair cost |
|--------|----------|----------|-------------|
| 3× replication | 3.0× | 2 lost copies | Copy 1 fragment |
| RS(6,3) | 1.5× | 3 lost fragments | Read 6 fragments |
| RS(10,4) | 1.4× | 4 lost fragments | Read 10 fragments |
| RS(9,6) across 3 zones | 1.67× | 6 lost, or a whole zone | Read 9 fragments |

**You:** Zone survival decides it. With RS(10,4) spread over three zones, one zone holds about 5 fragments, and losing it leaves 9, fewer than the 10 needed. So I'd use **RS(9,6)**, with 5 fragments in each zone. Lose an entire zone and 10 remain, more than the 9 needed. That's 1.67× overhead, against 3× for replication.

**You:** But erasure coding is a poor fit for the write path: encoding small writes is expensive, and every small append would touch 15 disks. So it's hybrid. **Open extents are 3× replicated**, one replica per zone, which gives fast appends and immediate zone safety. When an extent is sealed at ~1 GB, a background job encodes it into 15 fragments, verifies them, updates the extent map and frees the replicas. Data lives at 3× for minutes to hours, then at 1.67× for the rest of its life.

**Interviewer:** Where do the nines actually come from?

**You:** From the race between failure and repair. With thousands of disks, several fail every day. Durability depends on how quickly we rebuild a stripe's missing fragments before enough others fail. With 6 spare fragments per stripe, losing data needs 7 failures within one stripe inside the repair window. With fragments placed on independent disks, racks and power domains, and repair finishing within hours, the computed loss probability lands far beyond eleven nines. The real-world risks are correlated failures and silent corruption, so:

- **Placement:** no two fragments of a stripe share a disk or a rack, and each zone gets exactly 5.
- **Scrubbing:** every fragment's checksums are re-read and verified about every two weeks. Bit rot gets found and repaired before a second failure can combine with it.
- **Repair priority:** stripes are repaired most-damaged first. A stripe missing 4 fragments jumps the queue ahead of one missing 1.

**Interviewer:** A rack loses power: 40 disks go dark at once. Do you start rebuilding 800 TB?

**You:** Not immediately. A powered-off rack usually comes back within minutes, and rebuilding 800 TB would flood the network for nothing. Every stripe still has at least 14 of its 15 fragments, so nothing is at risk. I'd wait about 15 minutes before declaring the disks lost, then start repair with throttled bandwidth, while any stripe that drops to dangerously few fragments is repaired at once. Meanwhile, reads of affected objects are served in degraded mode: read any 9 surviving fragments and decode on the fly, which costs extra latency but stays correct.

> **Coach:** The hybrid "replicate while open, erasure-code when sealed" answer is the one to remember. It shows you understand that erasure coding is cheap for storage but costly for writes, and that you place fragments to survive the failure domain the requirements named.

## Bottlenecks and trade-offs

**You:** Here's what strains the system.

- **Metadata hot spots:** load-based tablet splits plus per-prefix limits; a balancer moves hot tablets to idle servers within seconds.
- **Compaction debt:** if writes outrun compaction, reads slow down as SSTables pile up. Watch the number of files in level 0, and slow incoming writes before reads degrade.
- **Repair traffic versus customer traffic:** repair and re-encoding are capped at a share of each node's bandwidth, with that cap raised automatically for critically damaged stripes.
- **10× GET spike on one object:** front ends cache hot object bytes, and very hot objects are best served through a CDN.
- **Small objects:** packing them into extents keeps metadata and file counts sane, but deletes leave holes, so extent compaction must keep up.

**You:** I'd monitor PUT and GET p99, tablet split and move rates, the count of stripes below 12 healthy fragments, scrub progress, repair backlog in bytes, and garbage collection lag.

**You:** The deliberate trade-offs: 1.67× storage instead of 1.4× in exchange for surviving a whole zone; range partitioning for LIST, accepting hot-tail risk; higher write amplification from leveled compaction for predictable reads; and degraded reads during repairs.

## Wrap-up

**Interviewer:** What would you add with more time?

**You:** To recap: stateless front ends stream bytes into append-only extents, replicated three ways while open and erasure-coded RS(9,6) across three zones once sealed. A sorted metadata index built from Raft-replicated LSM tablets makes the metadata commit the single point where an object becomes visible, giving strong GET and LIST consistency. Next I'd add lifecycle tiering that moves cold extents to denser, cheaper disks or wider codes, asynchronous cross-region replication driven off the metadata log, and a per-bucket inventory and analytics feed built from that same log.

**Interviewer:** Good, let's stop there.

## Cheat sheet

- **Core idea:** separate a sorted metadata index (LSM tablets, Raft per tablet) from an append-only blob layer of extents.
- **Numbers:** 100B objects means ~50 TB of metadata; 100 PB is 300 PB at 3× versus ~167 PB with RS(9,6), saving ~130 PB.
- **Consistency:** write the data first, then commit metadata through the tablet leader; that commit is the commit point, so GET and LIST are strongly consistent.
- **LSM tree:** WAL, memtable, SSTables with Bloom filters, leveled compaction for predictable reads; tombstones for deletes.
- **Durability:** replicate open extents 3×, erasure-code sealed ones; 5 fragments per zone so a lost zone still leaves 10 of 9 needed.
- **Repair:** wait ~15 min before rebuilding after mass outages, repair most-damaged stripes first, scrub every fragment regularly.
- **Trap:** hash-partitioning metadata. It kills hot spots but makes prefix LIST impossible.
