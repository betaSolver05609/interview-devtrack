# JavaScript: Interview Refresher + 10 Live Coding Questions

Target: 3–8 years of experience. Expect **language-core depth** (closures, `this`, prototypes, event loop, promises), **implement-it-yourself utilities** (debounce, deepClone, Promise.all, curry, EventEmitter), and **output-prediction** questions. Interviewers care about edge cases and your ability to explain *why*.

---

# PART 1: REFRESHER

## 1. Types, Coercion, and Equality

- **Primitives:** `string, number, bigint, boolean, undefined, null, symbol`. Everything else is an object (arrays, functions, dates, maps…). Primitives are immutable and compared by value; objects by reference.
- `typeof null === 'object'` (historic bug); `typeof function(){} === 'function'`; `typeof NaN === 'number'`; `Array.isArray(x)` for arrays.
- `==` coerces (`0 == '0'` true, `null == undefined` true, `null == 0` false, `[] == false` true); `===` doesn't. Use `===`; the one accepted use of `==` is `x == null` (null or undefined).
- `NaN !== NaN` → use `Number.isNaN`. `Object.is(NaN, NaN)` is true, `Object.is(0, -0)` is false.
- Floating point: `0.1 + 0.2 !== 0.3` → compare with epsilon or use integers/BigInt/Decimal libs. `Number.MAX_SAFE_INTEGER`.
- **Truthy/falsy:** falsy = `false, 0, -0, 0n, '', null, undefined, NaN`. Everything else truthy (including `[]`, `{}`, `'0'`).
- `??` (nullish coalescing: only null/undefined) vs `||` (any falsy). `?.` optional chaining. `??=`, `||=`, `&&=`.

## 2. Scope, Hoisting, and Closures

| | `var` | `let` | `const` |
|---|---|---|---|
| Scope | function | block | block |
| Hoisted | yes, initialized `undefined` | yes, but in **TDZ** (ReferenceError before declaration) | same as let |
| Re-declare | yes | no | no |
| Reassign | yes | yes | no (but object contents mutable) |

- Function declarations are hoisted fully; function expressions/arrow functions are not (variable hoisting rules apply).
- **Closure:** a function plus its lexical environment, i.e., it "remembers" variables from where it was created, even after the outer function returned. Uses: data privacy, factories, memoization, partial application, callbacks. Pitfalls: loops with `var`, memory retention.

```js
for (var i = 0; i < 3; i++) setTimeout(() => console.log(i));  // 3 3 3
for (let i = 0; i < 3; i++) setTimeout(() => console.log(i));  // 0 1 2 (new binding per iteration)
```

## 3. `this`

Determined by **how a function is called** (except arrow functions: lexical `this`).
1. `new Fn()` → the new object
2. `fn.call/apply/bind(ctx)` → ctx (bind is permanent)
3. `obj.method()` → `obj`
4. plain `fn()` → `undefined` in strict mode / modules (global object in sloppy mode)
5. Arrow function → `this` from enclosing scope (cannot be rebound, no `arguments`, not constructible)

Classic bug: passing `obj.method` as a callback loses `this`. Fix: `bind`, arrow wrapper, or class field arrow functions.

## 4. Prototypes and Classes

- Every object has an internal `[[Prototype]]` (`Object.getPrototypeOf(obj)`); property lookup walks the **prototype chain**. `Fn.prototype` is what instances get as their prototype. `Object.create(proto)` creates with explicit prototype.
- `class` is syntax over prototypes: methods live on the prototype; `extends`/`super`; `static`; private fields `#x`; getters/setters; class fields. `instanceof` checks the chain.
- `new` does: create object → link prototype → run constructor with `this` → return object (unless constructor returns an object).
- Own vs inherited: `hasOwn(obj, key)` / `Object.hasOwn`, `for...in` includes inherited enumerable; `Object.keys/entries` own enumerable only.

## 5. The Event Loop (Asked in Almost Every Interview)

```
Call stack → (empty) → run ALL microtasks → render (maybe) → ONE macrotask → microtasks → …
```
- **Macrotasks (tasks):** `setTimeout`, `setInterval`, I/O, UI events, `MessageChannel`, `setImmediate` (Node).
- **Microtasks:** Promise `.then/.catch/.finally` callbacks, `queueMicrotask`, `MutationObserver`, `await` continuations. Microtasks drain fully before the next macrotask (a microtask loop can starve rendering).
- `setTimeout(fn, 0)` ≥ ~1–4ms clamped, runs after microtasks.
- `requestAnimationFrame` runs before the next paint (use for visual updates).
- Node: `process.nextTick` queue runs before promise microtasks.
- JS is single-threaded; Web Workers give parallelism (message passing, structured clone).

## 6. Promises and Async/Await

- States: pending → fulfilled/rejected (settled once). `.then` returns a new promise; returning a promise/value from `.then` chains; throwing rejects.
- `Promise.all` (fail-fast), `allSettled` (all results), `race` (first settled), `any` (first fulfilled; AggregateError if all reject). `Promise.withResolvers()` (newer).
- `async` functions always return a promise; `await` pauses the function (not the thread) and resumes as a microtask.
- **Sequential vs. parallel:** `for (const x of xs) await f(x)` is sequential; `await Promise.all(xs.map(f))` is parallel. `forEach(async ...)` does **not** await.
- Error handling: `try/catch` around `await`; unhandled rejections; always return/await promises in chains.
- Cancellation: `AbortController` + `signal` (fetch, event listeners, custom).
- Avoid the **promise constructor anti-pattern** (wrapping something that's already a promise).

## 7. Functions

- First-class; higher-order; IIFE; default/rest/spread params; `arguments` (not in arrows).
- **Currying** (f(a)(b)(c)) vs **partial application**; **composition** (`compose(f,g)(x) = f(g(x))`), pure functions, side effects, immutability.
- `call/apply/bind`; `Function.length`; getters/setters; generators (`function*`, `yield`) and iterators (`Symbol.iterator`); async iterators.

## 8. Objects, Arrays, and ES6+

- Destructuring, spread/rest, computed keys, shorthand, template literals, tagged templates, `Symbol`, `Map/Set/WeakMap/WeakSet/WeakRef`, modules (`import/export`, live bindings, static analysis), optional catch binding, `structuredClone`, `Object.fromEntries`, `Array.prototype.at/flat/flatMap/toSorted/toReversed/with` (immutable variants), `Object.groupBy` (newer), `Intl`.
- Array methods: `map/filter/reduce/some/every/find/findLast/includes/indexOf/sort/slice/splice/concat`. **Mutating:** `push/pop/shift/unshift/splice/sort/reverse/fill`. `sort()` default is lexicographic (`[10,9,1].sort()` → `[1,10,9]`) → pass a comparator.
- **Shallow vs deep copy:** spread/`Object.assign`/`slice` are shallow; `structuredClone` deep (no functions/DOM; handles Date, Map, Set, circular); `JSON.parse(JSON.stringify())` loses `undefined`, functions, Dates (→ strings), Maps/Sets, and fails on circulars.
- `Object.freeze` is shallow. `const` ≠ immutable.
- `Map` vs object: any key type, ordered, size, no prototype keys; `WeakMap` keys are objects, weakly held (private data, caches).

## 9. DOM, Events, and Browser APIs

- **Event flow:** capture (window → target) → target → bubble (target → window). `addEventListener(type, fn, { capture, once, passive, signal })`. `stopPropagation` vs `preventDefault` vs `stopImmediatePropagation`. `event.target` (origin) vs `event.currentTarget` (listener owner).
- **Event delegation:** one listener on a parent using `e.target.closest(selector)`: fewer listeners, handles dynamic children.
- `passive: true` for scroll/touch listeners (improves scroll performance).
- Observers: `IntersectionObserver` (lazy load, infinite scroll), `ResizeObserver`, `MutationObserver`.
- Storage: `localStorage` (sync, ~5MB, strings, same-origin), `sessionStorage`, cookies (`HttpOnly`, `Secure`, `SameSite`), IndexedDB, Cache API/Service Workers.
- `fetch` doesn't reject on HTTP errors (check `res.ok`); supports `AbortController`; CORS is enforced by the browser; preflight for non-simple requests.
- Rendering performance: batch DOM writes, avoid layout thrashing (read-write interleaving), `requestAnimationFrame`, `DocumentFragment`, virtualization for long lists, debounce/throttle scroll/resize/input.

## 10. Performance and Memory

- **Memory leaks:** forgotten timers/intervals, detached DOM nodes held by closures, un-removed listeners, global variables, growing caches (use `WeakMap`/LRU), closures capturing big objects.
- Debounce vs throttle; lazy loading/code splitting (`import()`); Web Workers for CPU-heavy work; `requestIdleCallback`; avoid blocking the main thread (long tasks > 50ms); memoization.

## 11. Security Basics (Frontend)

- **XSS** (escape output, avoid `innerHTML`, CSP, sanitize), **CSRF** (SameSite cookies, tokens), **CORS** (server headers; not a security feature for servers), prototype pollution (`__proto__` merges), `eval`/`new Function` avoidance, storing tokens (HttpOnly cookie vs localStorage trade-offs), third-party script risk (SRI).

## 12. Modules and Tooling (Brief)

ESM (`import/export`, static, async, strict by default, live bindings) vs CommonJS (`require`, dynamic, sync, copies values). Bundlers (Vite, webpack, esbuild, Rollup), tree-shaking (needs ESM + side-effect-free), transpilation (Babel/SWC), polyfills, source maps, package managers.

## 13. Rapid-Fire Q&A

| Question | Short answer |
|---|---|
| `var` vs `let` vs `const` | Function vs block scope; TDZ; reassignability |
| What is hoisting? | Declarations processed before execution; functions fully, `var` as `undefined`, `let/const` in TDZ |
| What's a closure? | Function + lexical environment it captured |
| `==` vs `===` | Coercing vs strict |
| `null` vs `undefined` | Intentional empty vs uninitialized/missing |
| Arrow vs regular function | Lexical `this`, no `arguments`, not constructible |
| `call` vs `apply` vs `bind` | Invoke with args list; invoke with args array; return bound function |
| Event delegation? | Listener on ancestor using bubbling |
| Microtask vs macrotask | Promise callbacks run before the next timer/event |
| `Promise.all` vs `allSettled` | Fail-fast vs wait for all |
| Debounce vs throttle | Run after quiet period vs at most once per interval |
| How to deep clone? | `structuredClone` (or custom for functions/special cases) |
| Why `[] + {}` weird? | Coercion to strings: `"[object Object]"` |
| What is a pure function? | Same input → same output, no side effects |
| `Object.freeze` deep? | No, shallow |
| What does `new` do? | Creates object, links prototype, binds `this`, returns object |
| `for...in` vs `for...of` | Enumerable keys (incl. inherited) vs iterable values |
| `Array.sort` default? | String comparison, mutates in place |
| Stack vs heap | Call frames/primitives vs objects (conceptually) |
| What is a generator? | Pausable function producing an iterator |

---

# PART 2: 10 LIVE CODING QUESTIONS

Format: **Prompt → Looks for → Solution → Follow-ups.** Always clarify: *edge cases? `this` context? cancellation? TypeScript?*

---

## Q1: Debounce and Throttle ⭐⭐

**Prompt:** Implement `debounce(fn, wait)` with `cancel` and optional `leading` execution; implement `throttle(fn, wait)`.

**Looks for:** timers, preserving `this` and arguments, leading/trailing, cancel/flush, clear understanding of difference.

```js
function debounce(fn, wait = 0, { leading = false } = {}) {
  let timer = null;
  let lastArgs, lastThis;

  function debounced(...args) {
    lastArgs = args; lastThis = this;
    const callNow = leading && timer === null;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (!leading) fn.apply(lastThis, lastArgs);   // trailing call
    }, wait);
    if (callNow) fn.apply(this, args);              // leading call
  }

  debounced.cancel = () => { clearTimeout(timer); timer = null; };
  debounced.flush = () => {
    if (timer !== null) { clearTimeout(timer); timer = null; fn.apply(lastThis, lastArgs); }
  };
  return debounced;
}

function throttle(fn, wait = 0) {                    // leading + trailing
  let lastCall = 0, timer = null, lastArgs, lastThis;

  return function throttled(...args) {
    const now = Date.now();
    const remaining = wait - (now - lastCall);
    lastArgs = args; lastThis = this;

    if (remaining <= 0) {
      if (timer) { clearTimeout(timer); timer = null; }
      lastCall = now;
      fn.apply(lastThis, lastArgs);
    } else if (!timer) {                              // schedule a trailing call with latest args
      timer = setTimeout(() => {
        lastCall = Date.now(); timer = null;
        fn.apply(lastThis, lastArgs);
      }, remaining);
    }
  };
}

// Usage
const onResize = throttle(() => console.log('resize'), 200);
window.addEventListener('resize', onResize);
const onInput = debounce(e => search(e.target.value), 300);
```
**Follow-ups:** when to use which (search input vs scroll/resize), `requestAnimationFrame` throttling, `maxWait` option (lodash), returning a promise from debounced function, React gotcha (recreating debounced fn each render → `useMemo`/`useRef`/`useCallback`).

---

## Q2: Deep Clone ⭐⭐⭐

**Prompt:** Implement `deepClone(value)` handling nested objects/arrays, `Date`, `RegExp`, `Map`, `Set`, and **circular references**.

**Looks for:** `WeakMap` for cycles, type checks, preserving prototypes where reasonable, symbol keys, why `JSON.parse(JSON.stringify())` fails.

```js
function deepClone(value, seen = new WeakMap()) {
  if (value === null || typeof value !== 'object') return value;      // primitives and functions returned as-is
  if (seen.has(value)) return seen.get(value);                         // circular reference

  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof RegExp) return new RegExp(value.source, value.flags);

  if (value instanceof Map) {
    const out = new Map(); seen.set(value, out);
    value.forEach((v, k) => out.set(deepClone(k, seen), deepClone(v, seen)));
    return out;
  }
  if (value instanceof Set) {
    const out = new Set(); seen.set(value, out);
    value.forEach(v => out.add(deepClone(v, seen)));
    return out;
  }

  const out = Array.isArray(value) ? [] : Object.create(Object.getPrototypeOf(value));
  seen.set(value, out);
  for (const key of Reflect.ownKeys(value)) {                          // string + symbol keys, incl. non-enumerable
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if ('value' in desc) desc.value = deepClone(desc.value, seen);
    Object.defineProperty(out, key, desc);
  }
  return out;
}

// Test
const a = { n: 1, d: new Date(), arr: [1, { x: 2 }], m: new Map([['k', { v: 1 }]]) };
a.self = a;
const b = deepClone(a);
console.log(b !== a, b.self === b, b.arr[1] !== a.arr[1]);   // true true true
```
**Follow-ups:** `structuredClone` support/limitations (functions, DOM nodes, class prototypes lost), cloning class instances with private fields, performance for huge graphs (iterative with explicit stack to avoid stack overflow), immutable updates via structural sharing (Immer) instead of cloning.

---

## Q3: Implement `Promise.all` (and `allSettled`, `race`) ⭐⭐

**Prompt:** Implement `promiseAll(iterable)` that resolves with results in input order, rejects on first rejection, accepts non-promise values, and handles empty input.

```js
function promiseAll(iterable) {
  return new Promise((resolve, reject) => {
    const results = [];
    let remaining = 0;
    let index = 0;

    for (const item of iterable) {
      const i = index++;
      remaining++;
      Promise.resolve(item).then(
        value => {
          results[i] = value;                         // preserve order
          if (--remaining === 0) resolve(results);
        },
        reject                                         // first rejection wins; later calls are no-ops
      );
    }
    if (index === 0) resolve([]);                      // empty iterable
  });
}

function promiseAllSettled(iterable) {
  return promiseAll(
    [...iterable].map(p =>
      Promise.resolve(p).then(
        value => ({ status: 'fulfilled', value }),
        reason => ({ status: 'rejected', reason })
      )
    )
  );
}

function promiseRace(iterable) {
  return new Promise((resolve, reject) => {
    for (const item of iterable) Promise.resolve(item).then(resolve, reject);
  });
}

// Test
promiseAll([1, Promise.resolve(2), new Promise(r => setTimeout(() => r(3), 50))]).then(console.log); // [1,2,3]
promiseAll([Promise.resolve(1), Promise.reject(new Error('x'))]).catch(e => console.log(e.message)); // x
```
**Looks for:** order preservation (not push order), `Promise.resolve` wrapping, counter instead of `results.length` (sparse arrays), empty input.
**Follow-ups:** `Promise.any` with `AggregateError`, add timeout to a promise, retry with backoff, why `async` in `map` returns promises.

---

## Q4: Currying and Function Composition ⭐⭐

**Prompt:** Implement `curry(fn)` so `curry(add)(1)(2)(3)`, `curry(add)(1, 2)(3)` all work; implement `compose` and `pipe`; implement `partial`.

```js
function curry(fn) {
  return function curried(...args) {
    if (args.length >= fn.length) return fn.apply(this, args);
    return (...next) => curried.apply(this, [...args, ...next]);
  };
}

const add3 = (a, b, c) => a + b + c;
const c = curry(add3);
console.log(c(1)(2)(3), c(1, 2)(3), c(1)(2, 3), c(1, 2, 3));   // 6 6 6 6

const pipe = (...fns) => x => fns.reduce((acc, f) => f(acc), x);
const compose = (...fns) => x => fns.reduceRight((acc, f) => f(acc), x);

const slugify = pipe(
  s => s.trim(),
  s => s.toLowerCase(),
  s => s.replace(/[^a-z0-9]+/g, '-'),
  s => s.replace(/^-|-$/g, '')
);
console.log(slugify('  Hello, World!  '));   // "hello-world"

const partial = (fn, ...preset) => (...later) => fn(...preset, ...later);

// Placeholder-style variadic sum: sum(1)(2)(3)() === 6
function sum(a) {
  return b => (b === undefined ? a : sum(a + b));
}
```
**Looks for:** `fn.length`, preserving `this`, understanding of closures, `reduce` vs `reduceRight`.
**Follow-ups:** `fn.length` limitations (default/rest params), async pipe (`reduce` with promises), currying vs partial application, point-free style trade-offs.

---

## Q5: Flatten Arrays and Objects ⭐⭐

**Prompt:** (a) Flatten a nested array to a given depth, recursively and iteratively. (b) Flatten a nested object into dot-notation keys.

```js
// (a) Recursive with depth
function flatten(arr, depth = Infinity) {
  return arr.reduce((acc, item) =>
    Array.isArray(item) && depth > 0 ? acc.concat(flatten(item, depth - 1)) : acc.concat([item]), []);
}

// Iterative (no recursion limit), preserves order
function flattenIter(arr) {
  const stack = [...arr], out = [];
  while (stack.length) {
    const item = stack.pop();
    if (Array.isArray(item)) stack.push(...item); else out.push(item);
  }
  return out.reverse();
}

console.log(flatten([1, [2, [3, [4]]]], 1));     // [1, 2, [3, [4]]]
console.log(flattenIter([1, [2, [3, [4]]]]));    // [1, 2, 3, 4]
// Built-in: [1,[2,[3]]].flat(Infinity)

// (b) Object flatten
function flattenObject(obj, prefix = '', out = {}) {
  for (const [key, val] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (val !== null && typeof val === 'object' && !Array.isArray(val) && !(val instanceof Date)) {
      flattenObject(val, path, out);
    } else {
      out[path] = val;
    }
  }
  return out;
}
console.log(flattenObject({ a: 1, b: { c: 2, d: { e: 3 } }, f: [1, 2] }));
// { a: 1, 'b.c': 2, 'b.d.e': 3, f: [1, 2] }

// Unflatten (bonus)
function unflatten(flat) {
  const out = {};
  for (const [path, val] of Object.entries(flat)) {
    path.split('.').reduce((o, k, i, parts) => (o[k] ??= i === parts.length - 1 ? val : {}), out);
  }
  return out;
}
```
**Looks for:** recursion + base case, `reduce`, `Array.isArray`, handling of `null`/Date/arrays, stack-safe iterative option.
**Follow-ups:** arrays inside objects as `f.0`, `f.1`; key collisions with dots; performance of `concat` in reduce (O(n²)) vs push-based approach; generators (`function*` with `yield*`).

---

## Q6: Event Emitter (Pub/Sub) ⭐⭐

**Prompt:** Implement `EventEmitter` with `on`, `off`, `once`, `emit`, returning an unsubscribe function from `on`.

```js
class EventEmitter {
  #events = new Map();                                    // event -> Set of listeners

  on(event, listener) {
    if (!this.#events.has(event)) this.#events.set(event, new Set());
    this.#events.get(event).add(listener);
    return () => this.off(event, listener);               // unsubscribe handle
  }

  once(event, listener) {
    const wrapper = (...args) => { this.off(event, wrapper); listener.apply(this, args); };
    wrapper.original = listener;                          // allow off(event, originalListener)
    return this.on(event, wrapper);
  }

  off(event, listener) {
    const set = this.#events.get(event);
    if (!set) return this;
    for (const l of set) if (l === listener || l.original === listener) set.delete(l);
    if (set.size === 0) this.#events.delete(event);
    return this;
  }

  emit(event, ...args) {
    const set = this.#events.get(event);
    if (!set) return false;
    for (const l of [...set]) {                           // copy so listeners can add/remove during emit
      try { l.apply(this, args); } catch (err) { console.error(err); }   // one bad listener shouldn't break others
    }
    return true;
  }
}

// Test
const bus = new EventEmitter();
const off = bus.on('msg', m => console.log('A', m));
bus.once('msg', m => console.log('B once', m));
bus.emit('msg', 1); // A 1, B once 1
bus.emit('msg', 2); // A 2
off(); bus.emit('msg', 3); // nothing
```
**Looks for:** data structure choice (`Map` + `Set` avoids duplicates and gives O(1) removal), iteration over a copy, `once` removal semantics, memory-leak awareness (unsubscribe).
**Follow-ups:** wildcard events, async emit (`await Promise.all(listeners)`), max listeners warning, typed events in TypeScript, difference from DOM `EventTarget`, Observer vs Pub/Sub (broker in between).

---

## Q7: Memoize ⭐⭐

**Prompt:** Implement `memoize(fn, resolver?)` caching results by arguments; support custom key resolver; discuss cache invalidation and async functions.

```js
function memoize(fn, resolver = (...args) => JSON.stringify(args)) {
  const cache = new Map();

  function memoized(...args) {
    const key = resolver.apply(this, args);
    if (cache.has(key)) return cache.get(key);
    const result = fn.apply(this, args);
    cache.set(key, result);
    return result;
  }
  memoized.cache = cache;
  memoized.clear = () => cache.clear();
  return memoized;
}

// Async: cache the promise (dedupes in-flight calls); evict on failure
function memoizeAsync(fn, resolver = (...a) => JSON.stringify(a)) {
  const cache = new Map();
  return function (...args) {
    const key = resolver(...args);
    if (cache.has(key)) return cache.get(key);
    const p = Promise.resolve(fn.apply(this, args)).catch(err => { cache.delete(key); throw err; });
    cache.set(key, p);
    return p;
  };
}

// Demo
let calls = 0;
const slowSquare = memoize(n => (calls++, n * n));
slowSquare(4); slowSquare(4);
console.log(calls); // 1

// Fibonacci with memoization
const fib = memoize(n => (n < 2 ? n : fib(n - 1) + fib(n - 2)));
console.log(fib(50));   // fast
```
**Looks for:** key generation (JSON.stringify pitfalls: object key order, functions, circular; use `WeakMap` for object args), `this` handling, caching promises, unbounded cache growth.
**Follow-ups:** bounded cache (LRU), TTL expiry, `WeakMap` for object keys, React `useMemo`/`React.memo` relationship, when memoization is harmful (cheap functions, impure functions).

---

## Q8: Polyfill `bind`, `call`, `apply`, and `new` ⭐⭐⭐

**Prompt:** Implement `Function.prototype.myBind` (including partial args and `new` usage), `myCall`, and `myApply`.

```js
Function.prototype.myCall = function (context, ...args) {
  context = context === null || context === undefined ? globalThis : Object(context);
  const key = Symbol('fn');
  context[key] = this;                       // temporarily attach function as method
  try { return context[key](...args); }
  finally { delete context[key]; }
};

Function.prototype.myApply = function (context, args = []) {
  return this.myCall(context, ...args);
};

Function.prototype.myBind = function (context, ...boundArgs) {
  const target = this;
  if (typeof target !== 'function') throw new TypeError('Bind must be called on a function');

  function bound(...callArgs) {
    // if called with `new`, ignore the bound context and use the newly created object
    const isNew = this instanceof bound;
    return target.apply(isNew ? this : context, [...boundArgs, ...callArgs]);
  }
  if (target.prototype) bound.prototype = Object.create(target.prototype);   // keep prototype chain for `new`
  return bound;
};

// Tests
function greet(greeting, punct) { return `${greeting}, ${this.name}${punct}`; }
console.log(greet.myCall({ name: 'Asha' }, 'Hi', '!'));          // Hi, Asha!
console.log(greet.myApply({ name: 'Ravi' }, ['Hello', '?']));    // Hello, Ravi?
const hi = greet.myBind({ name: 'Mei' }, 'Hey');
console.log(hi('.'));                                            // Hey, Mei.
```
**Looks for:** how `this` is set via method invocation, `Symbol` to avoid key collisions, `new` handling, partial application.
**Follow-ups:** `new` operator implementation (`Object.create(Ctor.prototype)`, `apply`, check returned object), arrow functions can't be re-bound, `this` in event handlers/callbacks, `Reflect.apply`.

---

## Q9: Concurrency-Limited Promise Pool and Retry ⭐⭐⭐

**Prompt:** Given an array of async task functions and a limit `n`, run at most `n` at a time and return results in order. Then add retry with exponential backoff.

```js
async function promisePool(tasks, limit) {
  const results = new Array(tasks.length);
  let next = 0;

  async function worker() {
    while (true) {
      const i = next++;                       // safe: JS is single-threaded between awaits
      if (i >= tasks.length) return;
      results[i] = await tasks[i]();          // errors propagate; see allSettled variant below
    }
  }
  const workers = Array.from({ length: Math.min(limit, tasks.length) }, worker);
  await Promise.all(workers);
  return results;
}

// Settled variant: never throws, collects statuses
async function promisePoolSettled(tasks, limit) {
  const results = new Array(tasks.length);
  let next = 0;
  async function worker() {
    for (let i = next++; i < tasks.length; i = next++) {
      try { results[i] = { status: 'fulfilled', value: await tasks[i]() }; }
      catch (reason) { results[i] = { status: 'rejected', reason }; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return results;
}

// Retry with exponential backoff + jitter + abort support
const sleep = (ms, signal) => new Promise((res, rej) => {
  const t = setTimeout(res, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); rej(signal.reason); }, { once: true });
});

async function retry(fn, { retries = 3, baseMs = 200, factor = 2, signal } = {}) {
  let attempt = 0;
  while (true) {
    try { return await fn(attempt); }
    catch (err) {
      if (attempt++ >= retries || signal?.aborted) throw err;
      const delay = baseMs * factor ** (attempt - 1) * (0.5 + Math.random() / 2);   // jitter
      await sleep(delay, signal);
    }
  }
}

// Demo
const mk = (id, ms) => () => new Promise(r => setTimeout(() => { console.log('done', id); r(id); }, ms));
promisePool([mk(1, 300), mk(2, 100), mk(3, 200), mk(4, 100)], 2).then(console.log);   // [1,2,3,4], max 2 in flight
```
**Looks for:** worker-loop pattern (simple and correct), preserving order, error policy (fail-fast vs settle), cancellation, backoff with jitter.
**Follow-ups:** priorities, dynamic concurrency, rate limiting (N per second), retrying only on idempotent/retryable errors (5xx, network), `Promise.race` approach drawbacks, streaming results.

---

## Q10: Predict the Output (Event Loop, Closures, `this`) ⭐⭐

**Prompt:** Explain the output and why, for each snippet.

**(a) Event loop ordering**
```js
console.log('1');
setTimeout(() => console.log('2'), 0);
Promise.resolve().then(() => console.log('3'));
queueMicrotask(() => console.log('4'));
(async () => { console.log('5'); await null; console.log('6'); })();
console.log('7');
```
**Answer:** `1 5 7 3 4 6 2`. Synchronous code first (1, 5 inside async until `await`, 7); then the microtask queue in FIFO order (the `.then` → 3, `queueMicrotask` → 4, the async continuation → 6); then the timer macrotask (2).

**(b) Closures in loops**
```js
for (var i = 0; i < 3; i++) { setTimeout(() => console.log(i), 0); }
for (let j = 0; j < 3; j++) { setTimeout(() => console.log(j), 0); }
// Fix var version: IIFE (function(k){ setTimeout(() => console.log(k)); })(i) or use let
```
**Answer:** `3 3 3` then `0 1 2`. `var` has one function-scoped binding that is `3` when timers fire; `let` creates a fresh binding per iteration.

**(c) `this` binding**
```js
const user = {
  name: 'Asha',
  regular() { return this.name; },
  arrow: () => typeof this,
  delayed() { setTimeout(function () { console.log(this?.name); }, 0); },
  delayedArrow() { setTimeout(() => console.log(this.name), 0); },
};
const { regular } = user;
console.log(user.regular());   // 'Asha'
console.log(regular());        // undefined (strict/module) — `this` lost; in sloppy mode globalThis.name (often '')
console.log(user.arrow());     // arrow uses outer `this` (module: 'undefined'; browser script: 'object' (window))
user.delayed();                // undefined (callback `this` is not user)
user.delayedArrow();           // 'Asha' (arrow inherits `this` from delayedArrow)
```

**(d) Promise chaining and errors**
```js
Promise.resolve(1)
  .then(v => { console.log(v); return v + 1; })
  .then(v => { console.log(v); throw new Error('boom'); })
  .then(() => console.log('skipped'))
  .catch(e => { console.log(e.message); return 'recovered'; })
  .finally(() => console.log('finally'))
  .then(v => console.log(v));
```
**Answer:** `1`, `2`, `boom`, `finally`, `recovered`. `catch` recovers (returns a value), `finally` runs without altering the value, the next `then` receives `'recovered'`.

**(e) Hoisting / TDZ**
```js
console.log(a); var a = 1;       // undefined
console.log(typeof b); let b = 2; // ReferenceError (TDZ) — typeof is not safe for let/const in TDZ
foo(); function foo() { console.log('hoisted'); }   // works
bar(); var bar = function () {};  // TypeError: bar is not a function
```

**(f) Equality and coercion**
```js
console.log([] + [], [] + {}, 1 + '2', '3' - 1, true + 1, null + 1, undefined + 1);
// "" , "[object Object]", "12", 2, 2, 1, NaN
console.log(0.1 + 0.2 === 0.3, Math.abs(0.1 + 0.2 - 0.3) < Number.EPSILON);   // false true
console.log([10, 9, 1].sort(), [10, 9, 1].sort((a, b) => a - b));              // [1,10,9] [1,9,10]
```
**Looks for:** the *reason* (microtask vs macrotask, scope binding, call-site `this`, coercion rules), not memorized outputs.
**Follow-ups:** `await` inside loops vs `Promise.all`; `setTimeout` inside a promise inside a timeout ordering; Node's `process.nextTick` vs `Promise.then`; `async` function returning a promise takes extra ticks.

---

## Interview-Day Tips (JavaScript)

1. **Clarify requirements and edge cases** (`this`, async, cancellation, circular refs, invalid input) before writing code.
2. **Narrate complexity** (time/space) and mention built-in alternatives (`structuredClone`, `Array.prototype.flat`) but still implement manually when asked.
3. Know the **event loop** deeply; draw stack/microtask/macrotask queues when predicting output.
4. Write **small, testable functions**, include 2–3 quick tests at the end.
5. Use **modern syntax** (optional chaining, `??`, destructuring, `async/await`), but explain legacy forms (`var`, callbacks) when asked.
6. For DOM tasks, mention **delegation, passive listeners, cleanup, and accessibility**.
7. If stuck, write the **brute-force** version first, then refine.
