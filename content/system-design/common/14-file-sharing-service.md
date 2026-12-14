---
title: Design a File Sharing Service (Google Drive / Dropbox)
summary: Store and sync users' files across devices, uploading only changed chunks, deduplicating storage and resolving concurrent edits without silently losing anyone's work.
level: Medium
topics: [Blob storage, Chunking, Deduplication, Sync protocols, Conflict resolution, Sharding]
---

## Clarify requirements

**Interviewer:** Let's design a file sharing and sync service like Dropbox or Google Drive.

**You:** OK. Is the core experience a desktop sync client, where a local folder mirrors the cloud, or a web app where you upload and download? Those lead to quite different designs.

**Interviewer:** The sync client is the core. Web and mobile exist, but focus on keeping a folder in sync across a user's devices.

**You:** Do we need sharing, meaning folders that several users edit together, and version history?

**Interviewer:** Yes to shared folders with view or edit permission. Keep 30 days of version history.

**You:** What's the scale? Users, storage per user, and typical file sizes?

**Interviewer:** 500 million registered users, 100 million daily actives. Average about 2 GB stored per user. Files range from tiny text files to 50 GB videos.

**You:** How fast should a change propagate to my other devices?

**Interviewer:** A few seconds after the upload completes, for small files.

**You:** If two people edit the same file offline and both sync, what should happen? Do you expect us to merge them?

**Interviewer:** You tell me.

**You:** For arbitrary binary files we can't merge safely, so I'd never auto-merge. One version wins the name, the other is saved as a "conflicted copy" next to it, and nobody loses work. Losing a user's edit is the worst possible failure for this product.

**Interviewer:** Agreed.

**You:** So, to confirm:

- **Functional:** sync a folder across devices; upload/download files of any size up to 50 GB; shared folders with permissions; 30-day version history; resumable transfers.
- **Non-functional:** durability above everything (never lose or corrupt a file); changes reach other devices within seconds; efficient bandwidth, so editing one paragraph of a 1 GB file doesn't re-upload 1 GB; metadata strongly consistent; availability high, but correctness beats availability for commits.

**Interviewer:** Yes.

> **Coach:** Stating "durability and no lost edits beat everything" early gives you a principle to justify later choices, like rejecting a commit on a stale base revision instead of last-writer-wins.

## Estimate scale

**You:** Let me size storage and traffic.

| Quantity | Working | Result |
|----------|---------|--------|
| Logical storage | 500M × 2 GB | ~1 EB |
| After dedup | assume ~30% duplicate chunks | ~700 PB physical, before replication |
| File commits | 100M DAU × ~2 changed files / day | ~200M / day, ~2.3k / sec, peak ~7k |
| Upload bandwidth | 200M × ~1 MB changed data avg | ~200 TB / day, ~2.3 GB / sec avg |
| File metadata rows | 500M users × ~1,000 files | ~500B rows |

**You:** What this tells me: bytes are a blob-storage problem, so they go to an object store like S3, never through our app servers. Metadata is the interesting database problem: 500 billion rows, thousands of transactional commits a second, and strong consistency. And because users edit large files a little at a time, the biggest bandwidth win is sending only changed chunks.

## API design

**You:** The client talks to a metadata API; bytes go straight to blob storage.

```text
POST /v1/blocks/check        { "hashes": ["sha256:ab..", ...] }
  200 -> { "missing": ["sha256:ab.."], "uploadUrls": { "sha256:ab..": "https://..." } }

PUT  <presigned blob URL>    (raw chunk bytes, <= 4 MB)

POST /v1/files/commit        headers: Idempotency-Key
  { "namespaceId": "ns_1", "path": "/docs/plan.key",
    "blocks": ["sha256:..", ...], "size": 104857600, "baseRev": 41 }
  200 -> { "rev": 42 }       409 -> { "conflict": true, "currentRev": 43 }

GET  /v1/changes?namespaceId=ns_1&cursor=8812&limit=500
  200 -> { "entries": [ { "path", "rev", "blocks", "deleted" } ],
           "cursor": 9120, "hasMore": false }

GET  /v1/notify?cursors=ns_1:9120,ns_7:55     (long poll, returns on change)
```

**You:** The commit carries `baseRev`, the revision the client edited from. That's what makes conflict detection possible. The idempotency key makes a retried commit after a timeout safe.

## Data model

**You:** Files are lists of chunk hashes; the bytes live elsewhere.

```text
namespaces  (namespace_id PK, owner_id, type: personal|shared)
files       (namespace_id, path, file_id, latest_rev, size, deleted)
              PK (namespace_id, path)
revisions   (file_id, rev, block_hashes[], size, author_device, created_at)
journal     (namespace_id, seq, file_id, rev)     -- ordered change log
blocks      (hash PK, blob_location, size, ref_count)
acl         (namespace_id, user_id, role)
```

**You:** Every user's root folder is a namespace, and every shared folder is its own namespace mounted into each member's tree. That makes the **namespace the shard key**: a commit touches one namespace, and listing changes reads one namespace's journal, so both are single-shard transactions. I'd use sharded MySQL or Postgres here, because commits need a transaction across `files`, `revisions` and `journal`, plus a uniqueness check on path. The `blocks` table is keyed by hash and sharded by hash, since it's a pure key-value lookup.

## High-level design

**You:** Here's the overall shape.

```text
 +--------------+  check/commit   +------------------+   +---------------+
 | Sync client  |---------------->| Metadata service |-->| Metadata DB   |
 | watcher +    |                 | (stateless)      |   | sharded by    |
 | local DB     |<----------------+--------+---------+   | namespace     |
 +--+--------+--+  changes                 | commit      +---------------+
    |        ^                             v event
    | chunks |  long poll           +------------+     +----------------+
    v        +----------------------| Notify     |<----| Kafka          |
 +--------------+                   | service    |     | (commits)      |
 | Blob store   |                   +------------+     +-------+--------+
 | (S3, 4 MB    |                                              |
 |  chunks)     |<--- presigned URLs                           v
 +--------------+                          search index, previews, GC
```

**You:** **Upload path:** the client's file watcher notices a change. It splits the file into chunks, hashes each with SHA-256, and calls `blocks/check`. The server answers with the hashes it doesn't already have, plus presigned URLs for each. The client uploads only those chunks directly to the blob store, then calls `commit` with the full ordered list of hashes and its `baseRev`. The metadata service verifies that every block exists, and in one transaction writes the new revision, updates `files`, and appends to the namespace's journal. Then it publishes a commit event.

**You:** **Download path:** every other device holds a long-poll to the notify service listing its namespace cursors. The commit event wakes it, the device calls `changes` with its cursor, gets the new revision's block list, downloads only the chunks it doesn't have locally, reassembles the file in a temp location, and atomically renames it into place.

**Interviewer:** Why long polling instead of WebSockets?

**You:** Either works. Long polling is simpler for 100 million mostly idle clients behind corporate proxies, and the notification is just "something changed, come fetch". It doesn't carry data. The client then pulls through the normal authenticated API, so the notify service holds no sensitive state and can be dumb and cheap. If the notify service is down, clients fall back to polling `changes` every minute, so sync slows down but nothing breaks.

> **Coach:** Splitting "notify" from "fetch" is the key structural idea. It makes the push channel stateless and lossy-tolerant, because the journal plus a cursor is the real source of truth.

## Deep dive: Chunking and deduplication

**Interviewer:** Let's go deeper on chunking. How big, and how do you split?

**You:** There are two ways to split.

| Option | How | Pro | Con |
|--------|-----|-----|-----|
| Fixed-size (e.g. 4 MB) | Cut every 4 MB | Simple, fast | Inserting 1 byte at the start shifts every boundary, so every chunk changes |
| Content-defined (CDC) | Rolling hash (Rabin/Gear); cut where the low bits of the hash match a pattern | An insert only changes the 1–2 chunks around it | More CPU; variable sizes |

**You:** I'd use content-defined chunking with a target average of about 4 MB, a 1 MB minimum and 8 MB maximum. 4 MB is a balance: smaller chunks dedupe better but mean more metadata rows and more requests, and a 50 GB file at 4 MB is already ~12,500 block hashes in one revision. For each chunk we compute SHA-256, which serves as the identity, the dedup key and the integrity check.

**Interviewer:** How does dedup work, and is it global across all users?

**You:** Mechanically, `blocks/check` looks up each hash in the `blocks` table. If it's there, the client skips the upload. That gives us three wins: re-uploading a file you moved is free, editing one section of a large file uploads one or two chunks, and common files are stored once.

**You:** Whether it's global is a privacy question. With global dedup, an attacker can learn whether *anyone* has a specific file, by noticing the upload was skipped. So I'd scope the "you can skip uploading" answer to the user's own namespaces, plus their organization for business accounts. Underneath, the storage layer can still dedupe globally, but the client always uploads unless the block is already in its own scope. We give up some bandwidth savings for that.

**Interviewer:** What if someone claims a hash they don't have, to read your file?

**You:** That's the same attack, and scoping stops it: a commit can only reference blocks that already exist in the committer's scope or that they just uploaded, and the server verifies the uploaded bytes hash to the claimed value before accepting the block.

**Interviewer:** How do you delete chunks when versions expire?

**You:** Each block has a reference count, incremented when a revision referencing it is committed and decremented when that revision expires past 30 days. A block at zero isn't deleted immediately. It goes into a pending-delete set, and a GC job deletes it after a grace period of a few days, because a concurrent upload might be about to reference it. A periodic mark-and-sweep audit catches any refcount drift. In a storage system, a false delete is unrecoverable, so GC is deliberately slow and conservative.

## Deep dive: Sync engine and conflicts

**Interviewer:** Now the sync engine. How does a client know what to do?

**You:** The client keeps a small local database with three views of each file: the **local** state on disk, the **remote** state from the server journal, and the **synced base**, the last state both agreed on. Comparing them tells it what happened:

- local changed, remote equal to base: upload.
- remote changed, local equal to base: download.
- both changed: conflict.
- neither: nothing to do.

**You:** The server's per-namespace journal is the ordering backbone. Each commit gets the next sequence number in that namespace, and a client's cursor is just "the last sequence I've applied". Reconnecting after a week offline is just "give me everything after 8,812", paged.

**Interviewer:** Walk me through two laptops editing the same file at once.

**You:** Both start from rev 41. Laptop A commits first with `baseRev: 41` and becomes rev 42. Laptop B commits with `baseRev: 41`, but the current revision is now 42, so the server returns 409. Laptop B then keeps its version, renames it locally to `plan (B's laptop conflicted copy).key`, commits that as a new file, and downloads rev 42 under the original name. Both edits survive and the user decides. The check-and-write is a single conditional update, `UPDATE files SET latest_rev = 42 WHERE ... AND latest_rev = 41`, so two concurrent commits can't both win.

**Interviewer:** What about a delete on one device and an edit on another?

**You:** The edit wins, because losing data is worse than resurrecting a file. The edited file is restored. Same for folders: deleting a folder while someone adds a file inside it keeps the folder with only the new file.

**Interviewer:** What if a commit succeeds but the client crashes before recording it?

**You:** On restart, it retries the commit with the same idempotency key. The server recognizes the key and returns the original rev 42 instead of creating a duplicate or a false conflict.

> **Coach:** Interviewers grade conflict handling on one thing: can any sequence of events silently drop a user's edit? Optimistic concurrency on a base revision plus "keep both" is the standard safe answer.

## Bottlenecks and trade-offs

**You:** Where it strains:

- **Hot shared namespaces:** a company-wide shared folder with 50,000 members makes one namespace hot. Commits are still modest per second, but a commit wakes 50,000 long-polls. The notify service fans out from Kafka with batching, and clients add a little jitter before fetching.
- **Metadata DB:** sharded by namespace, each shard a primary with synchronous replicas in the same region. Losing a primary blocks commits for that shard for the failover time, which I accept, since commits must be consistent.
- **Large uploads:** chunks are independently resumable; a dropped connection on a 50 GB upload loses at most one 4 MB chunk.
- **10x spike** (start of a workday): uploads go to the blob store, which scales on its own; metadata commits queue briefly. Clients back off on 429s.
- **Durability:** blob store with erasure coding across zones (11 nines); metadata backed up continuously; block hashes verified on download.
- **Monitoring:** commit latency and 409 rate, sync lag (commit to device fetch, sampled), notify connection count, GC delete rate, and hash-mismatch errors, which should be zero.

**You:** Trade-offs I made: strong consistency on metadata over availability; scoped dedup instead of global for privacy; conflicted copies instead of merging, because merging binary formats is unsafe; and a slow GC that wastes some storage for safety.

## Wrap-up

**Interviewer:** What would you add with more time?

**You:** To recap: files are content-defined 4 MB chunks addressed by SHA-256 in a blob store; metadata lives in a namespace-sharded SQL store with a per-namespace journal; clients sync by cursor after a lightweight long-poll notification; and concurrent edits are caught by base-revision checks and kept as conflicted copies. Next, I'd add LAN sync, so devices on the same network fetch chunks from each other. I'd add compression and client-side encryption options for sensitive accounts. And I'd add a cold storage tier for old revisions to cut cost.

**Interviewer:** Good.

## Cheat sheet

- **Core idea:** separate bytes (chunks in blob storage, addressed by hash) from metadata (revisions, journal, ACLs in a sharded SQL store).
- **Chunking:** content-defined, ~4 MB average; an insert only changes neighboring chunks; upload only missing hashes.
- **Dedup:** SHA-256 per chunk; scope "skip upload" to the user's own data to avoid leaking file existence.
- **Sync:** per-namespace journal with sequence numbers; client cursor; long-poll says "changed", client pulls changes.
- **Conflicts:** commit with `baseRev`; on mismatch, 409, then keep both as a conflicted copy; edits beat deletes.
- **Numbers:** ~1 EB logical, ~2.3k commits/sec avg, ~500B metadata rows; shard by namespace.
- **Trap:** last-writer-wins on file contents. It silently loses someone's work.
