---
title: Design a Distributed Locking Service (Chubby / ZooKeeper)
summary: Grant named locks to thousands of clients so that no two ever act as holder at once, even through crashes, partitions and long GC pauses.
level: Hard
topics: [Consensus, Leases, Fencing tokens, Replication, Strong consistency]
---

## Clarify requirements

**Interviewer:** Let's design a distributed lock service, something like Google's Chubby. Clients across the company ask it for named locks so only one of them does a given thing at a time.

**You:** OK. First, what are the locks used for? Coarse-grained locks held for minutes or hours, like "who is the primary for this shard", or fine-grained locks taken per request and held for milliseconds?

**Interviewer:** Mostly coarse: leader election for services, "only one worker runs this job", ownership of a partition. Some jobs hold a lock for a few seconds, but nobody takes a lock per user request.

**You:** That matters a lot. Coarse locks mean the acquire rate is modest and the service's job is correctness, not raw speed. Next, which lock modes? Only exclusive, or shared read locks too?

**Interviewer:** Exclusive and shared.

**You:** What's the scale? How many clients, how many distinct lock names, and how many acquire and release calls a second?

**Interviewer:** About 50,000 client processes, around a million lock names, and maybe 5,000 acquire or release operations a second at peak.

**You:** What should happen if a lock holder crashes or gets partitioned away? I'm assuming the lock must eventually be released automatically, but never while the holder might still be acting on it.

**Interviewer:** Right. Automatic release is required. How you make it safe is up to you.

**You:** And when the lock service itself is in trouble, say it loses a majority of its nodes, do you prefer it to keep granting locks or stop?

**Interviewer:** Stop. Two holders is far worse than no holder.

**You:** Last one: is this one region with several availability zones, or global?

**Interviewer:** One cell per region, spread over three zones. Cross-region is out of scope.

**You:** Then here's the summary.

- **Functional:** sessions with keepalives; acquire and release exclusive and shared locks by name; optional blocking wait with FIFO order; watch a lock for release; locks released automatically when the holder's session dies; every grant returns a fencing token.
- **Non-functional:** safety first, so never two exclusive holders, and the service is CP and refuses to grant rather than risk it; survives the loss of any two of five nodes or one whole zone; acquire p99 under ~50 ms in-region; lock state durable across crashes.

**Interviewer:** Yes, that's the brief.

> **Coach:** Asking "keep granting or stop?" puts the CAP choice on the table in the first five minutes. For a lock service the answer is always consistency, and naming that early justifies consensus later instead of it looking like a buzzword.

## Estimate scale

**You:** Let me size it.

| Quantity | Working | Result |
|----------|---------|--------|
| Lock writes | 5,000 acquire/release per sec, ~200 bytes per log entry | ~1 MB/s into the replicated log |
| Keepalives | 50,000 sessions, one every ~3 s | ~17k/sec |
| Lock state | 1M locks × ~200 bytes, plus 50k sessions | ~250 MB in memory |
| Snapshot | ~250 MB, taken every few minutes | seconds to write, seconds to load |

**You:** What this says: the state fits comfortably in memory on every replica, and 5,000 writes a second is well within one consensus group if we batch entries, since a single Raft group on SSDs can usually do tens of thousands of small commits a second. So one group is enough to start, and sharding is a scaling path, not a day-one need.

**You:** The keepalives are the bigger number. At 17k a second, I don't want them going through the consensus log at all. I'll come back to how the leader tracks them in memory.

**Interviewer:** What does a commit cost in latency?

**You:** A majority of five is three nodes, so the leader waits for its own fsync plus the faster two of four followers. Across zones in a region that's a round trip of about 1–2 ms plus an fsync of ~1 ms on NVMe, so commits land in a few milliseconds. The 50 ms target leaves plenty of headroom.

## API design

**You:** It's gRPC with a client library, because sessions, keepalives and watches all need a long-lived connection.

```text
CreateSession(ttlMs=10000)           -> { sessionId, ttlMs }
KeepAlive(stream sessionId)          -> stream { ttlMs }      // every ~ttl/3

Acquire(name, sessionId, mode=EXCLUSIVE|SHARED, waitMs=0)
  -> { granted: true,  fencingToken: 884213, holders: [...] }
  -> { granted: false, queuePosition: 3 }      // or blocks up to waitMs

Release(name, sessionId)             -> { released: true }
Watch(name, sessionId)               -> stream { event: RELEASED|ACQUIRED }
```

**You:** Acquire is idempotent per `(name, sessionId)`. If the client retries after a timeout and already holds the lock, it gets the same grant and the same token back, not a second grant.

## Data model

**You:** Three in-memory maps, all rebuilt from the replicated log and snapshots:

```text
sessions: sessionId -> { clientId, ttlMs }        (deadline kept by leader only)
locks:    name -> { mode, holders: [sessionId], fencingToken,
                    waiters: FIFO [ (sessionId, mode) ] }
bySession: sessionId -> set of lock names          (for fast release on expiry)
```

**You:** Durability comes from the Raft log on local SSD, plus periodic snapshots so the log can be truncated. I'm not putting a separate database underneath. The access pattern is "apply a small mutation in strict order and read it back", which is exactly what a replicated state machine is. If we shard later, the shard key is a hash of the lock name. Locks are independent, so no operation ever spans two shards.

## High-level design

**You:** Here's the overall shape.

```text
 client process
 +-----------------------+
 | app code              |
 | lock client library   |----- gRPC (finds leader, keepalives) --+
 +-----------------------+                                        |
           |                                                      v
           | writes with fencing token        +------------------------------+
           v                                  |  Lock cell (5 nodes, 3 AZs)  |
 +-----------------------+                    |                              |
 | protected resource    |                    |  +--------+   +----------+   |
 | (DB, storage, queue)  |                    |  | leader |-->| follower |x4 |
 | rejects stale tokens  |                    |  +--------+   +----------+   |
 +-----------------------+                    |   Raft log + snapshots (SSD) |
                                              +------------------------------+
```

**You:** The **acquire path**: the library knows the five node addresses from config and DNS and caches who the leader is. It sends Acquire to the leader. A follower that gets it replies with a redirect. The leader validates the session, decides whether the lock can be granted, and appends a `Grant(name, sessionId, mode)` entry to the Raft log. Once a majority has persisted it, every replica applies it to its in-memory map and the leader replies with the fencing token.

**You:** The **release path** is the same with a `Release` entry. If there are waiters, the same log entry also grants the lock to the head of the FIFO queue, so a release and the next grant are one atomic step.

**Interviewer:** Why not put a load balancer in front of the five nodes?

**You:** Because only the leader can decide anything, a load balancer would send four out of five requests to the wrong node and add a hop. Clients talking to the leader directly, with redirects, is simpler and quicker. A load balancer would also hide which node the client is connected to, which matters for failover behavior I'll get to.

**Interviewer:** And why not just use Redis with `SET NX PX`?

**You:** For efficiency locks, where two holders occasionally just means duplicated work, Redis is fine. Here the brief is that two holders is unacceptable. Redis replication is asynchronous, so a primary can grant a lock, crash before the write reaches the replica, and the promoted replica grants it again. Redlock across several Redis nodes still depends on bounded clock drift and pause times for safety. I'd rather have a log that a majority has persisted, plus fencing tokens, which stay safe whatever the timing.

> **Coach:** The Redis question comes up in almost every lock interview. The strong answer isn't "Redis is bad". It's naming the specific failure, an async-replication failover, and saying which kind of lock it's fine for.

## Deep dive: Consensus and leader failover

**Interviewer:** Let's go deeper on the consensus layer. Walk me through what happens when the leader dies.

**You:** I'd use Raft, because it's well understood and has mature libraries such as etcd's raft package. Paxos gives the same guarantees, and Chubby itself uses Paxos, but Raft's single-leader log is easier to reason about and to operate.

**You:** Failover goes like this:

1. Followers expect a heartbeat from the leader every ~100 ms. If a follower hears nothing for its election timeout, randomized between about 1 and 2 seconds so they don't all fire together, it becomes a candidate for term `T+1`.
2. It asks for votes. A node only votes for a candidate whose log is at least as up to date as its own, comparing last term and then last index. That rule guarantees the winner has every committed entry, so no granted lock is ever forgotten.
3. With three of five votes it becomes leader, commits a no-op entry in its new term to learn what's committed, and starts serving.

**You:** End to end, the cell is unavailable for writes for roughly 1–3 seconds. Clients see `UNAVAILABLE` and retry with backoff, and the library rediscovers the leader.

**Interviewer:** What about the old leader? Say it's on the wrong side of a partition and still thinks it's leader.

**You:** It can't do any harm with writes, because it can't commit anything without a majority, and the majority has moved to a higher term. When it hears from them it steps down. Reads are the subtle part. If the old leader answered "who holds lock X?" from its local memory, it could return a stale answer. So reads also go through the leader with Raft's ReadIndex: the leader confirms with a heartbeat round to a majority that it's still leader before answering. That costs one round trip, about a millisecond, and keeps reads linearizable.

**You:** There's also the lease-read optimization, where the leader skips that round trip because it knows no one else can be elected for an election timeout. That relies on bounded clock drift, so I'd leave it off for a lock service and pay the millisecond.

**Interviewer:** What does a new leader do about sessions? It never saw their keepalives.

**You:** Keepalives aren't in the log, so the new leader doesn't know when each session last checked in. It must not expire everyone. So on election it gives every session a fresh deadline of now plus its TTL. That's a grace period: a session whose client really died gets expired one TTL later than it otherwise would, which delays release but never makes it unsafe. Chubby describes a very similar grace period in its paper.

> **Coach:** Interviewers listen for "the new leader must not forget committed entries" and "stale reads from a deposed leader". Covering both with the specific mechanism, the vote rule and ReadIndex, is what separates knowing Raft from name-dropping it.

## Deep dive: Leases and fencing tokens

**Interviewer:** Now the hard part. How do you release a dead client's locks without ever having two holders?

**You:** With sessions acting as leases. A session has a TTL of, say, 10 seconds. The library sends a keepalive every ~3 seconds and the leader keeps the deadline in memory. If the deadline passes, the leader appends `ExpireSession(id)` to the log, and applying that entry releases all of that session's locks and grants them to waiters.

**You:** The client side mirrors this conservatively. The library starts its local lease clock when it *sends* a keepalive, not when the reply arrives, and treats the lease as lost a margin before the TTL ends, say at 8 seconds. So the client always gives up before the server can reassign. If keepalives start failing, the library tells the application "you may have lost the lock" and the application should stop acting.

**Interviewer:** That depends on the client noticing. What if it's in a 30-second GC pause? It wakes up, still believes it holds the lock, and writes to storage.

**You:** Exactly, and no lease design alone fixes that, because the pause can happen between the "do I still hold it?" check and the write. That's why every grant comes with a **fencing token**: a number that strictly increases with every grant of that lock. I'd use the Raft log index of the grant entry, which is unique and monotonic for free.

**You:** The client attaches the token to every write it makes to the protected resource. The resource remembers the highest token it has seen and rejects anything lower:

```text
t=0   client A acquires "shard-7", token 33
t=1   A pauses (GC) for 30 s; its session expires at t=11
t=11  client B acquires "shard-7", token 34, writes with 34  -> accepted
t=31  A wakes up, writes with 33                             -> rejected
```

**You:** In practice that check is a conditional write: `UPDATE ... WHERE fencing_token <= 34`, a compare-and-set on an object version, or a check the storage service does on a header.

**Interviewer:** What if the resource can't check tokens, like a third-party API?

**You:** Then nobody can guarantee mutual exclusion, only make violations unlikely. I'd keep the lease generous compared with realistic pauses, have the client re-check its lease just before each external call, and make the operations idempotent so a duplicate does no harm. I'd also be honest with the service teams: the lock gives a strict guarantee only to resources that check the token.

**You:** Two more details on grants:

- **Shared locks:** several sessions can hold the lock in shared mode at once. An exclusive request waits until all of them release. To stop a stream of readers starving a writer, once an exclusive request is queued, new shared requests queue behind it.
- **Waking waiters:** on release I grant directly to the head of the queue and notify only that session. I don't broadcast "lock is free" to every waiter, because a thousand clients racing to retry is a thundering herd. Plain watchers get the notification, but they aren't competing for anything.

> **Coach:** Fencing tokens are the single most important idea in this question. If you only remember one thing: a lease tells the holder when to stop, and a token makes the resource enforce it when the holder doesn't.

## Bottlenecks and trade-offs

**You:** Here's where it strains.

- **Leader throughput:** every write goes through one leader. Group commit, where many log entries share one fsync and one replication round, gets one group to tens of thousands of writes a second. Beyond that, I'd run several Raft groups and route by hash of lock name. Locks never span groups, so this is clean.
- **Keepalive load:** 17k a second is handled in memory on the leader and never touches the log. If it grows, followers can collect keepalives and forward one batched summary per second to the leader.
- **Disk latency:** a slow fsync on the leader stalls every commit. Use dedicated NVMe for the log, and alert on fsync p99.
- **Zone loss:** five nodes placed 2-2-1 across three zones survive any single zone outage, because three nodes remain.
- **Mass expiry:** a network blip can expire thousands of sessions at once and hand all their locks over. Session expirations per minute is one of the most important alerts, since a spike usually means a network problem, not crashed clients.

**You:** I'd watch commit latency, leader elections per hour, session expiry rate, lock wait time p99, and the gap between leader and follower log indexes.

**You:** The trade-offs I made deliberately: the cell stops granting locks during an election or when it lacks a majority, giving up availability for safety. Reads pay a ReadIndex round trip instead of trusting clocks. And dead clients' locks are released a TTL late after a failover, because of the grace period.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: a five-node Raft cell holds lock and session state in memory, with a replicated log and snapshots for durability. Sessions act as leases kept alive by cheap in-memory keepalives, and every grant carries the log index as a fencing token, which the protected resource checks. With more time I'd add multiple Raft groups behind a small routing layer for horizontal scale, plus client-side caching of lock state with server invalidations, as Chubby does, to cut read traffic. I'd also add an audit trail of grants and expirations so teams can debug "who held this lock at 3 a.m.".

**Interviewer:** Good, that's time.

## Cheat sheet

- **Core idea:** a five-node consensus group (Raft) as a replicated state machine holding sessions and locks in memory, CP by design.
- **Numbers:** 5k lock ops/sec and ~250 MB of state fit one group; 17k keepalives/sec stay off the log; failover takes ~1–3 s.
- **Leases:** session TTL ~10 s, keepalive every ~3 s; the client starts its clock at send time and gives up before the server does.
- **Fencing token:** a monotonically increasing number per grant (the Raft log index); the resource rejects lower tokens, which is the only defense against GC pauses.
- **Failover safety:** the vote rule keeps committed grants; ReadIndex prevents stale reads from a deposed leader; the new leader gives sessions a grace period.
- **Waiters:** grant to the head of a FIFO queue and notify only that session, to avoid a thundering herd.
- **Trap:** treating Redis `SET NX` or a lease alone as safe; without fencing, a paused client can still corrupt data.
