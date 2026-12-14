---
title: Design OneDrive / Cloud Storage
summary: Store, sync, share and version files across many devices, uploading only changed chunks and resolving concurrent edits without silently losing anyone's work.
level: Hard
topics: [Blob storage, Content-defined chunking, Deduplication, Sync protocols, Conflict resolution, Access control]
---

## Clarify requirements

**Interviewer:** Let's design a cloud file storage service like OneDrive. Users store files, sync them across devices, share them and get version history.

**You:** OK. Let me check scope. The core is upload, download, a folder tree, sync across devices, sharing and versions. Is real-time co-editing of documents in scope, or only syncing whole files?

**Interviewer:** File sync only. Assume the Office apps handle co-editing on their side.

**You:** Which clients? A desktop sync client that mirrors a local folder is a very different thing from a web UI that downloads on demand.

**Interviewer:** Both, plus mobile. The desktop sync client is the hard one.

**You:** What are the file sizes and user scale?

**Interviewer:** Around 250 million active users. Most files are small, documents and photos, but files can be up to 250 GB.

**You:** How fast should a change on my laptop show up on my phone?

**Interviewer:** Within a few seconds for small files when both are online.

**You:** When two devices edit the same file while one is offline, what should happen? Pick a winner, or keep both?

**Interviewer:** What would you do?

**You:** Never silently drop an edit. If we can't merge, we keep both and make the conflict visible. Losing someone's work is the worst failure for this product, worse than an extra file in their folder.

**Interviewer:** Agreed.

**You:** One more: for sharing, do we need per-folder permissions that inherit, and links anyone can open?

**Interviewer:** Yes, both: share with people as view or edit, and links that can expire.

**You:** So, to summarize:

- **Functional:** upload, download, folder operations; sync across desktop, mobile and web; version history with restore; sharing with users and with links, view or edit, inherited down the tree.
- **Non-functional:** 11 nines of durability for file content; strongly consistent metadata, so a rename or move is never half-applied; changes visible on other devices within seconds; efficient for large files and small edits; no silent data loss on conflicts.

**Interviewer:** Correct.

> **Coach:** "Never silently drop an edit" is a requirement you state, not one you wait to be given. It drives the whole conflict-resolution design later, and it's what the interviewer most wants to hear.

## Estimate scale

**You:** Let me size storage and change rate.

| Quantity | Working | Result |
|----------|---------|--------|
| Raw content | 250M users × ~10 GB average | ~2.5 EB before dedup |
| File count | 250M × ~5,000 items | ~1.25 trillion items |
| Metadata | 1.25T × ~1 KB (incl. a few versions) | ~1.25 PB |
| Changes | 250M × ~50 changes/day ÷ 86,400 | ~150k / sec avg, ~450k peak |
| Upload bandwidth | ~20% of changes touch content × ~2 MB after delta | ~60 GB/s avg |

**You:** What this tells me: content is exabytes, so it belongs in a blob store with erasure coding, and any chunk we don't have to store or upload is real money. Metadata is a petabyte with hundreds of thousands of writes a second, so it must be sharded, but every operation is scoped to one user's drive. That's the shard key that makes strong consistency affordable.

## API design

**You:** The sync client uses four calls.

```text
GET  /v1/drives/{driveId}/delta?cursor=...
  -> { changes: [ {itemId, parentId, name, version, chunkList?, deleted?} ],
       nextCursor, hasMore }

POST /v1/drives/{driveId}/items/{itemId}/uploadSession
  { size, chunkHashes: [...], baseVersion }
  -> { sessionId, missingChunks: [indices], uploadUrls }

PUT  {uploadUrl}         (one chunk, resumable; retry-safe by chunk hash)

POST /v1/uploadSessions/{sessionId}/commit
  -> 200 { itemId, version }   | 409 { currentVersion }   (base version stale)

POST /v1/items/{itemId}/permissions  { grantee | "link", role, expiresAt }
```

**You:** Two details matter. The upload session sends chunk hashes first, and the server replies with only the chunks it doesn't already have: that's delta sync and dedup in one round trip. And commit is conditional on `baseVersion`, which is how we detect conflicts.

## Data model

**You:** Metadata and content are split.

```text
items      (drive_id, item_id, parent_id, name, type, version, size,
            content_hash, chunk_list_id, deleted, modified_by, mtime)
versions   (drive_id, item_id, version, chunk_list_id, size, created_at)
chunk_lists(chunk_list_id, [chunk_hash, offset, length]...)
chunks     (chunk_hash PK, blob_locator, refcount)       -- per storage region
changelog  (drive_id, seq, item_id, op)                  -- feeds delta cursors
permissions(item_id, grantee, role, inherited_from, link_token, expires_at)
```

**You:** Metadata lives in a sharded relational store partitioned by `drive_id`. A move is "change `parent_id` and check there's no cycle", and a rename must be atomic with the name-uniqueness check in the folder. Both are transactions within one drive, so keeping a drive on one shard gives us ACID without distributed transactions. The `changelog` is an ordered per-drive sequence, so a delta cursor is just "the last seq you saw". Chunks go to blob storage keyed by their SHA-256 hash, with a reference count for garbage collection.

## High-level design

**You:** Here's the overall shape.

```text
 desktop / mobile / web clients
    |  delta, commit        |  chunk PUT/GET           ^  "drive changed"
    v                       v                          |
 +--------------+     +---------------+         +------+------+
 | Metadata API |     | Chunk service |         | Notification|
 | (per-drive   |     | (dedup check, |         | (WebSocket/ |
 |  txns)       |     |  presigned)   |         |  push)      |
 +--+-------+---+     +-------+-------+         +------^------+
    |       |                 |                        |
    v       v                 v                        |
 +------+ +---------+   +--------------+  changelog    |
 |Meta  | | Perms   |   | Blob store   |  events  +----+-----+
 |shards| | cache   |   | (erasure-    |--------->| Event bus|
 |by    | +---------+   |  coded)      |          +----+-----+
 |drive |               +--------------+               v
 +------+                               search indexer, thumbnails, virus scan
```

**You:** **Upload path:** the desktop client notices a change through the OS file system journal, splits the file into chunks, hashes them, and opens an upload session with the hashes and the version it last synced. The server answers with the missing chunks only. The client PUTs those chunks directly to the chunk service, in parallel and resumable. Then it commits: in one transaction on the drive's shard we check `baseVersion` still matches, write a new version pointing at the new chunk list, bump reference counts and append to the changelog.

**You:** **Sync path to other devices:** the changelog append publishes an event. The notification service sends a tiny "drive changed" message to that user's connected devices, with no content. Each device calls `delta` with its cursor, gets the list of changed items, and downloads only the chunks it doesn't have locally.

**Interviewer:** Why push a "something changed" ping instead of the change itself?

**You:** Because the client might have missed earlier pings while asleep. If delta with a cursor is the only way to learn about changes, a lost notification just means a slightly late sync, never a lost change. The push only cuts latency; correctness comes from the cursor. Devices that can't keep a connection open poll delta every few minutes instead.

> **Coach:** "Push is a hint, pull with a cursor is the truth" is the pattern to remember for any sync system. It makes missed notifications harmless.

## Deep dive: Chunking, delta sync and dedup

**Interviewer:** Let's go deeper on chunking. How do you split files?

**You:** There are two main options.

| Approach | How it works | Weakness |
|----------|--------------|----------|
| Fixed-size chunks (e.g. 4 MB) | Cut every 4 MB | Insert one byte at the start and every chunk boundary shifts, so every chunk is "new" |
| Content-defined chunking | Rolling hash (Rabin or FastCDC) over a sliding window; cut where hash bits match a pattern | Slightly more CPU; variable sizes |

**You:** I'd use content-defined chunking with an average size around 1–4 MB, plus minimum and maximum limits. Because boundaries depend on the content around them, an insertion only changes the one or two chunks around it, and everything after it re-aligns. Editing one paragraph in a 200 MB file then uploads a few MB, not 200.

**Interviewer:** Office files are zip archives. A small edit re-compresses everything. Doesn't that break it?

**You:** It does weaken it: a small edit can change bytes throughout the compressed parts. Content-defined chunking still helps because a zip stores each part separately, so unchanged images and embedded media keep their chunks. Going further needs format-aware differencing, chunking the parts inside the container. I'd treat that as an optimization for the most common file types, not the core design.

**Interviewer:** How does dedup work across users?

**You:** Chunks are addressed by hash, so the same chunk is stored once per storage region and referenced many times. But I'd be careful about telling a client that a chunk already exists **from someone else's drive**. That creates a side channel: an attacker can upload candidate files and learn whether anyone else has them. So the "missing chunks" answer is computed only against the user's own drive; cross-user dedup, if we do it, happens server-side after upload, where the client can't observe it. The savings from global dedup also shrink once content is encrypted with per-tenant keys, which enterprise customers often require.

**Interviewer:** And 250 GB files?

**You:** The upload session is resumable: the server records which chunks have landed, so a laptop that sleeps halfway through resumes from where it stopped. The client uploads 4–8 chunks in parallel to fill the pipe, and each chunk PUT is idempotent because it's keyed by hash. Nothing is visible until commit, so readers never see a half-uploaded file. Unfinished sessions expire after a few days, and a garbage collector removes chunks whose reference count stays at zero past a grace period.

## Deep dive: Conflict resolution

**Interviewer:** My laptop edits `budget.xlsx` offline, my desktop edits it online. The laptop reconnects. What happens?

**You:** The laptop's commit says `baseVersion = 7`, but the server is at version 8 because of the desktop. The commit fails with 409. The sync client then:

1. Downloads version 8.
2. Checks whether the edits actually conflict. If the laptop's local content hash equals version 8's, it's the same edit, so there's nothing to do.
3. Otherwise, if it's an Office document and the app can merge, it hands both to the app's merge.
4. Otherwise it keeps both: the server version stays `budget.xlsx`, and the laptop's version is uploaded as `budget-LAPTOP.xlsx` alongside it. Both are visible and nothing is lost.

**Interviewer:** Why not last-writer-wins by timestamp? It's simpler.

**You:** Device clocks drift, and more importantly LWW deletes one person's work without telling them. Version-conditional commits are optimistic concurrency: cheap when there's no conflict, which is the vast majority of commits, and safe when there is one.

**Interviewer:** What about tree operations: I rename a folder on one device and delete a file inside it on another?

**You:** Those are easier than they look, because items reference their parent by `item_id`, not by path. The rename changes one row; the delete changes another; both commit fine and every device applies both. The hard case is concurrent moves that would create a cycle: A moves folder X into Y while B moves Y into X. Since both are transactions on the same drive shard, the second one checks ancestry, finds the cycle and is rejected. The client then re-syncs and shows the folder where the server put it. Delete-vs-edit goes in favor of the edit: if one device deletes a file another just edited, we restore it rather than lose the edit.

> **Coach:** Referencing parents by ID instead of path is the detail that makes renames cheap and most tree conflicts disappear. Saying it explicitly shows you've thought about the tree, not just single files.

## Bottlenecks and trade-offs

**You:** Where it strains:

- **Hot drives:** a big shared team folder gets far more traffic than any personal drive. Its metadata shard can be split off, and its delta reads are served from replicas, since a cursor can safely lag a second.
- **Permission checks:** effective permissions come from walking up the ancestors. I'd store the inherited grants on each folder when sharing changes (write-time expansion, done as a background job for big trees) so a read check is one lookup plus a cache.
- **Reconnect storms:** after an outage millions of clients call delta at once. Clients back off with jitter, and delta pages are cheap index scans on `(drive_id, seq)`.
- **Changelog growth:** compact old entries. A cursor older than the retained window gets a "resync" answer and the client does a full listing comparison instead.
- **Durability:** chunks are erasure-coded within a region and replicated to a second region. Metadata is synchronously replicated, with point-in-time backups, because losing the chunk list makes the chunks useless.
- **Monitoring:** time from commit to visible on a second device, commit 409 rate, upload session failure rate, GC backlog, and per-shard p99.

**You:** The trade-offs I chose: per-drive strong consistency in exchange for sharding by drive; keep-both conflicts over automatic winners, accepting some clutter; per-user dedup visibility, giving up some savings for privacy.

## Wrap-up

**Interviewer:** What would you add with more time?

**You:** To recap: content-defined chunks addressed by hash in an erasure-coded blob store, metadata in per-drive transactional shards with a changelog, clients syncing with a delta cursor and push used only as a hint, and conflicts caught by version-conditional commits and resolved by keeping both copies. With more time I'd add on-demand placeholders, so the desktop shows every file but downloads only when opened; LAN sync between a user's devices to save bandwidth; and ransomware detection that notices a burst of encrypted-looking rewrites and offers a one-click restore to an earlier point in time.

**Interviewer:** Good, let's stop.

## Cheat sheet

- **Core idea:** split metadata (sharded by drive, transactional) from content (hash-addressed chunks in blob storage).
- **Numbers:** ~2.5 EB raw, ~1.25T items, ~150k changes/sec; files up to 250 GB.
- **Delta sync:** content-defined chunking means an edit only changes nearby chunks; the server returns only missing hashes.
- **Sync protocol:** push "drive changed" as a hint; the client pulls `delta` with a cursor, so missed pushes are harmless.
- **Conflicts:** commit conditional on base version; on 409, merge if possible, else keep both. Never last-writer-wins.
- **Tree:** parent by ID, not path; cycle checks in a single-drive transaction.
- **Trap:** telling a client a chunk exists in someone else's drive, which leaks file contents through a side channel.
