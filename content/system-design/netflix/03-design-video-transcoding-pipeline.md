---
title: Design a Video Transcoding Pipeline
summary: Turn studio masters into hundreds of per-title optimized streams across codecs, resolutions and HDR formats, fast enough for premieres and cheap enough for a whole catalog.
level: Hard
topics: [Video transcoding, Workflow orchestration, Batch processing, Blob storage, Idempotency]
---

## Clarify requirements

**Interviewer:** Let's design the video transcoding pipeline for a streaming service like Netflix. A studio delivers a finished movie or episode, and we produce everything the players need.

**You:** OK. What exactly arrives, and what has to come out? I'd assume the input is a high-quality mezzanine master, like an IMF package or ProRes, and the output is a set of encoded streams at multiple resolutions and bitrates, in several codecs, plus audio and subtitle tracks, packaged and encrypted for streaming.

**Interviewer:** That's right. Video is the hard part; treat audio and subtitles as simpler parallel branches.

**You:** What's the volume? How many hours of new content a week, and do we also re-encode the back catalog?

**Interviewer:** Around 2,000 hours of new masters a week, with spikes before big launches. And yes: when we adopt a new codec or a better encoder, we may re-encode the whole catalog, roughly 100,000 hours.

**You:** What's the latency requirement? Is this "as cheap as possible within a day or two", or are there hard deadlines?

**Interviewer:** Both. Most content arrives weeks ahead and can be cheap and slow. But sometimes a master for a global premiere arrives a day before launch, and it must be ready in a few hours.

**You:** Which formats? H.264, HEVC, VP9, AV1? And HDR?

**Interviewer:** H.264 for old devices, plus newer codecs like HEVC and AV1. 4K with HDR10 and Dolby Vision for titles that have it.

**You:** Last one: what's the quality bar? Is it "match a fixed bitrate ladder", or "best quality per bit"?

**Interviewer:** Best quality per bit. Bandwidth is our biggest cost and the main cause of rebuffering.

**You:** Then here's what I've got.

- **Functional:** accept a master; validate it; produce video encodes per codec family at a per-title optimized set of resolutions and bitrates, including 4K HDR; produce audio and subtitle tracks; verify quality; package into streaming formats with DRM encryption; publish to origin storage; support re-encoding the catalog with new settings.
- **Non-functional:** a premiere-priority title ready within ~4 hours of master arrival; routine titles within ~48 hours at minimum cost; no corrupt output ever published; jobs survive worker failure and preemption; fully reproducible from the master plus settings.

**Interviewer:** Good.

> **Coach:** The deadline question splits the workload into two classes, urgent and cheap, and that split drives the scheduler design. Without it, you'd design one queue and miss the cost story completely.

## Estimate scale

**You:** The control plane is small; compute is the real scale.

| Quantity | Working | Result |
|----------|---------|--------|
| Master size | 1 h of 4K ProRes 4444 / JPEG 2000 at ~1 Gbps | ~0.5 TB per hour |
| Weekly ingest | 2,000 h × 0.5 TB | ~1 PB / week of masters |
| Compute per content hour | analysis + trial encodes + final encodes, 3 codec families | ~1,000s of core-hours |
| Weekly compute | 2,000 h × ~2,000 core-hours | ~4M core-hours / week |
| Steady cores | 4M ÷ 168 h | ~25k cores busy |
| Catalog re-encode | 100k h × ~1,000 core-hours (one new codec) | ~100M core-hours |

**You:** These are order-of-magnitude figures, since encoder speed varies hugely by codec and preset, but they tell me the important things. First, a 2-hour 4K title can't be encoded on one machine in 4 hours; at slow AV1 presets that alone could take days. So we must split titles into chunks and encode in parallel across thousands of cores. Second, the catalog re-encode is so large it must run on spare or preemptible capacity over weeks. Third, the job metadata is tiny: even at tens of thousands of tasks per title, we're dispatching maybe tens of tasks per second, so the scheduler's database is not the bottleneck.

> **Coach:** Saying "the control plane is tiny, compute is the scale" early keeps you from wasting minutes sharding a job database that handles tens of writes a second.

## API design

**You:** Internal APIs only.

```text
POST /v1/encode-jobs
  { "titleId": "t_9001", "masterUri": "s3://masters/t_9001/imf/",
    "profileSet": "2026-default", "priority": "premiere",
    "deadline": "2026-12-14T20:00Z" }
  headers: Idempotency-Key
  202 -> { "jobId": "j_55", "state": "VALIDATING" }

GET /v1/encode-jobs/{jobId}
  -> { "state": "ENCODING", "tasksDone": 2310, "tasksTotal": 3600,
       "eta": "...", "failures": [] }

event stream: job.state_changed, job.published, job.failed
```

**You:** `profileSet` names a versioned bundle of encoding settings, so any output can be reproduced, and a catalog re-encode is just "resubmit every title with profile set N+1".

## Data model

**You:** Two kinds of data: blobs, and workflow state.

```text
jobs    jobId, titleId, masterUri, profileSet, priority, deadline, state
tasks   taskId, jobId, type (split|analyze|encode|assemble|vmaf|package),
        inputs[], params (codec, res, qp/crf, chunk range),
        state, attempts, leaseOwner, leaseExpiresAt, outputUri, outputHash
outputs titleId, codec, res, kbps, vmafMean, vmafP5, uri  (encode catalog)
blobs   object storage: masters/, chunks/, encodes/, packaged/
```

**You:** Workflow state lives in a strongly consistent relational store like Postgres, sharded by `jobId` if it ever needs to be; we need transactional updates when a task finishes and unblocks its dependents, and the write rate is low. Every blob lives in object storage, because masters and encodes are large, write-once, and read by many workers in parallel. Task outputs go to deterministic paths derived from the inputs and parameters, for example `encodes/t_9001/av1/1080p/qp32/chunk_017.ivf`, which makes retries idempotent: re-running a task overwrites the same object with identical content.

## High-level design

**You:** Here's the overall shape: a workflow engine driving a large, elastic worker fleet.

```text
 studio --> Ingest + validate --> masters/ (object storage)
                  |
                  v
          +---------------+     +-----------------------------------+
          | Workflow      |---->| Task queues by priority           |
          | engine (DAG   |     | premiere | normal | backfill      |
          | per title)    |     +-----+-------------+---------------+
          +---+-------+---+           |             |
              ^       |               v             v
              |       |      +-------------+  +----------------+
   task done  |       |      | On-demand   |  | Spot / spare   |
   events     |       |      | workers     |  | capacity       |
              |       |      +------+------+  +-------+--------+
              |       |             |                 |
              |       v             v                 v
              |  +---------+   +---------------------------+
              +--| Task DB |   | chunks/, encodes/ (blobs) |
                 +---------+   +-------------+-------------+
                                             |
                   QC + VMAF --> Package + encrypt --> origin --> CDN
```

**You:** For each title, the workflow engine builds a DAG:

1. **Validate** the master: decode it fully, check frame rate, color metadata, duration, audio channel layout, and reject bad deliveries before we spend any compute.
2. **Split** the video at shot boundaries into chunks of roughly 30–90 seconds, each starting on a scene cut.
3. **Analyze** each chunk: trial-encode it at several resolutions and quality settings to measure its complexity.
4. **Encode** every chunk for every chosen rung and codec, in parallel. This is the big fan-out, thousands of tasks per title.
5. **Assemble** the chunk encodes per rung into continuous streams.
6. **QC**: decode the assembled streams, compute VMAF against the master, check duration and A/V sync, and look for artifacts.
7. **Package** into fragmented MP4 (CMAF) with DASH and HLS manifests, encrypt with CENC, and publish to origin storage.

**Interviewer:** Why split at shot boundaries? Fixed 10-second chunks would be simpler.

**You:** Two reasons. Encoders insert a keyframe at each chunk start, and a forced keyframe in the middle of a shot costs bits and can cause a visible quality pulse; at a cut, a keyframe is nearly free because the encoder would want one anyway. Second, shots are the natural unit for quality decisions: a static dialogue shot and an explosion need very different bitrates, and per-shot encoding lets us treat them differently. Since every rung is split from the same source at the same cuts, segment boundaries line up across rungs, which players need in order to switch quality cleanly.

> **Coach:** "Keyframes at the same points across all rungs" is a detail interviewers notice, because without it adaptive streaming breaks. It shows you know who consumes the output.

## Deep dive: Quality at bitrate

**Interviewer:** You said best quality per bit. How do you decide what each rung should be?

**You:** There are three generations of approach.

| Approach | How it works | Result |
|----------|--------------|--------|
| Fixed ladder | Same resolutions and bitrates for every title | Wastes bits on simple content, starves complex content |
| Per-title | Trial-encode each title at many points; pick the ladder on the quality/bitrate convex hull | Big savings; Netflix published this in 2015 |
| Per-shot (dynamic optimizer) | Pick resolution and quality setting per shot, to maximize total quality at each target bitrate | Further savings; Netflix has published this too |

**You:** I'd do per-shot. For each shot, trial encodes at, say, 6 resolutions × 6 quantizer settings give 36 (bitrate, VMAF) points. For each target average bitrate in the ladder, we choose one point per shot to maximize total quality subject to the total bit budget. That's a classic resource allocation problem: since each shot's curve is convex, a Lagrangian approach works well. Pick a slope λ, and for every shot take the point that maximizes `VMAF - λ × bits`. Adjust λ until the total hits the target. Each shot is then encoded at its chosen resolution and quality setting.

**You:** VMAF is the metric because PSNR correlates poorly with what people see. Netflix open-sourced VMAF for this reason. For upscaled low-resolution rungs, we compute VMAF after scaling to the display resolution, since that's what the viewer sees.

**Interviewer:** What about 4K HDR?

**You:** HDR changes three things. Encodes are 10-bit, with HDR10 static metadata or Dolby Vision dynamic metadata per shot, and that metadata must be carried through splitting and assembly exactly or the picture looks wrong. Quality metrics trained on SDR content don't transfer cleanly to HDR, so we need an HDR-aware quality model, or at least a separately calibrated threshold. And 4K is about 4× the pixels of 1080p, so encode cost is 4× or more, which makes 4K the first place to spend cheap backfill capacity, not premiere capacity, unless the title launches in 4K.

**Interviewer:** How do you catch a bad encode before members see it?

**You:** Automated QC on every assembled stream: decode it fully, which catches corrupt bitstreams; check that duration matches the master to the frame; compare VMAF per shot and flag any shot whose score is far below its neighbors, which catches glitches like a chunk encoded from the wrong source; and verify HDR metadata is present. Failures block publishing. A small sample of titles also gets human review.

> **Coach:** Using convex-hull selection rather than "just pick bitrates" is the depth signal in this deep dive. Being able to name the Lagrangian trick in one sentence is plenty.

## Deep dive: Scheduling, cost and failure handling

**Interviewer:** Now the fleet. How do you meet a 4-hour premiere deadline and keep the catalog re-encode cheap?

**You:** Separate queues by priority, with different capacity behind them.

- **Premiere:** on-demand instances, scaled up when a premiere job arrives. A 2-hour film at 120 one-minute chunks × ~10 rungs × 3 codecs is about 3,600 final encode tasks, plus trial encodes. If each chunk task takes 20–60 minutes, a few thousand cores finish the whole title in a couple of hours, with the critical path being one chunk's analysis plus encode plus assembly and QC.
- **Normal:** a fixed pool sized for the average weekly load.
- **Backfill:** spot or preemptible instances, or spare reserved capacity during the daily trough. Netflix has written about using its own idle reserved instances for encoding off-peak. This is where the catalog re-encode runs, taking weeks.

**You:** Workers pull from the highest-priority non-empty queue, so a premiere preempts backfill work without any manual action.

**Interviewer:** Spot instances get killed with two minutes' notice. What happens to the task?

**You:** Tasks are small, minutes rather than hours, so losing one costs little. Each task holds a lease, a `leaseExpiresAt` timestamp the worker renews every 30 seconds. On a preemption notice, the worker stops and releases the lease; if it dies silently, the lease expires and the engine requeues the task. Because outputs go to deterministic paths and the engine marks a task done only after verifying the output exists and its hash is recorded, a task that ran twice just writes the same object twice. After 3 failed attempts, a task goes to a dead-letter state and alerts, since repeated failure usually means a bad master or an encoder bug, not bad luck.

**Interviewer:** What if the workflow engine itself fails?

**You:** It's stateless over the task DB. Every transition is a transactional update in the DB, so a new engine instance resumes from the stored state. I'd use an established workflow engine rather than build one; Netflix open-sourced Conductor for orchestrations like this.

**Interviewer:** Where else does cost come from?

**You:** Choosing what to encode. AV1 saves meaningful bandwidth but costs several times more compute than H.264. For a title watched by millions, the bandwidth saving repays the encode many times over; for a title few people watch, it may not. So the profile set can depend on predicted popularity: always encode the codecs needed for device coverage, and add the expensive codecs, top rungs and 4K for titles expected to be watched enough to repay them. We can also reuse the analysis step: trial encodes at low resolution give a cheap estimate of complexity, so we don't need the full trial grid at 4K.

## Bottlenecks and trade-offs

**You:** Here's where it strains.

- **Storage I/O:** thousands of workers reading a 1 TB master at once. Splitting writes chunk files once, and workers read only their chunk, so reads are spread across many objects.
- **Hot deadline collisions:** two premieres on the same day. Deadlines are known in advance, so the scheduler reserves premiere capacity ahead of time, and backfill drains to make room.
- **Encoder upgrades:** a new encoder version can subtly change output. Profile sets are versioned, and a new version is A/B tested on a sample of titles, comparing VMAF and bitrate, before the catalog re-encode.
- **Monitoring:** queue depth and wait time per priority, task failure rate per encoder version, core-hours per content hour, premiere jobs' projected finish versus deadline, and QC failure rates.

**You:** The trade-offs I chose: per-shot optimization, which costs extra trial encodes but saves bandwidth on every stream for years; small idempotent tasks over long jobs, which adds scheduling overhead but makes preemptible capacity usable; and popularity-based codec choices, accepting that long-tail titles get a slightly less efficient encode.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: masters are validated, split at shot boundaries and fanned out into thousands of small idempotent tasks run by a durable workflow engine; per-shot convex-hull optimization measured with VMAF chooses what each rung contains; automated QC gates publishing; and priority queues let premieres use on-demand capacity while the catalog re-encodes on spare capacity. With more time, I'd add a model that predicts encode parameters per shot from cheap features to skip most trial encodes, a film-grain synthesis path where the codec supports it to save bits on grainy content, and a per-device review of which codecs are actually decoded, to retire encodes nobody plays.

**Interviewer:** Good. Let's stop there.

## Cheat sheet

- **Core idea:** a DAG per title (validate, split, analyze, encode, assemble, QC, package) run as thousands of small idempotent tasks.
- **Numbers:** ~0.5 TB per hour of 4K master; thousands of core-hours per content hour; ~3,600 final encode tasks for a 2-hour film.
- **Chunking:** split at shot boundaries, so keyframes are free and line up across rungs for ABR switching.
- **Quality:** per-shot convex hull with VMAF; Lagrangian selection to maximize quality at each target bitrate.
- **Cost:** priority queues; premieres on on-demand capacity, catalog re-encodes on spot or spare capacity; expensive codecs only where popularity repays them.
- **Failure:** leases plus deterministic output paths make retries safe; QC blocks publishing of any bad stream.
- **Trap:** encoding a whole title on one machine, or using a fixed bitrate ladder for every title.
