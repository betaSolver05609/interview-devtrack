# Low Level Design (LLD) Refresher for Mid-Level Interviews

Target: 3–8 years of experience. LLD rounds test whether you can turn a vague problem ("design a parking lot") into **clean, extensible, working object-oriented code** in 45–60 minutes. Interviewers watch for: requirement clarification, sensible class boundaries, SOLID, appropriate (not excessive) patterns, concurrency awareness, and the ability to extend the design when requirements change.

Code samples are in **Java** (most common in LLD rounds). Everything translates directly to C#, Kotlin, Python, or TypeScript.

---

## 1. LLD vs. HLD

| | HLD (High Level Design) | LLD (Low Level Design) |
|---|---|---|
| Focus | Services, databases, queues, scaling | Classes, interfaces, methods, relationships |
| Output | Architecture diagram, data flow, capacity estimates | Class diagram, code, design patterns |
| Questions | "Design Twitter" | "Design a parking lot / LRU cache / elevator" |
| Concerns | Throughput, availability, partitioning | Extensibility, cohesion, testability, thread safety |

---

## 2. OOP Fundamentals (Be Able to Explain With Examples)

| Pillar | Meaning | Interview-ready example |
|---|---|---|
| **Encapsulation** | Hide state; expose behavior via a narrow interface | `Account` keeps `balance` private; only `deposit()`/`withdraw()` enforce rules |
| **Abstraction** | Expose *what*, hide *how* | `PaymentProcessor.pay()` hides Stripe vs. PayPal details |
| **Inheritance** | "is-a" reuse of behavior | `Car extends Vehicle` (use sparingly) |
| **Polymorphism** | Same call, different behavior at runtime | `shape.area()` on `Circle` vs. `Rectangle` |

**Composition over inheritance:** inheritance couples you to the parent's implementation and creates rigid hierarchies. Prefer "has-a" (inject collaborators) plus interfaces. Example: instead of `ElectricSportsCar extends SportsCar extends Car`, use `Car` with an `Engine` strategy and a `DrivingMode` strategy.

**Other terms**
- **Association** (uses), **Aggregation** (has-a, child can outlive parent, e.g., `Team` has `Player`s), **Composition** (strong has-a, child dies with parent, e.g., `Order` has `OrderItem`s).
- **Abstract class vs. interface:** interface = contract/capability (multiple allowed); abstract class = shared state/partial implementation (single inheritance). Java 8+ interfaces can have default methods; still prefer interfaces for contracts.
- **Coupling vs. cohesion:** aim for **low coupling** (classes know little about each other) and **high cohesion** (a class does one focused thing).
- **Immutability:** make value objects immutable (`final` fields, no setters) → thread-safe, easier to reason about.
- **Tell, don't ask:** push behavior into the object that owns the data rather than pulling data out and deciding externally. Avoid anemic domain models (all getters/setters, logic in "service" blobs) unless a deliberate architecture choice.
- **Law of Demeter:** talk to immediate collaborators, avoid `a.getB().getC().doThing()`.

---

## 3. SOLID Principles

| Principle | One-liner | Violation smell | Fix |
|---|---|---|---|
| **S**ingle Responsibility | A class has one reason to change | `Invoice` calculates totals, prints PDFs, and saves to DB | Split: `Invoice`, `InvoicePrinter`, `InvoiceRepository` |
| **O**pen/Closed | Open for extension, closed for modification | Growing `if/else` or `switch` on type (`if type == "CREDIT"...`) | Strategy/polymorphism: new class, no edits to old code |
| **L**iskov Substitution | Subtypes must be usable wherever the base type is, without surprises | `Square extends Rectangle` breaks `setWidth/setHeight` expectations; subclass throws `UnsupportedOperationException` | Redesign the hierarchy; use composition or separate interfaces |
| **I**nterface Segregation | Many small, client-specific interfaces > one fat one | `Worker` interface with `work()` and `eat()` forces robots to implement `eat()` | Split into `Workable`, `Eatable` |
| **D**ependency Inversion | Depend on abstractions, not concretions; high-level policy shouldn't depend on low-level detail | `OrderService` does `new MySqlOrderRepo()` | Inject `OrderRepository` interface via constructor |

```java
// OCP + DIP example: adding a payment method doesn't touch CheckoutService
interface PaymentMethod { boolean pay(Money amount); }

class CardPayment implements PaymentMethod { public boolean pay(Money m) { /* ... */ return true; } }
class UpiPayment  implements PaymentMethod { public boolean pay(Money m) { /* ... */ return true; } }

class CheckoutService {
    private final PaymentMethod paymentMethod;                 // depends on abstraction
    CheckoutService(PaymentMethod paymentMethod) { this.paymentMethod = paymentMethod; }
    boolean checkout(Money total) { return paymentMethod.pay(total); }
}
```

**Other principles worth naming:** DRY, KISS, YAGNI (don't over-engineer for imagined requirements), Composition over Inheritance, Favor immutability, Fail fast, Principle of Least Astonishment.

---

## 4. Design Patterns (The Ones Interviews Actually Use)

### Creational

| Pattern | Use when | Sketch |
|---|---|---|
| **Singleton** | Exactly one instance (config, logger, registry) | Private constructor + static accessor. **Thread-safe forms:** enum singleton, holder idiom, or double-checked locking with `volatile`. Beware: global state hurts testability; prefer DI-managed singletons |
| **Factory Method / Simple Factory** | Creation logic varies by input/type; hide `new` | `VehicleFactory.create(type)` |
| **Abstract Factory** | Create families of related objects | `UIFactory` → `WindowsButton`+`WindowsCheckbox` vs. `MacButton`+`MacCheckbox` |
| **Builder** | Many optional params / complex construction | `new Pizza.Builder().size(L).cheese().build()`; produces immutable objects |
| **Prototype** | Clone expensive-to-create objects | `copy()` |

```java
// Thread-safe singleton (holder idiom)
public final class AppConfig {
    private AppConfig() {}
    private static class Holder { static final AppConfig INSTANCE = new AppConfig(); }
    public static AppConfig getInstance() { return Holder.INSTANCE; }
}
```

### Structural

| Pattern | Use when |
|---|---|
| **Adapter** | Make an incompatible interface fit (wrap a third-party SDK behind your interface) |
| **Decorator** | Add behavior dynamically by wrapping (coffee + milk + sugar; logging/caching wrappers) |
| **Facade** | Simple entry point over a complex subsystem |
| **Proxy** | Control access (lazy loading, caching, auth, rate limiting) |
| **Composite** | Treat individual objects and groups uniformly (file system: file/folder) |
| **Bridge** | Decouple abstraction from implementation (`Shape` × `Renderer`) |
| **Flyweight** | Share intrinsic state to save memory (chess piece types, text glyphs) |

### Behavioral

| Pattern | Use when | Typical LLD use |
|---|---|---|
| **Strategy** | Swap algorithms at runtime | Pricing, payment, routing, eviction policy, split strategy |
| **Observer** | One-to-many notification | Notification systems, pub/sub, UI events, stock tickers |
| **State** | Behavior changes with internal state | Vending machine, order status, ATM, traffic light, elevator |
| **Command** | Encapsulate a request as an object | Undo/redo, task queues, remote control |
| **Chain of Responsibility** | Pass request along handlers | Logger levels, validation pipeline, approval chain, ATM cash dispenser |
| **Template Method** | Fixed algorithm skeleton, customizable steps | Data importers, game turns |
| **Iterator** | Traverse without exposing structure | Custom collections |
| **Mediator** | Centralize complex interactions | Chat room, air-traffic control |
| **Memento** | Snapshot/restore state | Editor undo |
| **Visitor** | Add operations to a stable class hierarchy | Tax calculation across item types (use rarely) |

```java
// Strategy (pricing) — replaces if/else on vehicle type
interface PricingStrategy { Money calculate(Duration parked); }
class HourlyPricing implements PricingStrategy { /* ... */ }
class FlatRatePricing implements PricingStrategy { /* ... */ }

// Observer
interface OrderObserver { void onStatusChange(Order o); }
class Order {
    private final List<OrderObserver> observers = new CopyOnWriteArrayList<>();
    void subscribe(OrderObserver o) { observers.add(o); }
    void setStatus(Status s) { this.status = s; observers.forEach(o -> o.onStatusChange(this)); }
}

// State (vending machine)
interface MachineState { void insertCoin(VendingMachine m); void selectItem(VendingMachine m, String code); void dispense(VendingMachine m); }
class IdleState implements MachineState { /* insertCoin → m.setState(new HasMoneyState()) */ }
```

**Pattern discipline:** name a pattern only when it solves a real problem in the design. Over-patterning (a Factory for one class, a Singleton for everything) is a red flag. Say *why*: "I'm using Strategy here because pricing rules will change and I don't want to modify `ParkingLot` each time."

---

## 5. UML and Diagrams (What to Draw on a Whiteboard)

**Class diagram notation**
```
+------------------+
|   ClassName      |
+------------------+
| - privateField   |   - private, + public, # protected
| + publicField    |
+------------------+
| + method(): Type |
+------------------+
```

| Relationship | Notation | Meaning |
|---|---|---|
| Inheritance | solid line, hollow triangle | `Car` is-a `Vehicle` |
| Interface implementation | dashed line, hollow triangle | `CardPayment` implements `PaymentMethod` |
| Association | solid line | `Customer` uses `Order` |
| Aggregation | hollow diamond | `Team` has `Player` (independent lifecycle) |
| Composition | filled diamond | `Order` owns `OrderItem` |
| Dependency | dashed arrow | `Service` uses `Util` temporarily |

Also know: **sequence diagram** (object interactions over time, good for the "park a vehicle" flow), **state diagram** (for State pattern problems), **use case diagram** (actors and goals).

---

## 6. The LLD Interview Framework (Follow This Every Time)

**Step 1: Clarify requirements (3–5 min).** Ask:
- Who are the actors/users? What are the core use cases (MVP) vs. out of scope?
- Scale/constraints: single machine or distributed? Concurrent users? Thread safety needed?
- Rules/policies: pricing, limits, priorities, failure behavior?
- Extensibility hints: "What might change later?" (new vehicle types, payment methods, eviction policies)
- Persistence needed or in-memory only?

**Step 2: Identify entities and relationships (5 min).** Underline nouns → classes; verbs → methods; adjectives/types → enums or strategies. Sketch a rough class diagram.

**Step 3: Define APIs / interfaces (5 min).** Public methods of the main facade/service class: signatures, inputs, outputs, exceptions.

**Step 4: Choose patterns where justified (3 min).** Strategy for varying policy, State for lifecycles, Observer for notifications, Factory for creation, etc.

**Step 5: Write core code (20–25 min).** Prioritize the main flow; keep classes small; use enums, interfaces, dependency injection; skip boilerplate (say "getters omitted").

**Step 6: Handle concurrency and edge cases (5 min).** Locks, atomics, idempotency, invalid input, resource exhaustion.

**Step 7: Discuss extensibility and testing (3–5 min).** "If we add EV charging, I'd add a new `SpotType` and `ChargingStrategy` without changing existing classes." Mention unit-testable design via DI.

**Communication habits:** think aloud, state trade-offs, write compilable-looking code, name things well, and don't go silent for more than a minute.

---

## 7. Concurrency Essentials for LLD

| Concept | Key points |
|---|---|
| **Race condition** | Two threads read-modify-write shared state → lost update. Fix with atomicity |
| **`synchronized`** | Intrinsic lock on object/class; simple, reentrant; coarse |
| **`ReentrantLock`** | Explicit lock/unlock (`try/finally`), `tryLock`, fairness, multiple `Condition`s |
| **`ReadWriteLock`** | Many readers or one writer; good for read-heavy caches |
| **`volatile`** | Visibility + ordering, **not** atomicity (`count++` still unsafe) |
| **Atomics** | `AtomicInteger/AtomicLong/AtomicReference` — lock-free CAS operations |
| **Concurrent collections** | `ConcurrentHashMap` (use `compute`, `merge`, `putIfAbsent` for atomic compound ops), `CopyOnWriteArrayList` (read-heavy), `BlockingQueue` (producer–consumer) |
| **Executors** | `ExecutorService`, thread pools, `ScheduledExecutorService`; avoid unbounded `new Thread()` |
| **Deadlock** | Four conditions: mutual exclusion, hold-and-wait, no preemption, circular wait. Prevent by **consistent lock ordering**, `tryLock` with timeout, minimizing lock scope |
| **Producer–consumer** | `BlockingQueue` (`put`/`take`) or `wait/notify`/`Condition` |
| **Immutability** | The easiest thread-safety strategy |
| **Check-then-act** | `if (!map.containsKey(k)) map.put(k, v)` is a race even with a concurrent map → use `putIfAbsent`/`computeIfAbsent` |

```java
// Atomic compound operation example
class Inventory {
    private final ConcurrentHashMap<String, AtomicInteger> stock = new ConcurrentHashMap<>();

    boolean reserve(String sku, int qty) {
        AtomicInteger s = stock.get(sku);
        if (s == null) return false;
        while (true) {                               // CAS loop
            int cur = s.get();
            if (cur < qty) return false;
            if (s.compareAndSet(cur, cur - qty)) return true;
        }
    }
}
```

**Interview line:** "I'll make the shared state private, guard each invariant with one lock (or use atomics/concurrent structures), keep critical sections short, and avoid holding a lock while calling external code."

---

## 8. Good Class Design Heuristics

1. **Use enums** for fixed sets (`VehicleType`, `SpotType`, `OrderStatus`), and give enums behavior when natural.
2. **Value objects** (`Money`, `Location`, `TimeRange`) instead of primitives: avoids primitive obsession and centralizes validation. Never use `double` for money (`BigDecimal` / integer minor units).
3. **Keep IDs and generation separate** (e.g., `IdGenerator` / UUID) for testability.
4. **Facade/service entry point:** one class (`ParkingLot`, `ElevatorController`, `Splitwise`) that exposes the use cases; entities hold their own invariants.
5. **Repository interface** for persistence even if the in-memory implementation is a `HashMap`. Shows you thought about storage swapping.
6. **Inject dependencies** (clock, id generator, strategies) → deterministic tests.
7. **Use `Clock`** instead of `System.currentTimeMillis()` directly where time logic matters.
8. **Validate at boundaries**, throw meaningful custom exceptions (`SpotUnavailableException`) rather than returning null/magic values.
9. **Prefer `Optional`** for "might not exist" returns.
10. **Avoid god classes** (>300 lines or >7 responsibilities), and avoid deep inheritance (>2–3 levels).
11. **Design for the next requirement**, but don't implement it (YAGNI): leave a seam (interface) rather than speculative code.
12. **Equality and hashing:** override `equals/hashCode` together for value objects/keys.

---

## 9. Common Code Smells and Their Refactors

| Smell | Refactor |
|---|---|
| Giant `switch` on type | Polymorphism / Strategy / Factory |
| Class with many unrelated methods | Split by responsibility (SRP) |
| Subclass overriding to throw/no-op | Rework hierarchy; interface segregation |
| Constructor with 8+ params | Builder / parameter object |
| Static utility everywhere | Inject collaborators; keep pure functions only |
| Boolean flags changing behavior (`process(data, true, false)`) | Separate methods or Strategy |
| Public mutable fields | Encapsulate; immutability |
| Singleton used as global grab-bag | DI |
| Primitive obsession (`String phone`) | Value object |
| Deep `null` checks | `Optional`, Null Object pattern |

---

## 10. Typical LLD Problem Catalog and the Patterns They Test

| Problem | Core ideas / patterns |
|---|---|
| Parking Lot | Entities, Strategy (pricing, spot allocation), Factory, concurrency on spot allocation |
| LRU / LFU Cache | HashMap + doubly linked list, O(1) ops, thread safety, eviction Strategy |
| Rate Limiter | Strategy (token bucket, sliding window), concurrency, per-key state |
| Elevator System | State, Strategy (scheduling), Observer/Command, concurrency |
| Vending Machine / ATM | State pattern, Chain of Responsibility (cash dispensing) |
| Tic-Tac-Toe / Chess | Board, Player, game rules; Strategy; Command for undo |
| Library / Hotel / Movie Booking | Entities, booking concurrency, seat locking, Observer for notifications |
| Splitwise | Strategy (split types), balance graph simplification |
| Logger framework | Singleton, Chain of Responsibility, Strategy (appenders), Observer |
| Notification System | Observer, Strategy/Factory (channels), retries, templates |
| Pub/Sub / Message Queue | Observer, BlockingQueue, thread pools |
| Task Scheduler / Job Executor | Priority queue, `ScheduledExecutorService`, Command |
| Cab Booking (Uber) | Strategy (matching, pricing), State (trip), Observer |
| URL Shortener | Encoding strategy, collision handling, repository |
| Text Editor / Undo-Redo | Command, Memento |
| File System | Composite |
| Shopping Cart / E-commerce | Decorator (discounts), Strategy (payment), State (order) |

---

## 11. Testing Mindset (Often a Follow-Up)

- **Unit tests** per class with fakes/mocks for collaborators (thanks to DI).
- Test **happy path, edge cases, invalid input, concurrency** (use `CountDownLatch`/`ExecutorService` to hammer shared state).
- **Deterministic time:** inject `Clock`.
- Prefer **state-based tests** over interaction-heavy mocks where possible.
- Mention **idempotency** and **retry** behavior for operations that may be repeated.

---

## 12. Rapid-Fire Cheat Sheet

| Question | Short answer |
|---|---|
| SOLID, one line each? | SRP: one reason to change; OCP: extend, don't modify; LSP: substitutable subtypes; ISP: small interfaces; DIP: depend on abstractions |
| Inheritance vs. composition? | Composition for flexibility; inheritance only for true is-a with stable hierarchy |
| Singleton problems? | Global state, hard to test, concurrency pitfalls; use DI-scoped singletons |
| Strategy vs. State? | Strategy: client picks an algorithm; State: object transitions itself between behaviors |
| Factory vs. Builder? | Factory: which type to create; Builder: how to construct a complex object step by step |
| Decorator vs. Proxy? | Decorator adds behavior; Proxy controls access, same interface |
| Adapter vs. Facade? | Adapter converts one interface to another; Facade simplifies a subsystem |
| Abstract class vs. interface? | Abstract class: shared state/code, single inheritance; interface: contract, multiple |
| `equals` without `hashCode`? | Breaks HashMap/HashSet behavior |
| Make a class immutable? | `final` class/fields, no setters, defensive copies, no leaking mutable internals |
| Prevent deadlock? | Lock ordering, timeouts (`tryLock`), smaller critical sections |
| Check-then-act race fix? | Atomic ops (`computeIfAbsent`, CAS) or lock covering both steps |
| Where to put business rules? | In domain objects/services depending on abstractions, not in controllers or DAOs |

---

## 13. Interview-Day Tips

1. **Never start coding immediately.** Spend the first 5 minutes on requirements and scope; write them down.
2. **Keep an MVP first,** then extend: it's better to have a working core than a half-finished grand design.
3. **Name classes and methods like a domain expert would.** Clear names are half the design.
4. **State patterns by purpose, not by name-dropping.**
5. **Handle failures explicitly:** what if no spot is free, the payment fails, or two users book the same seat?
6. **Mention thread safety proactively,** even if the interviewer doesn't ask, and name exactly which state is shared.
7. **Show extensibility with one concrete example** ("to add EV spots I add a `SpotType` and implement `ChargingStrategy`").
8. **Leave time for a walkthrough:** trace one end-to-end scenario against your classes.
9. **If stuck,** simplify: brute-force design first, refine after.
10. **Practice out loud on a whiteboard or plain editor** with no autocomplete: that's what the interview feels like.
