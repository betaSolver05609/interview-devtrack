# Low Level Design Interview: Questions and Answers (Mid-Level, 3–8 Years)

How to use this file:
- Pair with `lld_refresher.md`.
- **Try each problem yourself first** (15–25 minutes, on paper or a plain editor), then compare with the model answer.
- Model answers are *one good design*, not the only one. Interviewers care more about your reasoning, trade-offs, and extensibility than about matching this exactly.
- Code is Java; getters/setters and imports are mostly omitted for brevity. Translate freely to your language.
- Difficulty: ⭐ warm-up · ⭐⭐ standard · ⭐⭐⭐ hard.

**Contents**
1. Conceptual questions and answers (OOP, SOLID, patterns, concurrency)
2. Full design problems with solutions (Parking Lot, LRU Cache, Rate Limiter, Vending Machine, Elevator, Splitwise, Tic-Tac-Toe, Movie Booking, Notification System, Logger, Pub/Sub, Task Scheduler)
3. Additional problems with design outlines (Library, Cab Booking, ATM, Chess, File System, Text Editor)
4. Code review / refactoring questions
5. Practice plan and scoring rubric

---

# PART 1: CONCEPTUAL QUESTIONS AND ANSWERS

## OOP and Design Principles

**Q1 ⭐ Explain the four OOP pillars with a real example.**
**A:** *Encapsulation:* a `BankAccount` keeps `balance` private and exposes `deposit/withdraw` that enforce invariants (no negative balance). *Abstraction:* callers depend on a `PaymentGateway` interface, not Stripe specifics. *Inheritance:* `SavingsAccount` reuses `Account` behavior (use sparingly). *Polymorphism:* `account.calculateInterest()` runs the right implementation per account type without caller `if/else`.

**Q2 ⭐⭐ Composition vs. inheritance: when do you choose which?**
**A:** Default to composition. Inheritance couples the subclass to the parent's internals (fragile base class), creates deep rigid hierarchies, and only supports one axis of variation. Composition lets you swap behavior at runtime via injected collaborators (Strategy). Use inheritance only for a genuine, stable *is-a* relationship where the subclass honors the parent's full contract (LSP), e.g., a `Shape` hierarchy with `area()`.

**Q3 ⭐⭐ Explain each SOLID principle with a violation and a fix.**
**A:**
- **SRP:** `Report` that formats, emails, and persists itself changes for three reasons → split into `Report`, `ReportFormatter`, `ReportSender`, `ReportRepository`.
- **OCP:** `if (type == CREDIT) ... else if (type == UPI)` in checkout → introduce `PaymentMethod` interface; new method = new class, no edits.
- **LSP:** `Square extends Rectangle` where setting width also changes height breaks callers expecting independent dimensions → don't model as inheritance; use a `Shape` interface.
- **ISP:** a fat `Machine { print(); scan(); fax(); }` forces a basic printer to stub `fax()` → separate `Printer`, `Scanner`, `Fax` interfaces.
- **DIP:** `OrderService` constructing `new MySqlOrderRepository()` → depend on `OrderRepository` interface injected via constructor; swap in a fake for tests.

**Q4 ⭐⭐ What is the Liskov Substitution Principle violation you've seen most often?**
**A:** A subclass that throws `UnsupportedOperationException` or silently does nothing for an inherited method (e.g., `ReadOnlyList extends List` throwing on `add`), or strengthens preconditions/weakens postconditions. Fix by splitting the interface (`ReadableCollection` vs. `MutableCollection`) or using composition.

**Q5 ⭐⭐ Abstract class vs. interface: when to use each?**
**A:** Interface = a *capability/contract* that unrelated classes can implement (multiple allowed). Abstract class = shared *state and partial implementation* among closely related classes (single inheritance). In practice: define the contract as an interface, optionally provide an abstract base class with defaults/template steps. Default methods in interfaces help evolve APIs but shouldn't carry state.

**Q6 ⭐⭐ Aggregation vs. composition vs. association with examples.**
**A:** Association: `Doctor` treats `Patient` (just uses). Aggregation: `Department` has `Professor`s, who exist without the department. Composition: `House` has `Room`s; rooms don't outlive the house (owner controls lifecycle).

**Q7 ⭐⭐ What is tight vs. loose coupling and how do you reduce coupling?**
**A:** Tight coupling = a class knows concrete details of another (instantiates it, calls many of its methods). Reduce via interfaces, dependency injection, events/observers, and narrow public APIs; follow Law of Demeter.

**Q8 ⭐⭐ How do you make a class immutable in Java?**
**A:** `final` class (or private constructor + factory), `final` private fields, no setters, set all fields in the constructor, defensively copy mutable inputs/outputs (e.g., `List.copyOf`), don't leak `this` during construction. Benefits: thread safety, safe as map keys, easier reasoning.

**Q9 ⭐ Why override `hashCode` when overriding `equals`?**
**A:** Hash-based collections use `hashCode` to find the bucket and then `equals` to compare. Equal objects must have equal hash codes; otherwise `HashMap/HashSet` lookups fail (duplicates, missed entries).

**Q10 ⭐⭐ What is the difference between dependency injection, dependency inversion, and inversion of control?**
**A:** *Dependency Inversion* (DIP) is a principle: depend on abstractions. *Dependency Injection* is a technique: pass dependencies in (constructor/setter) rather than creating them inside. *IoC* is the broader idea that a framework/container controls object creation and flow (Spring). DI is one way to implement IoC and achieve DIP.

## Design Patterns

**Q11 ⭐⭐ Strategy vs. State: what's the difference?**
**A:** Both delegate behavior to an interchangeable object. *Strategy*: the **client** chooses an algorithm (pricing, sorting, eviction); strategies usually don't know about each other. *State*: the **object itself** transitions between states, each state defines behavior for the current phase and often triggers the next state (vending machine: Idle → HasMoney → Dispensing).

**Q12 ⭐⭐ Decorator vs. Proxy vs. Adapter vs. Facade.**
**A:** Decorator: same interface, **adds behavior** (stackable). Proxy: same interface, **controls access** (lazy load, caching, auth). Adapter: **converts** one interface to another expected one. Facade: **simplifies** a complex subsystem behind a new, simpler interface.

**Q13 ⭐⭐ Implement a thread-safe Singleton in Java and discuss pitfalls.**
**A:**
```java
// 1) Enum singleton (simplest, serialization- and reflection-safe)
public enum Config { INSTANCE; /* fields, methods */ }

// 2) Holder idiom (lazy, thread-safe via class-loading guarantees)
public final class Registry {
    private Registry() {}
    private static class Holder { static final Registry I = new Registry(); }
    public static Registry get() { return Holder.I; }
}

// 3) Double-checked locking (must be volatile)
public final class Cache {
    private static volatile Cache instance;
    private Cache() {}
    public static Cache get() {
        if (instance == null) {
            synchronized (Cache.class) { if (instance == null) instance = new Cache(); }
        }
        return instance;
    }
}
```
Pitfalls: missing `volatile` allows seeing a partially constructed object; singletons hide dependencies and hurt testability. Prefer DI-container-managed singletons.

**Q14 ⭐⭐ When would you use Builder, and how do you keep the result immutable?**
**A:** When a class has many optional parameters or needs validation across fields. The builder accumulates values; `build()` validates and calls a private constructor that assigns `final` fields.
```java
public final class HttpRequest {
    private final String url; private final String method; private final Map<String,String> headers; private final int timeoutMs;
    private HttpRequest(Builder b) { url=b.url; method=b.method; headers=Map.copyOf(b.headers); timeoutMs=b.timeoutMs; }
    public static class Builder {
        private String url; private String method="GET"; private final Map<String,String> headers=new HashMap<>(); private int timeoutMs=3000;
        public Builder url(String u){url=u;return this;}
        public Builder method(String m){method=m;return this;}
        public Builder header(String k,String v){headers.put(k,v);return this;}
        public Builder timeoutMs(int t){timeoutMs=t;return this;}
        public HttpRequest build(){ if(url==null) throw new IllegalStateException("url required"); return new HttpRequest(this); }
    }
}
```

**Q15 ⭐⭐ How would you implement undo/redo?**
**A:** Command pattern: each action is a `Command` with `execute()` and `undo()`. Keep two stacks (`undoStack`, `redoStack`). Executing a new command pushes to `undo` and clears `redo`. For large state, use Memento snapshots or store deltas.

**Q16 ⭐⭐ Chain of Responsibility: example and trade-offs.**
**A:** Each handler decides to process or pass to the next (logger levels, ATM note dispenser 2000→500→100, validation/approval pipelines). Pros: decouples sender/receiver, easy to reorder/add handlers. Cons: no guarantee a request is handled; harder to debug long chains.

**Q17 ⭐⭐ Observer pattern: pitfalls?**
**A:** Memory leaks if observers never unsubscribe (lapsed listener), unexpected ordering, synchronous observers blocking the publisher, exceptions in one observer breaking others, concurrent modification (use `CopyOnWriteArrayList` or snapshot). For heavy work, dispatch asynchronously via an executor/queue.

**Q18 ⭐⭐ Why is over-using patterns a problem?**
**A:** Patterns add indirection. Applying them without a real variation point (YAGNI) makes code harder to read and change. Use a pattern when you can name the specific change it protects against.

## Concurrency in LLD

**Q19 ⭐⭐ Explain `volatile` vs. `synchronized` vs. atomic classes.**
**A:** `volatile`: visibility and ordering of a single variable, **no atomicity** for compound ops (`count++`). `synchronized`: mutual exclusion + visibility, blocking. Atomics (`AtomicInteger`): lock-free atomic single-variable updates via CAS; good for counters and simple state; not for multi-variable invariants.

**Q20 ⭐⭐ What's wrong with this?**
```java
if (!map.containsKey(key)) { map.put(key, compute(key)); }   // ConcurrentHashMap
```
**A:** Check-then-act race: two threads can both see the key absent and both compute/put. Use `map.computeIfAbsent(key, this::compute)` (atomic per key; keep the function short and side-effect-free) or `putIfAbsent`.

**Q21 ⭐⭐ How do you avoid deadlocks?**
**A:** Acquire locks in a consistent global order (e.g., by account id when transferring), use `tryLock` with timeout and back off, minimize lock scope, don't call unknown/external code while holding a lock, prefer higher-level constructs (concurrent collections, immutability).
```java
void transfer(Account a, Account b, long amt) {
    Account first = a.id() < b.id() ? a : b, second = first == a ? b : a;
    synchronized (first) { synchronized (second) { a.debit(amt); b.credit(amt); } }
}
```

**Q22 ⭐⭐ Implement a bounded blocking queue (producer–consumer).**
**A:**
```java
class BoundedQueue<T> {
    private final Queue<T> q = new LinkedList<>();
    private final int cap;
    private final ReentrantLock lock = new ReentrantLock();
    private final Condition notFull = lock.newCondition(), notEmpty = lock.newCondition();
    BoundedQueue(int cap) { this.cap = cap; }

    void put(T t) throws InterruptedException {
        lock.lock();
        try { while (q.size() == cap) notFull.await(); q.add(t); notEmpty.signal(); }
        finally { lock.unlock(); }
    }
    T take() throws InterruptedException {
        lock.lock();
        try { while (q.isEmpty()) notEmpty.await(); T t = q.poll(); notFull.signal(); return t; }
        finally { lock.unlock(); }
    }
}
```
Key points: `while` (not `if`) to guard against spurious wakeups; unlock in `finally`; separate conditions avoid unnecessary wakeups. In production use `ArrayBlockingQueue`.

**Q23 ⭐⭐ How do you test thread-safety?**
**A:** Hammer the shared state with many threads (`ExecutorService` + `CountDownLatch` start gate), assert invariants after completion (e.g., total tickets sold = capacity), repeat many iterations, use stress/race tools (jcstress, ThreadSanitizer, `-ea`), and design for testability (inject executors/clocks).

---

# PART 2: FULL DESIGN PROBLEMS WITH SOLUTIONS

For every problem: **Requirements → Entities → Design decisions → Code → Concurrency → Extensions.**

---

## Problem 1: Parking Lot ⭐⭐

**Requirements (after clarification)**
- Multi-floor lot; spots of types `COMPACT`, `REGULAR`, `LARGE`; vehicles `MOTORCYCLE`, `CAR`, `TRUCK`.
- Entry issues a ticket with assigned spot; exit computes fee by duration and vehicle type; payment on exit.
- Handle "lot full"; support multiple entry/exit gates concurrently.
- Extensible: new spot/vehicle types (e.g., EV), different pricing, different allocation policies.

**Entities:** `Vehicle` (+ `VehicleType`), `ParkingSpot` (+ `SpotType`), `ParkingFloor`, `Ticket`, `ParkingLot` (facade), `SpotAllocationStrategy`, `PricingStrategy`, `Payment`.

**Key decisions**
- `ParkingLot` is the facade with `park(Vehicle)` / `unpark(ticketId)`.
- Strategy for **allocation** (nearest to entrance, lowest floor first) and **pricing** (hourly, per-vehicle-type, flat).
- Compatibility rules live in one place (`SpotType.canFit(VehicleType)`), not scattered `if`s.
- Spot occupation is atomic to avoid two cars getting the same spot.

```java
enum VehicleType { MOTORCYCLE, CAR, TRUCK }
enum SpotType {
    COMPACT, REGULAR, LARGE;
    boolean canFit(VehicleType v) {
        switch (this) {
            case COMPACT: return v == VehicleType.MOTORCYCLE;
            case REGULAR: return v == VehicleType.MOTORCYCLE || v == VehicleType.CAR;
            default:      return true;
        }
    }
}

class Vehicle {
    private final String plate; private final VehicleType type;
    Vehicle(String plate, VehicleType type) { this.plate = plate; this.type = type; }
    String plate() { return plate; } VehicleType type() { return type; }
}

class ParkingSpot {
    private final String id; private final SpotType type; private final int floor;
    private final AtomicBoolean occupied = new AtomicBoolean(false);
    ParkingSpot(String id, SpotType type, int floor) { this.id = id; this.type = type; this.floor = floor; }
    boolean canFit(Vehicle v) { return type.canFit(v.type()); }
    boolean tryOccupy()  { return occupied.compareAndSet(false, true); }   // atomic claim
    void release()       { occupied.set(false); }
    boolean isFree()     { return !occupied.get(); }
    String id() { return id; } int floor() { return floor; } SpotType type() { return type; }
}

class Ticket {
    private final String id = UUID.randomUUID().toString();
    private final Vehicle vehicle; private final ParkingSpot spot; private final Instant entryTime;
    Ticket(Vehicle v, ParkingSpot s, Instant t) { vehicle = v; spot = s; entryTime = t; }
    String id() { return id; } Vehicle vehicle() { return vehicle; } ParkingSpot spot() { return spot; } Instant entryTime() { return entryTime; }
}

interface SpotAllocationStrategy {
    Optional<ParkingSpot> allocate(List<ParkingFloor> floors, Vehicle v);   // must return an already-claimed spot
}

class FirstAvailableStrategy implements SpotAllocationStrategy {
    public Optional<ParkingSpot> allocate(List<ParkingFloor> floors, Vehicle v) {
        for (ParkingFloor f : floors)
            for (ParkingSpot s : f.spots())
                if (s.canFit(v) && s.tryOccupy()) return Optional.of(s);   // claim atomically
        return Optional.empty();
    }
}

interface PricingStrategy { long fee(Ticket t, Instant exit); }

class HourlyPricing implements PricingStrategy {
    private final Map<VehicleType, Long> ratePerHour;
    HourlyPricing(Map<VehicleType, Long> rates) { this.ratePerHour = Map.copyOf(rates); }
    public long fee(Ticket t, Instant exit) {
        long hours = Math.max(1, (long) Math.ceil(Duration.between(t.entryTime(), exit).toMinutes() / 60.0));
        return hours * ratePerHour.get(t.vehicle().type());
    }
}

class ParkingFloor {
    private final int number; private final List<ParkingSpot> spots;
    ParkingFloor(int number, List<ParkingSpot> spots) { this.number = number; this.spots = List.copyOf(spots); }
    List<ParkingSpot> spots() { return spots; }
}

class ParkingLot {
    private final List<ParkingFloor> floors;
    private final SpotAllocationStrategy allocation;
    private final PricingStrategy pricing;
    private final Clock clock;
    private final Map<String, Ticket> active = new ConcurrentHashMap<>();

    ParkingLot(List<ParkingFloor> floors, SpotAllocationStrategy a, PricingStrategy p, Clock clock) {
        this.floors = List.copyOf(floors); this.allocation = a; this.pricing = p; this.clock = clock;
    }

    Ticket park(Vehicle v) {
        ParkingSpot spot = allocation.allocate(floors, v).orElseThrow(() -> new NoSpotAvailableException(v.type()));
        Ticket t = new Ticket(v, spot, clock.instant());
        active.put(t.id(), t);
        return t;
    }

    long unpark(String ticketId) {
        Ticket t = active.remove(ticketId);                    // atomic: prevents double exit
        if (t == null) throw new InvalidTicketException(ticketId);
        long fee = pricing.fee(t, clock.instant());
        t.spot().release();
        return fee;
    }
}
class NoSpotAvailableException extends RuntimeException { NoSpotAvailableException(VehicleType t){ super("No spot for " + t);} }
class InvalidTicketException extends RuntimeException { InvalidTicketException(String id){ super("Invalid ticket " + id);} }
```

**Concurrency discussion:** `tryOccupy()` uses CAS so two gates can't claim the same spot; `active.remove` guarantees a ticket is redeemed once. Linear scan is fine for MVP.

**Extensions to discuss**
- *Faster allocation:* per-`SpotType` free-spot queues (`ConcurrentLinkedQueue`) per floor → O(1) allocate; release re-enqueues.
- *EV spots:* new `SpotType.EV` plus `ChargingSession`; `canFit` checks `vehicle.isElectric()`.
- *Pricing variants:* new `PricingStrategy` (free first 30 min, daily cap) with no changes to `ParkingLot` (OCP).
- *Display boards / notifications:* Observer on spot availability.
- *Payments:* `PaymentMethod` strategy; separate `PaymentService`.
- *Persistence:* `TicketRepository` interface.

**Common follow-up:** "How to prevent a motorcycle taking a LARGE spot when smaller ones exist?" → allocation strategy tries spot types in **best-fit order** (smallest compatible first).

---

## Problem 2: LRU Cache ⭐⭐

**Requirements:** `get(key)`, `put(key, value)` both **O(1)**; fixed capacity; evict **least recently used**; thread-safe; (extension) TTL, pluggable eviction policy.

**Design:** `HashMap<K, Node>` for O(1) lookup + **doubly linked list** ordered by recency (head = most recent, tail = least recent). Use sentinel head/tail nodes to avoid null checks.

```java
class LRUCache<K, V> {
    private static class Node<K, V> { K key; V val; Node<K, V> prev, next; Node(K k, V v){ key=k; val=v; } }

    private final int capacity;
    private final Map<K, Node<K, V>> map = new HashMap<>();
    private final Node<K, V> head = new Node<>(null, null), tail = new Node<>(null, null);
    private final ReentrantLock lock = new ReentrantLock();

    LRUCache(int capacity) {
        if (capacity <= 0) throw new IllegalArgumentException("capacity must be > 0");
        this.capacity = capacity; head.next = tail; tail.prev = head;
    }

    V get(K key) {
        lock.lock();
        try {
            Node<K, V> n = map.get(key);
            if (n == null) return null;
            moveToFront(n);                                   // a read mutates recency → needs the lock
            return n.val;
        } finally { lock.unlock(); }
    }

    void put(K key, V val) {
        lock.lock();
        try {
            Node<K, V> n = map.get(key);
            if (n != null) { n.val = val; moveToFront(n); return; }
            if (map.size() == capacity) {                     // evict LRU
                Node<K, V> lru = tail.prev;
                remove(lru); map.remove(lru.key);
            }
            n = new Node<>(key, val);
            map.put(key, n); addToFront(n);
        } finally { lock.unlock(); }
    }

    private void addToFront(Node<K, V> n) { n.next = head.next; n.prev = head; head.next.prev = n; head.next = n; }
    private void remove(Node<K, V> n)     { n.prev.next = n.next; n.next.prev = n.prev; }
    private void moveToFront(Node<K, V> n){ remove(n); addToFront(n); }
}
```
*Quick alternative (mention it):* `LinkedHashMap(capacity, 0.75f, true)` with `removeEldestEntry` override gives LRU in a few lines; wrap with `Collections.synchronizedMap`. Interviewers usually want the manual version.

**Concurrency discussion:** `get` mutates the list, so even reads need exclusion; a `ReadWriteLock` doesn't help directly. For higher throughput: **striped/segmented caches** (N independent LRU shards by `hash(key) % N`), or approximate LRU via batching access records (as Caffeine does).

**Extensions**
- *Pluggable eviction:* `EvictionPolicy<K>` interface (`onAccess`, `onInsert`, `evict`) → LRU/LFU/FIFO strategies.
- *TTL:* store `expiresAt` per entry; lazy expiry on `get` + periodic cleanup via `ScheduledExecutorService` (or a min-heap/delay queue by expiry).
- *Loading cache:* `get(key, loader)` using `computeIfAbsent`-like logic with per-key locking to prevent cache stampede.
- *Metrics:* hits/misses via `LongAdder`.
- *LFU:* `HashMap<key, node>` + `HashMap<freq, DoublyLinkedList>` + `minFreq` for O(1).

---

## Problem 3: Rate Limiter ⭐⭐

**Requirements:** `allowRequest(clientId)` returns true/false; configurable limit (e.g., 100 req/min per client); thread-safe; pluggable algorithms.

**Algorithms (state the trade-offs):**
| Algorithm | Pros | Cons |
|---|---|---|
| Fixed window counter | Simplest, O(1) memory | Burst at window boundary (2× limit) |
| Sliding window log | Exact | O(n) memory per client |
| Sliding window counter | Good approximation, O(1) | Approximate |
| **Token bucket** | Allows controlled bursts, O(1) | Needs refill math |
| Leaky bucket | Smooth output rate | Doesn't allow bursts |

```java
interface RateLimiter { boolean allow(String clientId); }

class TokenBucketLimiter implements RateLimiter {
    private static class Bucket {
        double tokens; long lastRefillNanos;
        Bucket(double tokens, long now) { this.tokens = tokens; this.lastRefillNanos = now; }
    }
    private final double capacity, refillPerNano;
    private final ConcurrentHashMap<String, Bucket> buckets = new ConcurrentHashMap<>();
    private final LongSupplier nanoClock;

    TokenBucketLimiter(int capacity, double refillPerSecond, LongSupplier nanoClock) {
        this.capacity = capacity; this.refillPerNano = refillPerSecond / 1_000_000_000.0; this.nanoClock = nanoClock;
    }
    TokenBucketLimiter(int capacity, double refillPerSecond) { this(capacity, refillPerSecond, System::nanoTime); }

    public boolean allow(String clientId) {
        long now = nanoClock.getAsLong();
        Bucket b = buckets.computeIfAbsent(clientId, k -> new Bucket(capacity, now));
        synchronized (b) {                                              // per-client lock → no global contention
            double elapsed = now - b.lastRefillNanos;
            b.tokens = Math.min(capacity, b.tokens + elapsed * refillPerNano);
            b.lastRefillNanos = now;
            if (b.tokens >= 1) { b.tokens -= 1; return true; }
            return false;
        }
    }
}

class SlidingWindowLogLimiter implements RateLimiter {
    private final int limit; private final long windowMillis;
    private final ConcurrentHashMap<String, Deque<Long>> logs = new ConcurrentHashMap<>();
    SlidingWindowLogLimiter(int limit, Duration window) { this.limit = limit; this.windowMillis = window.toMillis(); }

    public boolean allow(String clientId) {
        long now = System.currentTimeMillis();
        Deque<Long> q = logs.computeIfAbsent(clientId, k -> new ArrayDeque<>());
        synchronized (q) {
            while (!q.isEmpty() && now - q.peekFirst() >= windowMillis) q.pollFirst();   // drop expired
            if (q.size() < limit) { q.addLast(now); return true; }
            return false;
        }
    }
}
```

**Design notes**
- Per-key state in a `ConcurrentHashMap`, lock **per key** → clients don't block each other.
- Inject the clock for deterministic tests.
- *Memory growth:* evict idle clients (periodic cleanup or Caffeine `expireAfterAccess`).
- *Multiple rules* (per user, per IP, per endpoint): compose limiters (Chain/Composite); request allowed only if all allow (consider "check all, then consume" to avoid partial consumption).
- *Distributed setting (follow-up):* shared store (Redis) with atomic Lua script for token bucket / `INCR` + `EXPIRE` for fixed window; discuss clock skew and local+global hybrid for latency; failing open vs. closed.
- Return richer result (`allowed`, `remaining`, `retryAfter`) for HTTP `429` + `Retry-After` header.

---

## Problem 4: Vending Machine ⭐⭐ (State Pattern)

**Requirements:** select item, insert coins/notes, dispense item, return change, cancel/refund; handle out-of-stock; inventory refill by admin.

**Why State?** Valid actions depend on the current phase; avoids a giant `if (state == ...)` in every method.

**States:** `Idle` → (insert money) → `HasMoney` → (select item) → `Dispensing` → back to `Idle`. Cancel from `HasMoney` → refund → `Idle`.

```java
class Item { final String code; final String name; final int price; Item(String c, String n, int p){code=c;name=n;price=p;} }

class Inventory {
    private final Map<String, Item> items = new HashMap<>();
    private final Map<String, Integer> qty = new HashMap<>();
    void add(Item i, int q) { items.put(i.code, i); qty.merge(i.code, q, Integer::sum); }
    boolean available(String code) { return qty.getOrDefault(code, 0) > 0; }
    Item get(String code) { return items.get(code); }
    void decrement(String code) { qty.merge(code, -1, Integer::sum); }
}

interface VendingState {
    void insertMoney(VendingMachine m, int amount);
    void selectItem(VendingMachine m, String code);
    void cancel(VendingMachine m);
}

class VendingMachine {
    private VendingState state = new IdleState();
    private int balance;
    final Inventory inventory = new Inventory();

    synchronized void insertMoney(int a)  { state.insertMoney(this, a); }
    synchronized void selectItem(String c){ state.selectItem(this, c); }
    synchronized void cancel()            { state.cancel(this); }

    void setState(VendingState s) { this.state = s; }
    int balance() { return balance; }
    void addBalance(int a) { balance += a; }
    void deductBalance(int a) { balance -= a; }
    int refundAll() { int r = balance; balance = 0; return r; }
}

class IdleState implements VendingState {
    public void insertMoney(VendingMachine m, int amt) { m.addBalance(amt); m.setState(new HasMoneyState()); }
    public void selectItem(VendingMachine m, String code) { throw new IllegalStateException("Insert money first"); }
    public void cancel(VendingMachine m) { /* nothing to cancel */ }
}

class HasMoneyState implements VendingState {
    public void insertMoney(VendingMachine m, int amt) { m.addBalance(amt); }
    public void selectItem(VendingMachine m, String code) {
        Item item = m.inventory.get(code);
        if (item == null || !m.inventory.available(code)) throw new IllegalArgumentException("Item unavailable");
        if (m.balance() < item.price) throw new IllegalStateException("Insufficient funds: need " + (item.price - m.balance()) + " more");
        m.setState(new DispensingState());
        m.inventory.decrement(code);
        m.deductBalance(item.price);
        System.out.println("Dispensed " + item.name + ", change " + m.refundAll());
        m.setState(new IdleState());
    }
    public void cancel(VendingMachine m) { System.out.println("Refund " + m.refundAll()); m.setState(new IdleState()); }
}

class DispensingState implements VendingState {          // transient; rejects input while dispensing
    public void insertMoney(VendingMachine m, int a) { throw new IllegalStateException("Dispensing"); }
    public void selectItem(VendingMachine m, String c) { throw new IllegalStateException("Dispensing"); }
    public void cancel(VendingMachine m) { throw new IllegalStateException("Dispensing"); }
}
```

**Extensions:** change-making (greedy by denomination, with a `ChangeDispenser` using Chain of Responsibility; greedy fails for unusual coin systems → DP); payment strategies (card/UPI); admin mode as another state; low-stock `Observer`; state objects can be stateless singletons/enums to avoid allocation.

---

## Problem 5: Elevator System ⭐⭐⭐

**Requirements:** N elevators, M floors; hall calls (up/down) from floors; cab calls (destination) inside; dispatch requests to the best elevator; doors/movement states; handle concurrency.

**Entities:** `ElevatorController` (dispatcher), `Elevator` (state: `IDLE`, `MOVING_UP`, `MOVING_DOWN`, `MAINTENANCE`), `Request` (floor, direction), `Direction`, `DispatchStrategy`.

**Per-elevator scheduling (SCAN / "LOOK" algorithm):** keep two sorted sets: `upStops` (ascending) and `downStops` (descending). Continue in the current direction serving stops; when none remain, switch direction or go idle. This minimizes direction changes (like a disk arm).

**Dispatch strategy:** choose the elevator with the lowest "cost": prefer one already moving toward the request in the same direction; else the nearest idle; else the least loaded.

```java
enum Direction { UP, DOWN, IDLE }

class Elevator {
    private final int id;
    private int currentFloor = 0;
    private Direction direction = Direction.IDLE;
    private final TreeSet<Integer> upStops = new TreeSet<>();
    private final TreeSet<Integer> downStops = new TreeSet<>(Comparator.reverseOrder());

    Elevator(int id) { this.id = id; }

    synchronized void addStop(int floor) {
        if (floor == currentFloor) return;                           // already here: open doors
        if (floor > currentFloor) upStops.add(floor); else downStops.add(floor);
        if (direction == Direction.IDLE) direction = floor > currentFloor ? Direction.UP : Direction.DOWN;
    }

    synchronized void step() {                                       // advance one floor per tick
        switch (direction) {
            case UP:
                if (upStops.isEmpty()) { direction = downStops.isEmpty() ? Direction.IDLE : Direction.DOWN; return; }
                currentFloor++;
                if (upStops.remove(currentFloor)) openDoors();
                break;
            case DOWN:
                if (downStops.isEmpty()) { direction = upStops.isEmpty() ? Direction.IDLE : Direction.UP; return; }
                currentFloor--;
                if (downStops.remove(currentFloor)) openDoors();
                break;
            default: if (!upStops.isEmpty()) direction = Direction.UP; else if (!downStops.isEmpty()) direction = Direction.DOWN;
        }
    }

    synchronized int cost(int floor, Direction reqDir) {             // lower is better
        int distance = Math.abs(currentFloor - floor);
        if (direction == Direction.IDLE) return distance;
        boolean onTheWay = (direction == Direction.UP && floor >= currentFloor && reqDir == Direction.UP)
                        || (direction == Direction.DOWN && floor <= currentFloor && reqDir == Direction.DOWN);
        return onTheWay ? distance : distance + 100;                 // penalize elevators that must turn around first
    }

    private void openDoors() { /* door state machine: OPENING → OPEN (timer) → CLOSING */ }
    int id() { return id; }
}

interface DispatchStrategy { Elevator select(List<Elevator> elevators, int floor, Direction dir); }

class LowestCostStrategy implements DispatchStrategy {
    public Elevator select(List<Elevator> es, int floor, Direction dir) {
        return es.stream().min(Comparator.comparingInt(e -> e.cost(floor, dir))).orElseThrow();
    }
}

class ElevatorController {
    private final List<Elevator> elevators; private final DispatchStrategy strategy;
    ElevatorController(List<Elevator> e, DispatchStrategy s) { elevators = e; strategy = s; }

    void hallCall(int floor, Direction dir) { strategy.select(elevators, floor, dir).addStop(floor); }
    void cabCall(int elevatorId, int destination) { elevators.get(elevatorId).addStop(destination); }
    void tick() { elevators.forEach(Elevator::step); }              // driven by a scheduler thread
}
```

**Discussion points**
- Each `Elevator` could run its own thread/loop; the controller only enqueues requests (thread-safe per elevator via `synchronized` or a command queue).
- Add **weight/capacity** checks, **emergency stop**, **maintenance** state, **door** sub-state machine (State pattern), **peak-hour strategies** (up-peak: park idle cars at lobby), **zoning** for tall buildings.
- Observer for floor display panels; Command objects for requests (queue + audit).
- Edge cases: duplicate requests, a request at the current floor, direction reversal when the last stop is served, disabled elevator removed from dispatch.

---

## Problem 6: Splitwise (Expense Sharing) ⭐⭐

**Requirements:** users add expenses split among participants (**equal**, **exact amounts**, **percentages**); show who owes whom; show a user's balances; (bonus) simplify debts.

**Design:** `Expense` holds payer, amount, and a list of `Split` (user, amount) produced by a `SplitStrategy` (validates totals). `BalanceSheet` maintains `Map<userA, Map<userB, amount>>` (A owes B). Use integer minor units (paise/cents) to avoid floating-point errors.

```java
class User { final String id, name; User(String id, String name){ this.id=id; this.name=name; } }
record Split(User user, long amount) {}

interface SplitStrategy { List<Split> split(long total, List<User> participants, List<Double> values); }

class EqualSplit implements SplitStrategy {
    public List<Split> split(long total, List<User> users, List<Double> ignored) {
        int n = users.size(); long base = total / n, rem = total % n;
        List<Split> out = new ArrayList<>();
        for (int i = 0; i < n; i++) out.add(new Split(users.get(i), base + (i < rem ? 1 : 0)));   // distribute leftover paise
        return out;
    }
}
class ExactSplit implements SplitStrategy {
    public List<Split> split(long total, List<User> users, List<Double> amounts) {
        long sum = 0; List<Split> out = new ArrayList<>();
        for (int i = 0; i < users.size(); i++) { long a = Math.round(amounts.get(i)); sum += a; out.add(new Split(users.get(i), a)); }
        if (sum != total) throw new IllegalArgumentException("Exact amounts must sum to total");
        return out;
    }
}
class PercentSplit implements SplitStrategy {
    public List<Split> split(long total, List<User> users, List<Double> pct) {
        if (Math.abs(pct.stream().mapToDouble(d -> d).sum() - 100.0) > 1e-9) throw new IllegalArgumentException("Percentages must sum to 100");
        List<Split> out = new ArrayList<>(); long assigned = 0;
        for (int i = 0; i < users.size(); i++) {
            long a = (i == users.size() - 1) ? total - assigned : Math.round(total * pct.get(i) / 100.0);   // last user absorbs rounding
            assigned += a; out.add(new Split(users.get(i), a));
        }
        return out;
    }
}

class BalanceSheet {
    private final Map<String, Map<String, Long>> owes = new ConcurrentHashMap<>();   // debtor -> (creditor -> amount)

    synchronized void record(User payer, List<Split> splits) {
        for (Split s : splits) {
            if (s.user().id.equals(payer.id)) continue;
            owes.computeIfAbsent(s.user().id, k -> new HashMap<>()).merge(payer.id, s.amount(), Long::sum);
            net(s.user().id, payer.id);                                 // cancel opposite debts
        }
    }
    private void net(String a, String b) {                              // a owes b; b may owe a
        long ab = owes.getOrDefault(a, Map.of()).getOrDefault(b, 0L), ba = owes.getOrDefault(b, Map.of()).getOrDefault(a, 0L);
        if (ab == 0 || ba == 0) return;
        long m = Math.min(ab, ba);
        adjust(a, b, ab - m); adjust(b, a, ba - m);
    }
    private void adjust(String d, String c, long v) { if (v == 0) owes.get(d).remove(c); else owes.get(d).put(c, v); }
    synchronized Map<String, Long> balancesOf(String userId) { return Map.copyOf(owes.getOrDefault(userId, Map.of())); }
}

class ExpenseService {
    private final BalanceSheet sheet = new BalanceSheet();
    void addExpense(User payer, long total, List<User> participants, SplitStrategy s, List<Double> values) {
        sheet.record(payer, s.split(total, participants, values));
    }
}
```

**Simplify debts (bonus):** compute each person's **net balance** (total owed to them − total they owe). Put creditors (positive) in a max-heap and debtors (negative) in another; repeatedly match the largest debtor with the largest creditor, settle `min(|d|, c)`, push the remainder back. Produces at most `n − 1` transactions (not guaranteed minimal in general; minimizing is NP-hard).

**Extensions:** groups, currencies (exchange-rate service), expense edit/delete (reverse then re-apply), settle-up records, notifications via Observer, repository interfaces for persistence.

---

## Problem 7: Tic-Tac-Toe (N×N) ⭐

**Requirements:** two players alternate; detect win (row/col/diagonal) or draw; reject invalid moves; support N×N.

**Key insight:** O(1) win detection per move using counters: keep `rows[n]`, `cols[n]`, `diag`, `antiDiag` sums; player 1 adds +1, player 2 adds −1; a line is won when `|sum| == n`.

```java
class TicTacToe {
    private final int n;
    private final int[] rows, cols;
    private int diag, anti, moves;
    private final char[][] board;
    private boolean over;

    TicTacToe(int n) { this.n = n; rows = new int[n]; cols = new int[n]; board = new char[n][n]; }

    /** @return 0 = continue, 1 or 2 = winner, 3 = draw */
    synchronized int move(int r, int c, int player) {
        if (over) throw new IllegalStateException("Game over");
        if (r < 0 || c < 0 || r >= n || c >= n || board[r][c] != 0) throw new IllegalArgumentException("Invalid move");
        board[r][c] = player == 1 ? 'X' : 'O';
        int d = player == 1 ? 1 : -1;
        rows[r] += d; cols[c] += d;
        if (r == c) diag += d;
        if (r + c == n - 1) anti += d;
        moves++;
        if (Math.abs(rows[r]) == n || Math.abs(cols[c]) == n || Math.abs(diag) == n || Math.abs(anti) == n) { over = true; return player; }
        if (moves == n * n) { over = true; return 3; }
        return 0;
    }
}
```

**OO version for the interview:** `Game` (turn management, status), `Board`, `Player` (interface → `HumanPlayer`, `BotPlayer` with `MoveStrategy`: random/minimax), `Move` (command, enabling undo), `GameStatus` enum, `WinningStrategy` (Row/Column/Diagonal) for extensibility. Observer for UI updates.

---

## Problem 8: Movie Ticket Booking (BookMyShow) ⭐⭐⭐

**Requirements:** browse movies/theatres/shows; view seat map; select seats; **temporarily hold** seats during payment; confirm booking; release holds on timeout/failure; **no double booking** under concurrency.

**Entities:** `Movie`, `Theatre`, `Screen`, `Show`, `Seat`, `ShowSeat` (status per show), `Booking`, `Payment`, `User`.

**Seat state machine:** `AVAILABLE → LOCKED(holder, expiry) → BOOKED`; `LOCKED → AVAILABLE` on timeout/cancel.

**Concurrency design:** the contested resource is `ShowSeat`. Lock **per show** (or per seat set) and perform "check all requested seats are available, then lock them all" **atomically** so partial holds can't occur. Always lock seats in a deterministic order if using per-seat locks (avoid deadlocks).

```java
enum SeatStatus { AVAILABLE, LOCKED, BOOKED }

class ShowSeat {
    final String seatId; SeatStatus status = SeatStatus.AVAILABLE; String lockedBy; Instant lockExpiry;
    ShowSeat(String id) { seatId = id; }
}

class Show {
    private final Map<String, ShowSeat> seats = new HashMap<>();
    private final Clock clock; private final Duration holdTtl;
    Show(Collection<String> seatIds, Clock clock, Duration holdTtl) { seatIds.forEach(id -> seats.put(id, new ShowSeat(id))); this.clock = clock; this.holdTtl = holdTtl; }

    /** All-or-nothing hold. */
    synchronized boolean holdSeats(String userId, List<String> seatIds) {
        Instant now = clock.instant();
        for (String id : seatIds) {
            ShowSeat s = requireSeat(id);
            expireIfNeeded(s, now);
            if (s.status != SeatStatus.AVAILABLE) return false;      // abort before mutating anything
        }
        for (String id : seatIds) {
            ShowSeat s = seats.get(id);
            s.status = SeatStatus.LOCKED; s.lockedBy = userId; s.lockExpiry = now.plus(holdTtl);
        }
        return true;
    }

    synchronized boolean confirm(String userId, List<String> seatIds) {     // called after successful payment
        Instant now = clock.instant();
        for (String id : seatIds) {
            ShowSeat s = requireSeat(id);
            if (s.status != SeatStatus.LOCKED || !userId.equals(s.lockedBy) || now.isAfter(s.lockExpiry)) return false;
        }
        seatIds.forEach(id -> seats.get(id).status = SeatStatus.BOOKED);
        return true;
    }

    synchronized void release(String userId, List<String> seatIds) {
        for (String id : seatIds) { ShowSeat s = seats.get(id); if (s != null && s.status == SeatStatus.LOCKED && userId.equals(s.lockedBy)) reset(s); }
    }

    private void expireIfNeeded(ShowSeat s, Instant now) { if (s.status == SeatStatus.LOCKED && now.isAfter(s.lockExpiry)) reset(s); }
    private void reset(ShowSeat s) { s.status = SeatStatus.AVAILABLE; s.lockedBy = null; s.lockExpiry = null; }
    private ShowSeat requireSeat(String id) { ShowSeat s = seats.get(id); if (s == null) throw new IllegalArgumentException("No seat " + id); return s; }
}

class BookingService {
    private final PaymentGateway gateway;
    BookingService(PaymentGateway g) { gateway = g; }

    Booking book(Show show, String userId, List<String> seatIds, long amount) {
        if (!show.holdSeats(userId, seatIds)) throw new SeatsUnavailableException();
        try {
            if (!gateway.charge(userId, amount) || !show.confirm(userId, seatIds)) { show.release(userId, seatIds); throw new BookingFailedException(); }
            return new Booking(UUID.randomUUID().toString(), userId, seatIds);
        } catch (RuntimeException e) { show.release(userId, seatIds); throw e; }
    }
}
```

**Discussion**
- **Lazy expiry** (checked on access) is simple; also run a background sweeper if seat maps must reflect releases promptly.
- If the payment succeeds but `confirm` fails because the hold expired → **refund/compensation**. Mention idempotency keys for payment retries.
- **Lock granularity:** per-show lock is simple; at high scale shard by show, or use optimistic concurrency (version per seat) / DB row locks (`SELECT ... FOR UPDATE`) / Redis `SET NX EX` for distributed holds.
- Patterns: State (seat/booking lifecycle), Strategy (pricing: dynamic/peak, discounts), Observer (booking confirmation notifications), Facade (`BookingService`).

---

## Problem 9: Notification System ⭐⭐

**Requirements:** send notifications through multiple channels (Email, SMS, Push); user preferences per channel/type; templating; async delivery with retries; easy to add new channels.

**Design:** `NotificationService` (facade) → resolves channels from `UserPreferences` → renders via `TemplateEngine` → hands each to a `NotificationChannel` (Strategy) executed on a thread pool with **retry + backoff**. Observer or event bus triggers notifications from domain events.

```java
enum ChannelType { EMAIL, SMS, PUSH }

record Notification(String userId, String type, Map<String, String> params) {}

interface NotificationChannel {
    ChannelType type();
    void send(String userId, String message) throws DeliveryException;
}
class EmailChannel implements NotificationChannel { public ChannelType type(){ return ChannelType.EMAIL; } public void send(String u, String m) throws DeliveryException { /* SMTP/SES */ } }
class SmsChannel   implements NotificationChannel { public ChannelType type(){ return ChannelType.SMS;   } public void send(String u, String m) throws DeliveryException { /* provider API */ } }

interface PreferenceRepository { Set<ChannelType> enabledChannels(String userId, String notificationType); }
interface TemplateEngine { String render(String notificationType, ChannelType ch, Map<String, String> params); }

class NotificationService {
    private final Map<ChannelType, NotificationChannel> channels = new EnumMap<>(ChannelType.class);
    private final PreferenceRepository prefs; private final TemplateEngine templates;
    private final ScheduledExecutorService executor = Executors.newScheduledThreadPool(8);
    private static final int MAX_ATTEMPTS = 3;

    NotificationService(List<NotificationChannel> list, PreferenceRepository p, TemplateEngine t) {
        list.forEach(c -> channels.put(c.type(), c)); prefs = p; templates = t;
    }

    void notify(Notification n) {
        for (ChannelType ch : prefs.enabledChannels(n.userId(), n.type())) {
            NotificationChannel channel = channels.get(ch);
            if (channel == null) continue;
            String body = templates.render(n.type(), ch, n.params());
            executor.submit(() -> deliver(channel, n.userId(), body, 1));
        }
    }

    private void deliver(NotificationChannel c, String user, String body, int attempt) {
        try { c.send(user, body); }
        catch (DeliveryException e) {
            if (attempt >= MAX_ATTEMPTS) { /* send to dead-letter queue / log */ return; }
            long delayMs = (long) (200 * Math.pow(2, attempt));                       // exponential backoff
            executor.schedule(() -> deliver(c, user, body, attempt + 1), delayMs, TimeUnit.MILLISECONDS);
        }
    }
}
```

**Discussion:** new channel = new class implementing `NotificationChannel` (OCP). Non-retryable errors (invalid address) shouldn't retry; use **idempotency keys** to avoid duplicate sends; per-channel **rate limiting**; priority queues (OTP > marketing); quiet hours; batching/digests; delivery status tracking and callbacks; use a durable queue (Kafka/SQS) instead of an in-memory executor for reliability.

---

## Problem 10: Logger Framework ⭐⭐

**Requirements:** levels (DEBUG, INFO, WARN, ERROR); multiple destinations (console, file); configurable format; thread-safe; (bonus) async logging.

**Patterns:** Singleton/registry for `LoggerFactory`; **Strategy** for `Formatter`; **Observer/Composite** for multiple `Appender`s; **Chain of Responsibility** alternative for level handling.

```java
enum LogLevel { DEBUG, INFO, WARN, ERROR }

record LogEvent(LogLevel level, String loggerName, String message, Instant time, String thread) {}

interface Formatter { String format(LogEvent e); }
class SimpleFormatter implements Formatter {
    public String format(LogEvent e) { return String.format("%s [%s] %s %s - %s", e.time(), e.thread(), e.level(), e.loggerName(), e.message()); }
}

interface Appender { void append(LogEvent e); }
class ConsoleAppender implements Appender {
    private final Formatter f; ConsoleAppender(Formatter f){ this.f = f; }
    public void append(LogEvent e) { System.out.println(f.format(e)); }
}
class FileAppender implements Appender {
    private final Formatter f; private final BufferedWriter out;
    FileAppender(Formatter f, Path p) throws IOException { this.f = f; this.out = Files.newBufferedWriter(p, StandardOpenOption.CREATE, StandardOpenOption.APPEND); }
    public synchronized void append(LogEvent e) { try { out.write(f.format(e)); out.newLine(); out.flush(); } catch (IOException ex) { /* fallback */ } }
}

class AsyncAppender implements Appender {                    // decorator: non-blocking producer, single consumer thread
    private final BlockingQueue<LogEvent> queue = new LinkedBlockingQueue<>(10_000);
    AsyncAppender(Appender delegate) {
        Thread t = new Thread(() -> { try { while (true) delegate.append(queue.take()); } catch (InterruptedException ignored) {} }, "log-writer");
        t.setDaemon(true); t.start();
    }
    public void append(LogEvent e) { queue.offer(e); }       // drop on overflow (policy is configurable)
}

class Logger {
    private final String name; private final LogLevel threshold; private final List<Appender> appenders;
    Logger(String name, LogLevel threshold, List<Appender> appenders) { this.name = name; this.threshold = threshold; this.appenders = List.copyOf(appenders); }

    void log(LogLevel level, String msg) {
        if (level.ordinal() < threshold.ordinal()) return;                            // cheap level check first
        LogEvent e = new LogEvent(level, name, msg, Instant.now(), Thread.currentThread().getName());
        appenders.forEach(a -> a.append(e));
    }
    void info(String m)  { log(LogLevel.INFO, m); }
    void error(String m) { log(LogLevel.ERROR, m); }
}

final class LoggerFactory {
    private static final ConcurrentHashMap<String, Logger> loggers = new ConcurrentHashMap<>();
    static Logger get(String name) { return loggers.computeIfAbsent(name, n -> new Logger(n, LogLevel.INFO, List.of(new ConsoleAppender(new SimpleFormatter())))); }
}
```

**Discussion:** lazy message building (`Supplier<String>`) avoids string cost for disabled levels; per-appender level thresholds; log rotation (size/time); MDC/context propagation (trace IDs via `ThreadLocal`); backpressure policy for the async queue (block, drop oldest, drop newest); flush on shutdown hook.

---

## Problem 11: In-Memory Pub/Sub (Message Broker) ⭐⭐

**Requirements:** `createTopic`, `subscribe(topic, subscriber)`, `publish(topic, message)`; subscribers receive messages **asynchronously**, in order per subscriber; a slow subscriber must not block others.

**Design:** each `Subscription` owns its own `BlockingQueue` and a single consumer task, which preserves per-subscriber ordering and isolates slow consumers. Topic keeps a `CopyOnWriteArrayList<Subscription>`.

```java
interface Subscriber { void onMessage(String topic, String message); }

class Subscription {
    private final Subscriber subscriber; private final String topic;
    private final BlockingQueue<String> queue = new LinkedBlockingQueue<>();
    private volatile boolean running = true;

    Subscription(String topic, Subscriber s, ExecutorService pool) {
        this.topic = topic; this.subscriber = s;
        pool.submit(this::drain);
    }
    void enqueue(String msg) { queue.offer(msg); }
    void close() { running = false; }
    private void drain() {
        while (running) {
            try {
                String m = queue.poll(200, TimeUnit.MILLISECONDS);
                if (m != null) subscriber.onMessage(topic, m);           // catch exceptions so one bad message doesn't kill the loop
            } catch (InterruptedException e) { Thread.currentThread().interrupt(); return; }
            catch (RuntimeException e) { /* log; optionally dead-letter */ }
        }
    }
}

class Broker {
    private final Map<String, CopyOnWriteArrayList<Subscription>> topics = new ConcurrentHashMap<>();
    private final ExecutorService pool = Executors.newCachedThreadPool();

    void createTopic(String t) { topics.putIfAbsent(t, new CopyOnWriteArrayList<>()); }
    Subscription subscribe(String t, Subscriber s) {
        Subscription sub = new Subscription(t, s, pool);
        topics.computeIfAbsent(t, k -> new CopyOnWriteArrayList<>()).add(sub);
        return sub;
    }
    void publish(String t, String msg) {
        List<Subscription> subs = topics.get(t);
        if (subs == null) throw new IllegalArgumentException("Unknown topic " + t);
        subs.forEach(s -> s.enqueue(msg));
    }
}
```

**Discussion:** one thread per subscription doesn't scale to thousands (use a shared pool with per-subscription serialization via an "actor"-style mailbox); bounded queues + backpressure; consumer groups (competing consumers vs. broadcast); at-least-once delivery with acks and retries; message offsets/replay (log-based like Kafka); message filtering; dead-letter topics.

---

## Problem 12: In-Memory Task Scheduler ⭐⭐⭐

**Requirements:** `schedule(task, delay)`, `scheduleAtFixedRate`, cancel; many tasks; efficient waiting (no busy loop); thread-safe.

**Design:** a **min-heap (`PriorityQueue`) ordered by next run time**, a worker pool, and **one dispatcher thread** that sleeps until the earliest task is due (using `Condition.awaitNanos`), waking early if a sooner task is added. (In production, prefer `ScheduledThreadPoolExecutor`/`DelayQueue`; implementing this is the interview.)

```java
class ScheduledTask implements Comparable<ScheduledTask> {
    final long runAtNanos; final Runnable work; final long periodNanos;    // 0 = one-shot
    volatile boolean cancelled;
    ScheduledTask(long runAt, Runnable w, long period) { runAtNanos = runAt; work = w; periodNanos = period; }
    public int compareTo(ScheduledTask o) { return Long.compare(runAtNanos, o.runAtNanos); }
    void cancel() { cancelled = true; }
}

class Scheduler {
    private final PriorityQueue<ScheduledTask> heap = new PriorityQueue<>();
    private final ReentrantLock lock = new ReentrantLock();
    private final Condition changed = lock.newCondition();
    private final ExecutorService workers;
    private volatile boolean running = true;

    Scheduler(int workerThreads) {
        workers = Executors.newFixedThreadPool(workerThreads);
        Thread dispatcher = new Thread(this::loop, "scheduler-dispatcher"); dispatcher.setDaemon(true); dispatcher.start();
    }

    ScheduledTask schedule(Runnable r, long delay, TimeUnit u) { return add(new ScheduledTask(System.nanoTime() + u.toNanos(delay), r, 0)); }
    ScheduledTask scheduleAtFixedRate(Runnable r, long initial, long period, TimeUnit u) {
        return add(new ScheduledTask(System.nanoTime() + u.toNanos(initial), r, u.toNanos(period)));
    }

    private ScheduledTask add(ScheduledTask t) {
        lock.lock();
        try { heap.add(t); if (heap.peek() == t) changed.signal(); }       // new earliest task → wake dispatcher
        finally { lock.unlock(); }
        return t;
    }

    private void loop() {
        lock.lock();
        try {
            while (running) {
                ScheduledTask next = heap.peek();
                if (next == null) { changed.await(); continue; }
                long wait = next.runAtNanos - System.nanoTime();
                if (wait > 0) { changed.awaitNanos(wait); continue; }       // re-evaluate after wake (earlier task may exist)
                heap.poll();
                if (next.cancelled) continue;
                workers.submit(next.work);                                  // run outside dispatcher so slow tasks don't delay others
                if (next.periodNanos > 0) heap.add(new ScheduledTask(next.runAtNanos + next.periodNanos, next.work, next.periodNanos));
            }
        } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
        finally { lock.unlock(); }
    }

    void shutdown() { running = false; lock.lock(); try { changed.signalAll(); } finally { lock.unlock(); } workers.shutdown(); }
}
```
*Note:* for periodic tasks, cancelling must also stop the re-queued copy; a cleaner design reuses the same `ScheduledTask` object and updates `runAtNanos` before re-adding (so `cancel()` on the original handle works).

**Discussion:** fixed-rate vs. fixed-delay semantics; task exceptions shouldn't kill the dispatcher; missed executions after long pauses; persistence/recovery (store schedule in DB); distributed schedulers need leader election/locks to avoid double execution; priorities and dependencies (DAG); timing wheel for millions of timers.

---

# PART 3: ADDITIONAL PROBLEMS (DESIGN OUTLINES)

Practice these by producing classes + key code yourself; use the outlines to check your thinking.

### A. Library Management System ⭐
- **Entities:** `Book` (metadata), `BookItem` (physical copy with barcode, status), `Member`, `Librarian`, `Loan`, `Reservation`, `Fine`, `Catalog` (search by title/author/ISBN).
- **Rules:** max books per member, loan period, renewal limits, fines per overdue day, reservations queue when no copy available.
- **Patterns:** Strategy for fine calculation; Observer for "reserved book available" and due-date reminders; State for `BookItem` (`AVAILABLE`, `LOANED`, `RESERVED`, `LOST`); Facade `LibraryService`.
- **Key trap:** distinguish `Book` (title) from `BookItem` (copy). Concurrency on checking out the last copy.

### B. Cab Booking (Uber/Ola) ⭐⭐⭐
- **Entities:** `Rider`, `Driver`, `Vehicle`, `Trip` (State: `REQUESTED → MATCHED → ARRIVED → STARTED → COMPLETED/CANCELLED`), `Location`, `Fare`, `Payment`, `Rating`.
- **Strategies:** `DriverMatchingStrategy` (nearest, highest rated, ETA-based), `PricingStrategy` (base + per km + surge), `PaymentMethod`.
- **Core flow:** rider requests → find nearby available drivers (geo-index/grid/geohash) → offer to driver(s) with timeout → first accept wins (atomic transition, avoid two riders assigned to one driver) → trip lifecycle → fare → payment → rating.
- **Concurrency:** driver availability changes constantly; a driver can have only one active offer/trip → atomic `AVAILABLE → OFFERED` compare-and-set.
- **Observer:** push location updates to rider UI.

### C. ATM ⭐⭐
- **Entities:** `ATM`, `Card`, `Account`, `Transaction` (Withdraw, Deposit, BalanceInquiry as **Command** objects), `CashDispenser`, `Bank` (interface to the bank service).
- **State pattern:** `Idle → CardInserted → PinVerified → TransactionSelected → Dispensing → Idle`; block card after N wrong PINs.
- **Chain of Responsibility:** `CashDispenser` handlers for ₹2000 → ₹500 → ₹100 notes.
- **Concerns:** atomic debit + dispense (what if dispense fails after debit? compensate/reverse), idempotent transaction IDs, audit log, daily withdrawal limit.

### D. Chess ⭐⭐⭐
- **Entities:** `Board` (8×8 `Cell`s), `Piece` (abstract; `King`, `Queen`, `Rook`, `Bishop`, `Knight`, `Pawn`) with `getValidMoves(Board, Position)`, `Player`, `Move` (supports undo; Command), `Game` (turn, status: check/checkmate/stalemate).
- **Design points:** each piece encapsulates its movement rules (polymorphism, no giant switch); `Board.isUnderAttack(position, color)` for check detection; a move is valid only if it doesn't leave own king in check (simulate-then-undo); special moves (castling, en passant, promotion) as separate `MoveRule`s; move history for undo and 3-fold repetition.

### E. File System (In-Memory) ⭐⭐
- **Pattern:** **Composite** — `FileSystemNode` (abstract: name, parent, `size()`), `File` (content), `Directory` (children map).
- **Operations:** `mkdir -p`, `ls`, `cat`, `rm`, `mv`, `find(name)`, `size`; path resolution via splitting on `/`.
- **Concerns:** name uniqueness per directory (`Map<String, Node>`), permissions, symlinks, concurrent modifications (lock per directory), wildcard search via Visitor/Iterator, trie for path lookup.

### F. Text Editor with Undo/Redo ⭐⭐
- **Pattern:** **Command** (`InsertText`, `DeleteText`, each with `execute/undo`), two stacks; optionally **Memento** for snapshots; merging consecutive typed characters into one undo step.
- **Data structure:** gap buffer, rope, or piece table for efficient edits (mention trade-offs vs. plain `StringBuilder`).
- **Extensions:** multi-cursor, collaborative editing (OT/CRDT: mention only at a high level).

---

# PART 4: CODE REVIEW AND REFACTORING QUESTIONS

**R1 ⭐⭐ What's wrong with this and how would you refactor it?**
```java
class OrderService {
    double calculateTotal(Order o) {
        double total = 0;
        for (Item i : o.items) total += i.price * i.qty;
        if (o.customerType.equals("GOLD")) total *= 0.9;
        else if (o.customerType.equals("SILVER")) total *= 0.95;
        if (o.country.equals("IN")) total *= 1.18; else if (o.country.equals("US")) total *= 1.07;
        return total;
    }
}
```
**A:** Problems: OCP/SRP violations (discount and tax rules baked in with string `if/else`), `double` for money, stringly-typed `customerType`/`country`, hard to test. Refactor: `DiscountStrategy` and `TaxStrategy` interfaces with implementations selected via a factory/map; `Money` value object (`BigDecimal`/minor units); enums for customer type; `OrderService` composes `PricingPipeline(subtotal → discount → tax)`.

**R2 ⭐⭐ Spot the concurrency bug:**
```java
class Counter { private int count; void inc() { count++; } int get() { return count; } }
```
**A:** `count++` is read-modify-write; concurrent increments are lost, and `get()` may see stale values. Fix with `AtomicInteger`/`LongAdder` (high contention) or synchronize both methods.

**R3 ⭐⭐ Spot the issues:**
```java
public class UserService {
    private static UserService instance = new UserService();
    public static UserService getInstance() { return instance; }
    public void register(String email, String pw) {
        Connection c = DriverManager.getConnection("jdbc:mysql://prod/db");
        c.createStatement().execute("INSERT INTO users VALUES('" + email + "','" + pw + "')");
    }
}
```
**A:** SQL injection (use `PreparedStatement`); plaintext password (hash with bcrypt/argon2); hard-coded connection and per-call connection creation (inject a `DataSource`/pool, resource leak: never closed); singleton prevents testing (inject `UserRepository`); no validation, no error handling; mixing persistence and business logic (SRP).

**R4 ⭐⭐ Refactor an `Animal` hierarchy where `Penguin extends Bird` must throw in `fly()`.**
**A:** LSP violation. Split capabilities: `Bird` (eat, move) and a separate `Flyable` interface implemented only by flying birds; or model movement as a `MovementStrategy` (`FlyMovement`, `SwimMovement`) composed into `Bird`.

**R5 ⭐⭐ A method has signature `process(Data d, boolean validate, boolean async, boolean retry)`. Critique.**
**A:** Boolean flags create an exponential matrix of behaviors and unreadable calls. Replace with an options/config object (Builder), separate methods, or composition: `new RetryingProcessor(new AsyncProcessor(new ValidatingProcessor(core)))` (Decorator).

---

# PART 5: PRACTICE PLAN AND SCORING

## Scoring Rubric (Self-Assess Each Problem)

| Criterion | What good looks like |
|---|---|
| **Requirements** | Asked clarifying questions; listed in-scope and out-of-scope; stated assumptions |
| **Entities and relationships** | Sensible class boundaries; correct use of association/composition; no god classes |
| **API design** | Clear, minimal public methods; meaningful exceptions; no leaked internals |
| **Patterns** | Used only where justified, and explained *why* |
| **SOLID / extensibility** | Demonstrated adding a new requirement without modifying existing code |
| **Correctness** | Core flow works end to end; edge cases handled (empty, full, duplicate, invalid) |
| **Concurrency** | Identified shared state; chose an appropriate mechanism; avoided check-then-act and deadlocks |
| **Code quality** | Readable names, small methods, enums/value objects, testable via DI |
| **Communication** | Narrated trade-offs, drew a quick diagram, walked through a scenario |

## 3-Week Study Plan

| Days | Focus |
|---|---|
| 1–2 | Refresher: OOP, SOLID, UML basics; Part 1 conceptual Q&A out loud |
| 3–4 | Patterns: implement Strategy, Observer, State, Factory, Builder, Decorator, Command in small examples |
| 5–6 | Problems: Parking Lot, LRU Cache (write from scratch, timed 35 min each) |
| 7 | Concurrency drills: producer–consumer, thread-safe counter, transfer without deadlock |
| 8–9 | Problems: Rate Limiter, Vending Machine, Tic-Tac-Toe |
| 10–11 | Problems: Splitwise, Notification System, Logger |
| 12–13 | Problems: Movie Booking, Elevator (harder; focus on concurrency and state) |
| 14–15 | Problems: Pub/Sub, Task Scheduler |
| 16–17 | Outline problems (Part 3): sketch classes and key methods for each |
| 18 | Code review/refactoring (Part 4) |
| 19–20 | Mock interviews: random problem, 45 minutes, talk aloud, no autocomplete |
| 21 | Review weak spots; re-do the two problems you scored lowest |

## Mock Interview Formats

**45-minute round:** Requirements (5) → Entities/classes (7) → Core code (22) → Concurrency/edge cases (6) → Extensibility (5).

**Common follow-ups to prepare for any problem:**
1. "How would you make this thread-safe?"
2. "Add a new type/rule/policy: what changes?" (expect to show OCP)
3. "How would you test this?" (DI, fake clock, deterministic strategies)
4. "How would this scale beyond one machine?" (transition to HLD: sharding, distributed locks, queues, caches)
5. "What are the failure modes?" (partial failures, retries, idempotency, compensation)
6. "What would you change if requirements X were dropped or Y added?"

**Practice resources:** *Head First Design Patterns*, *Clean Code* / *Clean Architecture* (Robert C. Martin), *Effective Java* (Bloch), *Java Concurrency in Practice* (Goetz), Refactoring Guru (patterns with diagrams), and solving problems on a plain editor with a timer.
