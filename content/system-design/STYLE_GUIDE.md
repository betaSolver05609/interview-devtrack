# System design conversations: style guide

Each file here is a **mock system design interview, written as a conversation**, for one
question. The reader is a software engineer preparing for interviews. After reading one, they
should know **what to ask the interviewer, what to answer, and why**, in the order a strong
candidate would say it in a 45-minute round.

Files live at `content/system-design/<company>/<nn>-<slug>.md`, using the same file name as the
question's original solution (`solutions/<company>/<nn>-<slug>.md` in the source repo). The
two-digit number is what links the conversation to the question, so it must match.

Check your files with:

```
node scripts/build-system-design-data.mjs --check content/system-design/<company>/<file>.md
```

A file must pass with no errors. Fix warnings unless you have a reason.

## File format

```markdown
---
title: Design Nearby Driver Search
summary: Return available drivers within a few km of a rider in under 200 ms while every driver moves every few seconds.
level: Medium
topics: [Geospatial indexing, In-memory stores, Sharding, Real-time updates]
---

## Clarify requirements

**Interviewer:** Let's design the "nearby drivers" feature of a ride-hailing app.

**You:** Sure. Before I sketch anything, who calls this? Is it the rider app showing cars on
the map, the matching service picking a driver, or both?

**Interviewer:** Both. ...

> **Coach:** Asking who the caller is first matters because the two callers want different
> things: the map tolerates staleness, matching does not.

## Estimate scale
...
## API design
...
## Data model
...
## High-level design
...
## Deep dive: Spatial index
...
## Deep dive: Hot cities
...
## Bottlenecks and trade-offs
...
## Wrap-up
...
## Cheat sheet

- **Core idea:** ...
- ...
```

### Frontmatter

| Field | Rule |
|-------|------|
| `title` | The question title, e.g. `Design Nearby Driver Search`. |
| `summary` | One sentence, at most ~25 words: what the system does plus the hard part. No "In this interview…". |
| `level` | `Easy`, `Medium` or `Hard`, from how hard the round is, not how big the company is. |
| `topics` | 2–6 short concept names in `[a, b, c]` form, Title Case. Prefer reusable names: `Caching`, `Sharding`, `Consistent hashing`, `Message queues`, `Geospatial indexing`, `Rate limiting`, `Idempotency`, `Fan-out`, `Stream processing`, `Search indexing`, `Replication`, `Consensus`, `WebSockets`, `CDN`, `Blob storage`, `Event sourcing`, `Distributed transactions`, `ML serving`. |

### Sections

Exactly these `## ` headings, in this order. The checker enforces them.

1. `## Clarify requirements`
2. `## Estimate scale`
3. `## API design`
4. `## Data model`
5. `## High-level design`
6. `## Deep dive: <topic>`, **one to three** of them. Name the topic, e.g. `## Deep dive: Generating short codes`.
7. `## Bottlenecks and trade-offs`
8. `## Wrap-up`
9. `## Cheat sheet`

### Turns

Every paragraph in sections 1–8 must start with one of these:

- `**Interviewer:**` the interviewer speaking.
- `**You:**` the candidate speaking. This is the reader. Write what *they* should say.
- `> **Coach:**` a short aside to the reader. It is a blockquote, and every line of it starts with `>`.

A turn runs until the next turn marker, so a turn can contain lists, a table or a fenced code
block. Put those directly under the turn's text. Do not leave loose paragraphs between turns,
because the checker rejects them.

`## Cheat sheet` is plain markdown: 5–8 bullets, no turns.

## How the conversation should go

**Length:** 1,800–2,800 words in total (the checker warns outside 1,500–3,200). Spend the
words on clarify, high-level design and the deep dives. Keep API and data model tight.

**The candidate drives.** The interviewer is realistic: brief, gives numbers when asked,
sometimes says "you decide", and pushes back. The candidate proposes, states assumptions out
loud, explains trade-offs and checks in ("Does that match what you had in mind?"). Most of
the words are the candidate's.

### Section by section

1. **Clarify requirements.** The interviewer states the prompt in one or two sentences. The
   candidate then asks **at least 3, ideally 4–6, real questions** (each one a `**You:**` turn
   containing a `?`), and the interviewer answers each one concretely. Cover functional scope
   (core features, what's out of scope), users and scale, latency, consistency or availability
   needs, and anything domain-specific. End with the candidate **summarizing the agreed
   functional and non-functional requirements as a short list** and the interviewer confirming.
   Good questions change the design. "Do we need authentication?" usually doesn't. "Can a rider
   see a driver who was assigned 2 seconds ago?" does.
2. **Estimate scale.** The candidate does the arithmetic out loud: QPS (average and peak),
   storage over N years, bandwidth or memory if relevant. Use round numbers, show the working,
   and **say what the numbers imply** ("4k reads/sec fits behind one cache, so the interesting
   part isn't scale"). A small markdown table is fine.
3. **API design.** 2–5 endpoints or RPCs in a fenced code block, with request and response
   shapes. Mention idempotency keys, pagination or auth only where they matter.
4. **Data model.** The main entities and fields (code block or table), the storage choice
   **with the reason tied to the access pattern**, and the partition/shard key.
5. **High-level design.** Open with a `**You:**` turn ("Here's the overall shape.") that
   contains one ASCII diagram in a ```` ```text ```` fence, at most 78 characters wide, using
   boxes and arrows. Code blocks are always part of a turn, never loose. Keep every code line
   under 90 characters. Then walk through the main read path and the main write path
   step by step. The interviewer asks at least one probing question here.
6. **Deep dives (1–3).** Pick the parts this question is *really* about, which are usually the
   question's "Key components" and "Challenges". The interviewer picks or steers ("Let's go
   deeper on X"). The candidate compares 2–3 options (a table works well), picks one, and
   justifies it. Include concrete mechanisms such as algorithms, data structures, numbers and
   failure handling. The interviewer pushes back at least once ("What if that node dies?",
   "What about a celebrity with 50M followers?") and the candidate handles it.
7. **Bottlenecks and trade-offs.** Single points of failure, hot keys or shards, what happens
   under a 10× spike, monitoring and alerting, and what was deliberately traded away.
8. **Wrap-up.** The interviewer asks something like "What would you improve with more time?"
   The candidate gives a crisp 3–4 sentence recap of the design plus 2–3 extensions.
9. **Cheat sheet.** 5–8 bullets the reader could revise from the night before: the core idea,
   key numbers, the key decision and why, and the trap to avoid. Bold the label at the start of
   each bullet.

### Coach notes

Use **4–8 per conversation**, at most one or two per section, each 1–3 sentences. They explain
*why* a move works or what the interviewer is grading ("This is the signal for senior level:
you named what you gave up."), or flag a common mistake ("Don't jump to Kafka here. At 40
writes/sec, a queue adds failure modes without solving a problem."). They don't repeat the
dialogue.

### Voice and accuracy

- Natural spoken English, first person, contractions are fine. No filler ("Great question!",
  "Certainly!", "Absolutely!"). The interviewer can say "OK" or "Sounds good" but never gushes.
- Concrete beats generic: real numbers, real technologies (Redis sorted sets, Kafka partitions,
  S2 cells, token bucket, Cassandra, Postgres, DynamoDB, CDN), and real failure modes. Name a
  technology *with the reason for it*.
- Use the original solution in the source repo, plus the question's description, key components
  and challenges, as the factual base. **Cover every listed key component and challenge somewhere
  in the conversation.** Fix anything wrong or hand-wavy in the original rather than copying it,
  and don't copy its sentences: rewrite them as dialogue.
- Don't present claims about a company's internal systems as fact unless they are widely and
  publicly documented (e.g. Uber's H3, Netflix Open Connect, Google Spanner). Otherwise hedge
  ("A design like this would…").
- Keep the content technology-agnostic where the question allows it, and company-flavored
  where it's a company question (an Uber question can talk about cities and drivers).
- ASCII diagrams use only `+ - | > < v ^` and plain text. No Unicode box-drawing characters,
  no mermaid.
- Use US spelling, and spell out the word "versus" or use "vs" consistently in a file.

## Reference examples

- `common/01-url-shortener.md` (Easy)
- `uber/02-design-nearby-driver-search.md` (Medium)

Match their structure, depth and tone.
