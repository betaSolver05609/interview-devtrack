---
title: Design Outlook / Email System
summary: Accept, filter and store enterprise email for hundreds of millions of mailboxes, never losing an accepted message, with fast per-mailbox search and legal holds.
level: Hard
topics: [Message queues, Spam filtering, Search indexing, Sharding, Replication, Compliance]
---

## Clarify requirements

**Interviewer:** Let's design an enterprise email system like Outlook with Exchange Online behind it. Mail, plus calendar and contacts.

**You:** OK. Let me scope it. Email is the core: sending and receiving over SMTP, storing mailboxes, search, server-side rules and spam filtering. Should calendar and contacts be designed in depth, or just live in the same mailbox store?

**Interviewer:** Same store, light touch. Focus on mail.

**You:** Is this enterprise tenants only, consumers, or both? Enterprise brings compliance requirements like legal hold and retention.

**Interviewer:** Enterprise tenants. Compliance is a real requirement: legal hold, retention policies, eDiscovery.

**You:** What scale?

**Interviewer:** About 400 million mailboxes. Each gets around 100 inbound messages a day, before spam filtering.

**You:** What's the durability promise once we accept a message?

**Interviewer:** You tell me.

**You:** Once we return `250 OK` to the sending server, we own that message: the sender deletes its copy. So an accepted message must never be lost, even if the server that accepted it dies a second later. That means we only acknowledge after the message is durably stored in at least two places.

**Interviewer:** Agreed.

**You:** How fast should search be, and over what? One mailbox, or across an organization?

**Interviewer:** Users search their own mailbox, under a second. Compliance officers search across the whole tenant, and that can take minutes.

**You:** Last one: how quickly should a new message appear after it's accepted?

**Interviewer:** A few seconds.

**You:** So:

- **Functional:** send and receive over SMTP; store mail, calendar and contacts per mailbox; per-mailbox full-text search; server-side rules; spam, phishing and malware filtering; retention, legal hold and tenant-wide eDiscovery.
- **Non-functional:** zero loss after `250 OK`; delivery to the inbox within seconds; user search under 1 s; mailbox availability of 99.99%; filters that catch spam without many false positives, since a lost real email is worse than a missed spam.

**Interviewer:** That's it.

> **Coach:** Asking what `250 OK` commits you to is the email-specific question. It shows you know SMTP hands off responsibility, and it decides where the durability boundary is in your pipeline.

## Estimate scale

**You:** Let me work out the volume.

| Quantity | Working | Result |
|----------|---------|--------|
| Inbound attempts | 400M × 100 ÷ 86,400 | ~460k msgs/sec avg, ~1.5M peak |
| After edge filtering | assume ~50% rejected as spam at the edge | ~230k delivered/sec avg |
| Bytes delivered | 400M × 50 msgs × ~75 KB | ~1.5 PB/day |
| Stored mail | 400M mailboxes × ~10 GB used | ~4 EB |
| Search index | ~10–20% of mailbox size | several hundred PB |

**You:** So transport is a high-throughput pipeline, and it pays to reject spam as early as possible: every message dropped at the SMTP edge is one we don't scan deeply, store, index or replicate. Storage is exabytes, but every user operation is scoped to one mailbox, which is the natural unit for sharding, replication and the search index.

## API design

**You:** SMTP on the outside, and a client API for Outlook.

```text
SMTP (port 25, inbound from the internet; 587 for authenticated submission)

POST /v1/me/messages/send            { to, cc, subject, body, attachments }
  headers: Idempotency-Key
  -> 202 { messageId }

GET  /v1/me/folders/{id}/messages?cursor=...&top=50
GET  /v1/me/messages?search="quarterly report" from:alice
POST /v1/me/rules                    { conditions, actions, order }
GET  /v1/me/sync?deltaToken=...      (changes since last sync, for clients)
```

**You:** Send is idempotent, because a phone on a bad connection will retry and a duplicate sent email is embarrassing. Clients sync with a delta token, so they fetch only changes.

## Data model

**You:** A mailbox is the unit of everything.

```text
mailbox     (mailbox_id, tenant_id, home_shard, quota, holds[])
folder      (mailbox_id, folder_id, parent_id, name)
item        (mailbox_id, item_id, folder_id, internet_msg_id, from, to,
             subject, received_at, flags, size, body_ref, conv_id)
blobs       (body_ref -> MIME body + attachments, in blob storage)
rules       (mailbox_id, rule_id, order, conditions, actions)
recoverable (mailbox_id, item_id, original, deleted_at, hold_reason)
```

**You:** Item metadata lives in a store partitioned by `mailbox_id`, with each mailbox wholly on one shard and that shard replicated to several copies across failure domains. Exchange documents this model publicly as Database Availability Groups, with multiple database copies and automatic failover. Bodies and attachments go into blob storage because they're large and immutable. Calendar events and contacts are items in special folders of the same mailbox.

## High-level design

**You:** Here's the overall shape.

```text
 internet MTAs           Outlook clients
     | SMTP                  | HTTPS / sync
     v                       v
 +------------+         +-----------+
 | Edge: IP   |         | Client API|-------------------+
 | reputation,|         +-----+-----+                   |
 | SPF/DKIM/  |               | submit                  | read / search
 | DMARC      |               v                         v
 +-----+------+         +-------------+         +----------------+
       |  accept        | Transport   |         | Mailbox shards |
       +--------------->| queues (2   |-------->| (replicated)   |
                        | copies)     | deliver | items + rules  |
                        +------+------+         +---+--------+---+
                               |                    |        |
                     content filter:                v        v
                     ML spam, malware,        Search index  Blob store
                     URL checks               (per mailbox)
```

**You:** **Inbound path:** a sending server connects to our MX. The edge checks IP reputation and blocklists, verifies the recipient exists, and rejects unknown recipients during the SMTP conversation, which avoids sending bounces to forged senders. It checks SPF, DKIM and DMARC. Then the message goes to the transport layer, which writes it to the queue on two servers before we return `250 OK`. Content filtering runs from the queue: the spam and phishing models, malware scanning and URL reputation. Delivery writes the item to the recipient's mailbox shard, runs the mailbox's server-side rules, and triggers indexing and a push to connected clients.

**You:** **Outbound path:** the client submits through the API, the message is written to the sender's Sent Items and the transport queue, then signed with DKIM and relayed to the recipient's MX. If the remote server is down, we retry with exponential backoff for up to about two days, then return a non-delivery report.

**Interviewer:** Why run rules on the server, not in the Outlook client?

**You:** Because the user's laptop may be closed for a week, and their phone needs to see the inbox already sorted. Rules run at delivery time, in order, with simple conditions on headers and content and actions like move, flag, forward or delete. Two guards: a cap on rule count and complexity per mailbox, so one user can't make delivery slow, and loop detection on forwarding, using a header we stamp, so two mailboxes forwarding to each other don't loop forever.

## Deep dive: Transport durability and spam filtering

**Interviewer:** Let's go deeper on the pipeline. How do you guarantee no loss, and how does filtering fit?

**You:** Durability first. When the edge hands a message to transport, the receiving transport server writes it to its local queue and sends a copy to a second transport server, ideally in another failure domain. Only when both have it do we reply `250 OK`. The primary keeps a "shadow" record: if it confirms delivery to the mailbox, it tells the secondary to discard its copy. If the primary dies, the secondary notices the missing heartbeat and delivers the message itself. Exchange calls a similar mechanism shadow redundancy. Delivery to the mailbox is idempotent on `internet_msg_id` plus recipient, so a rare double delivery after failover collapses into one item.

**Interviewer:** And the spam filter?

**You:** It's layered from cheapest to most expensive, so most junk dies early.

| Layer | Cost | Catches |
|-------|------|---------|
| Connection: IP reputation, blocklists, rate limits | microseconds | most botnet spam |
| Authentication: SPF, DKIM, DMARC | ms | spoofed senders, especially of our own domains |
| Content ML: text, headers, sender history | ~10 ms | spam and phishing that passes the above |
| Malware: signatures, attachment sandboxing | seconds | malicious attachments |
| URL reputation, time-of-click checks | at click time | links that turn malicious after delivery |

**You:** The content model uses features like sender reputation, how this tenant has interacted with this sender, lookalike domains, and phishing cues in the text. User actions such as "report junk" and "not junk" feed labels back for retraining, weighted so one user can't poison the model.

**Interviewer:** Sandboxing attachments takes seconds or minutes. Doesn't that break your "inbox in seconds" goal?

**You:** For the small share of messages with risky attachment types, yes, so we deliver the message with the attachment replaced by a placeholder, detonate it in parallel, and swap the real attachment in when it's cleared. Everything else goes straight through. And because we keep a reference to every delivered message, if a campaign is identified as phishing an hour later, we can pull already-delivered copies out of all mailboxes in the tenant.

**Interviewer:** What's your stance on false positives?

**You:** Asymmetric. A missed invoice costs far more than a spam in the inbox, so uncertain messages go to the Junk folder, not get deleted, and the threshold is tuned per tenant. Quarantine is for high-confidence phishing and malware only.

> **Coach:** Ordering filters by cost is the key idea: it's how you afford expensive checks at 1.5M messages a second. Say what fraction each layer removes and why the expensive ones see only what's left.

## Deep dive: Search and compliance

**Interviewer:** How does search work across 4 exabytes?

**You:** Almost never across 4 exabytes. A user searches only their own mailbox, so I'd build a **per-mailbox inverted index**, stored with the mailbox's shard, partitioned the same way. A query touches one shard and one small index, which is easy to keep under a second. The index is updated asynchronously after delivery, usually within seconds. For the newest items not yet indexed, the search service also scans the recent items in the database directly and merges them, so a message that just arrived is still findable.

**Interviewer:** And eDiscovery across a whole tenant with 200,000 mailboxes?

**You:** That's a fan-out batch job, not an interactive query. The compliance service creates a job, fans out to every mailbox shard holding that tenant's mailboxes, runs the query against each mailbox index in parallel with a concurrency limit, and writes matches to a results store for review and export. Minutes is fine, and the concurrency limit protects interactive users on those shards.

**Interviewer:** A user under legal hold deletes an email and empties their deleted items. What happens?

**You:** From the user's view it's gone. But the delete moves the item into a hidden **recoverable items** area of the mailbox. A hold, whether litigation hold or a retention policy, prevents that area from being purged. Edits under hold also keep the original as a copy. Compliance searches include recoverable items. When the hold is lifted, normal retention rules apply and a background job purges expired items. Retention policies also work forward: "delete after 7 years" or "keep for 7 years" are applied by a background job, using item age and labels.

**Interviewer:** Mailboxes grow forever under hold. How do you handle storage?

**You:** Tiering. Old items move to an archive mailbox on cheaper storage, still searchable but slower. Bodies in blob storage move to cooler tiers automatically by age. Hot metadata stays on fast storage because that's what every folder view reads.

## Bottlenecks and trade-offs

**You:** Where it strains:

- **Spam floods:** a botnet campaign can multiply inbound volume. The edge rate-limits by IP and sending network, so the flood is mostly rejected before it costs anything.
- **Large distribution lists:** one message to a 100,000-person list becomes 100,000 deliveries. Transport expands lists in batches and stores the body blob once, with each recipient's item referencing it.
- **Hot mailboxes:** shared mailboxes like `support@` get heavy traffic. They can be moved to a dedicated shard.
- **Shard failure:** a database copy in another failure domain is promoted automatically; transport queues hold mail during the switchover, so nothing is lost and delivery is just delayed.
- **Monitoring:** queue depth and age per transport server, delivery latency p99, spam false-positive and false-negative rates from user reports, index lag, and replication lag on mailbox copies.

**You:** The trade-offs: acknowledge only after two durable copies, adding a few ms to every SMTP transaction; per-mailbox indexes, making tenant-wide search slow but user search fast; junk folder over deletion, letting some spam through to avoid losing real mail.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: an SMTP edge that rejects cheaply, transport queues that only acknowledge after two copies, layered filtering, and mailboxes as the unit of sharding, replication, search and compliance, with recoverable items making legal hold work. With more time I'd add a focused inbox that ranks what matters using interaction history, attachment dedup across a tenant to cut storage, and automatic phishing remediation across tenants when a campaign is confirmed in one.

**Interviewer:** Good.

## Cheat sheet

- **Core idea:** mailbox is the unit of sharding, replication, search index and compliance.
- **Numbers:** ~460k inbound msgs/sec avg, 1.5M peak; ~1.5 PB/day delivered; ~4 EB stored.
- **Durability:** reply `250 OK` only after the message is on two transport servers; delivery is idempotent on message ID + recipient.
- **Spam:** filter cheapest first: IP reputation, SPF/DKIM/DMARC, content ML, sandbox, time-of-click URLs.
- **Rules:** server-side at delivery, capped and loop-protected.
- **Search:** per-mailbox index colocated with the mailbox; eDiscovery is a fan-out batch job.
- **Compliance:** deletes go to recoverable items; holds block purging.
- **Trap:** one giant global search index, or deleting spam outright instead of sending it to Junk.
