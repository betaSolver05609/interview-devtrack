---
title: Design Fare Calculation / Billing
summary: Compute trip fares from distance, time, surge, tolls and taxes so every number is reproducible, explainable on a receipt and correctable without rewriting history.
level: Medium
topics: [Rules engines, Versioning, Audit logging, Idempotency, Event-driven architecture]
---

## Clarify requirements

**Interviewer:** Let's design fare calculation and billing for a ride-hailing app. Given a trip, compute what the rider pays: base fare, distance, time, surge, tolls, taxes. Then produce a receipt.

**You:** First question: is the price shown upfront when the rider requests, or metered and only known at the end?

**Interviewer:** Mostly upfront. The rider sees a price before requesting, and that's what they pay unless the trip changes a lot. Some markets still use metered fares.

**You:** That changes the design a lot. We need two computations: a quote at request time, and a final fare at trip end that either honors the quote or recomputes. What counts as "changes a lot"?

**Interviewer:** Destination changed, extra stops, or the actual route was much longer or shorter than planned. You pick the thresholds.

**You:** Where do the inputs come from? Is surge a multiplier I read from a pricing service, and do tolls come from a database or from the driver?

**Interviewer:** Surge comes from a separate service. Tolls you'd infer from the route against a toll-zone database. Taxes and fees vary by city, state and airport.

**You:** What about corrections? Who can change a fare after the trip, and does the driver's pay change too?

**Interviewer:** Support agents, and some automatic rules, like refunding when the driver took a bad route. Yes, driver earnings may need adjusting, but that's another team's system. You just emit the change.

**You:** And how long must we be able to explain a fare?

**Interviewer:** Years. Regulators and disputes can ask about any trip.

**You:** Here's my summary.

- **Functional:** quote a fare at request time for each product; compute the final fare at trip end, honoring the quote unless the trip deviated; apply base, distance, time, surge, tolls, fees and taxes per city; generate an itemized receipt; support disputes and corrections by agents and automated rules; record a full audit trail of fares and pricing-rule changes.
- **Non-functional:** quotes in under ~100 ms p99, since they sit on the request path; final fare must never block trip completion; every fare reproducible from stored inputs and rule versions; integer money math with defined rounding; corrections never overwrite history.

**Interviewer:** That's right.

> **Coach:** Asking "upfront or metered?" first is what separates people who know the domain. It splits the problem into a latency-sensitive quote and a correctness-sensitive final fare.

## Estimate scale

**You:** Assume 25 million trips a day.

| Quantity | Working | Result |
|----------|---------|--------|
| Final fares | 25M ÷ 86,400 s | ~300 / sec avg, ~1,000 / sec peak |
| Quotes | ~10 app sessions per trip × ~4 products | ~1B / day, ~12k / sec avg, ~40k peak |
| Fare records | 25M × ~3 KB (inputs, breakdown, versions) | ~75 GB / day, ~27 TB / year |
| Disputes | ~1% of trips | ~250k / day |

**You:** The quote path is where the load is: tens of thousands a second, latency-sensitive, but stateless. The final fare path is small in volume but must be exactly right. Disputes at 250k a day mean the correction workflow has to be mostly automated, or we'd need thousands of agents.

## API design

**You:** Three calls matter.

```text
POST /v1/quotes
  { "riderId": ..., "pickup": {lat,lng}, "dropoff": {lat,lng},
    "products": ["economy","xl"] }
  -> 200 { "quotes": [ { "quoteId": "q_9", "product": "economy",
            "amount": 2350, "currency": "USD", "expiresAt": ... } ] }

POST /v1/trips/{tripId}/fare          (trip service, at trip end)
  { "quoteId": "q_9", "actualRouteId": ..., "endedAt": ... }
  -> 200 { "fareId": "f_1", "version": 1, "total": 2350,
           "breakdown": [...], "ruleVersion": "nyc-2026-11-03" }

POST /v1/fares/{fareId}/adjustments
  { "reasonCode": "ROUTE_INEFFICIENCY", "actor": "agent_77",
    "lines": [ { "type": "distance", "delta": -400 } ],
    "idempotencyKey": ... }
  -> 201 { "fareId": "f_1", "version": 2, "total": 1950 }
```

**You:** The quote ID is signed and stored so the final fare can't be computed against a price the rider never saw. The fare call is idempotent per `tripId`: retries return version 1 rather than computing again.

## Data model

**You:** The key idea is that a fare is a pure function of stored inputs.

```text
pricing_rules  (city_id, product, version, effective_from, definition JSON,
                created_by, approved_by)
quotes         (quote_id, rider_id, product, inputs_snapshot, surge_multiplier,
                rule_version, amount, expires_at)
fares          (fare_id, trip_id UNIQUE, current_version, currency)
fare_versions  (fare_id, version, total, breakdown JSON, inputs_hash,
                rule_version, reason_code, actor, created_at)
fare_events    (append-only audit: fare_id, event, payload, actor, ts)
```

**You:** Fares and versions go in a relational store such as Postgres, sharded by `trip_id`, because the access is "get this trip's fare and its history" and corrections need transactions. Quotes are short-lived and high-volume, so they go in a key-value store with a TTL of an hour or so, keyed by `quote_id`. Pricing rules are small, versioned rows that every calculator caches in memory. The audit events also stream to cheap long-term storage for the multi-year retention.

## High-level design

**You:** Here's the overall shape.

```text
 rider app                         trip service (trip ended)
     | quote                               |
     v                                     v
 +---------------+  surge   +---------------------------+
 | Quote service |<---------| Fare calculator (library) |
 +-------+-------+  snapshot| pure f(inputs, rules)     |
         |                  +-------------+-------------+
         v                                |
   quote store (KV, TTL)                  v
                                 +------------------+   +--------------+
   pricing rules (versioned) --> | Fare service     |-->| fares DB     |
   toll zones, tax tables        | (final + adjust) |   | (versions)   |
                                 +--------+---------+   +--------------+
                                          | fare.finalized / adjusted
                                          v
                                       Kafka
                       +------------------+------------------+
                       v                  v                  v
                 Receipt service   Payments (charge /  Driver earnings,
                 (PDF / email)     refund delta)       audit archive
```

**You:** **Quote path:** the quote service gets a route estimate from routing, reads the current surge multiplier for the pickup area, loads the city's active rule version from memory, and runs the calculator. It stores the quote with its full input snapshot and returns a signed quote ID.

**You:** **Final path:** at trip end, the trip service calls the fare service with the quote ID and the actual route. The service map-matches the GPS trace into a route, detects tolls by intersecting it with toll-zone geometries, and checks for deviation. If there's no material deviation, the final fare is the quote, plus tolls and fees that weren't knowable upfront. If there is, it recomputes using actual distance and time but the surge multiplier from the quote, since the rider agreed to that. It writes version 1 and publishes `fare.finalized`. Payments, receipts and driver earnings all consume that event.

**Interviewer:** Why does surge come from the quote and not from the time the trip ended?

**You:** Because the rider accepted a price at a given surge. If surge rose during the trip and we used it, riders would be charged for something they never saw. Locking it at quote time is fairer and makes the fare reproducible: the surge value is an input we stored, not something we look up again.

**Interviewer:** What if the fare service is down when a trip ends?

**You:** Trip completion doesn't wait for it. The trip service writes "trip ended" and emits an event. The fare service consumes it, and the rider sees "calculating fare" for a moment at worst. Because the computation is idempotent per trip, a replayed event produces the same version 1.

> **Coach:** Decoupling "trip ended" from "fare computed" is what makes the non-functional requirement "never block trip completion" real rather than a wish.

## Deep dive: Pricing rules engine and accuracy

**Interviewer:** Let's go deeper on the rules engine. How do you represent and evaluate rules?

**You:** Three options.

| Option | Pros | Cons |
|--------|------|------|
| Hard-coded per city | Fast, type-checked | Every price change is a deploy |
| General rules engine (Drools-style) | Very flexible | Hard to reason about, slow, ordering bugs |
| Fixed pipeline with data-driven parameters | Predictable, testable | New kinds of fee need code |

**You:** I'd use a fixed pipeline whose steps are code and whose parameters are data. The pipeline is the same everywhere:

1. Time and distance: `base + perKm × km + perMin × min`.
2. Apply the minimum fare.
3. Apply surge to the time-and-distance part only.
4. Add booking fee, airport and city surcharges.
5. Add tolls at cost.
6. Apply promotions.
7. Compute taxes per jurisdiction on the right taxable base.
8. Round once, at the end, per currency rules.

**You:** A city's rule version is a JSON document of parameters for those steps: rates, minimums, which fees apply, tax rates. Adding a new kind of fee is a code change. Changing a rate is a data change, which goes through approval and has an effective-from timestamp.

**Interviewer:** How do you keep calculations accurate?

**You:** Several things.

- **Integer arithmetic** in minor units, with intermediate results in a fixed-point decimal type and a single rounding step. Floats will eventually produce a receipt whose lines don't sum to the total.
- **Order of operations is explicit.** Whether tax applies before or after a promo is a legal question per jurisdiction, so it's a parameter of the tax step, not an accident of code order.
- **Versioning.** Each fare version records `rule_version` and a hash of its inputs. Replaying the calculator with them must reproduce the total exactly. We run this replay on a sample of fares every night as a regression test.
- **Shadow evaluation.** Before a new rule version goes live, we compute it in shadow on the last day's trips and diff against the current version. A rate change that should move fares by 5% but moves some by 40% gets caught before riders see it.

**Interviewer:** The GPS trace is noisy. How do you get distance right?

**You:** Raw GPS summed point to point over-counts in cities because of jitter. We snap the trace to the road network with a map-matching step, an HMM over candidate road segments is the standard approach, and measure along the matched route. If the trace has gaps, say a tunnel, we fill them with the routed path between the last good points. If more than some fraction is missing, the fare falls back to the planned route and flags the trip for review rather than guessing.

> **Coach:** "Round once, at the end" and "never floats" are small details that interviewers love, because they're where real billing bugs come from.

## Deep dive: Corrections, disputes and audit trail

**Interviewer:** A rider disputes a fare. Walk me through it.

**You:** The dispute arrives with a reason, say "driver took a long route". The workflow, which I'd run on a durable workflow engine such as Cadence or Temporal so long-running cases survive restarts, goes:

1. **Auto-check.** Compare actual distance with the planned route. If the actual route was more than, say, 20% longer and the driver didn't follow a reroute from navigation, auto-adjust the fare to the planned-route price. Most route and toll disputes are decided by rules like this.
2. **Agent review** for the rest, with the full fare history, input snapshot, map of the route and rule version on one screen.
3. **Adjustment.** Either path writes a new `fare_version` with a reason code and actor, never an edit of version 1. Agents have adjustment limits, for example up to $50, and above that a second approver is required.
4. **Side effects.** Publish `fare.adjusted` with the delta. Payments refunds or charges the difference; driver earnings decide whether the driver is affected; the receipt service issues a revised receipt marked as version 2.

**Interviewer:** What stops two adjustments racing, say an auto-rule and an agent at the same time?

**You:** Adjustments are written with an optimistic check on `current_version`: "create version 3 only if current is 2". The loser re-reads, sees the new total and decides whether its adjustment still applies. Each adjustment also carries an idempotency key, so a retried agent click doesn't refund twice.

**Interviewer:** And the audit trail?

**You:** There are two kinds of history. Fare history is the chain of versions, each with inputs, rule version, actor and reason, so we can answer "why did this rider pay $23.50 on 3 March" years later. Rule history is every pricing-rule version with who proposed and who approved it, because "who changed the airport fee" is as important as any single fare. Both are append-only, and every change event is also written to object storage in a write-once bucket for long-term retention, so even a database admin can't quietly rewrite it.

> **Coach:** "Corrections are new versions" is the same principle as reversal entries in accounting. Saying it plainly shows you understand why finance systems never update rows.

## Bottlenecks and trade-offs

**You:** Here's what could break.

- **Quote load:** ~40k/sec at peak. The calculator is pure and in-memory, so quote servers scale horizontally. The slow dependencies are routing and surge, so we cache surge per area for a few seconds and route estimates per origin-destination cell pair.
- **Rules cache staleness:** servers poll for new rule versions every few seconds. A rule takes effect at its `effective_from` timestamp, not on arrival, so all servers switch together even if one polls late.
- **Bad rule push:** shadow diffs plus staged rollout by city; rollback is just pointing back at the previous version.
- **Dependency outage at trip end:** if toll detection is down, finalize without tolls and post them as an adjustment later, rather than block.
- **Monitoring:** quote p99, fare-versus-quote deviation rate per city, dispute rate per city and per reason, replay mismatches (should be zero) and adjustment value per agent.

**You:** Trade-offs: the fixed pipeline gives up some flexibility for predictability; locking surge at quote time costs some revenue when surge rises mid-trip; storing full input snapshots costs storage but buys reproducibility.

## Wrap-up

**Interviewer:** What would you improve with more time?

**You:** To recap: a pure fare calculator runs a fixed pipeline over versioned, data-driven city rules. Quotes snapshot their inputs and lock surge, the final fare honors the quote unless the trip deviated, and every correction is a new version with an auditable reason, fanned out by event to payments, receipts and driver earnings. Next I'd add fare splitting between riders, predictive toll detection so tolls can be included in the upfront quote, and anomaly detection on adjustments to catch agents or rules that refund unusually often.

**Interviewer:** Good, let's stop there.

## Cheat sheet

- **Core idea:** fare = pure function(inputs snapshot, rule version); store both and any fare can be reproduced.
- **Two computations:** fast quote at request (~40k/sec peak) and exact final fare at trip end (~300/sec).
- **Upfront pricing:** final fare = quote unless destination or route changed materially; surge is locked from the quote.
- **Accuracy:** integer minor units, explicit order of operations, round once, map-matched distance.
- **Rules:** fixed pipeline, parameters as versioned data with effective-from timestamps, shadow-tested before rollout.
- **Corrections:** new fare versions with reason and actor, optimistic concurrency, deltas emitted to payments and earnings.
- **Trap:** recomputing a fare with today's rules or today's surge. Always use the stored version.
