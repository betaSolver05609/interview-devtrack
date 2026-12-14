## 🧩 Part 3: more classics asked in interviews

**Q46 — objects as object keys**

```js
const a = {};
const b = { key: 'b' };
const c = { key: 'c' };
a[b] = 123;
a[c] = 456;
console.log(a[b]);
```

**Output:** `456`. Property keys are strings (or symbols), so both objects become the key `"[object Object]"` and the second write overwrites the first. Use a `Map` for object keys.

**Q47 — the Promise executor runs synchronously**

```js
console.log('1');
new Promise((resolve) => {
  console.log('2');
  resolve();
  console.log('3');
}).then(() => console.log('4'));
console.log('5');
```

**Output:** `1 2 3 5 4`. The executor runs immediately; `resolve()` doesn't stop it. Only the `.then` callback is queued as a microtask.

**Q48 — the classic async/await ordering puzzle**

```js
async function async1() {
  console.log('async1 start');
  await async2();
  console.log('async1 end');
}
async function async2() {
  console.log('async2');
}
console.log('script start');
setTimeout(() => console.log('setTimeout'), 0);
async1();
new Promise((resolve) => {
  console.log('promise1');
  resolve();
}).then(() => console.log('promise2'));
console.log('script end');
```

**Output:** `script start`, `async1 start`, `async2`, `promise1`, `script end`, `async1 end`, `promise2`, `setTimeout`. Everything before the first `await` is synchronous; the rest of `async1` is a microtask queued before `promise2`'s; the timer is a macrotask and runs last.

**Q49 — microtasks scheduled by microtasks**

```js
setTimeout(() => console.log('t1'), 0);
Promise.resolve().then(() => {
  console.log('p1');
  setTimeout(() => console.log('t2'), 0);
  Promise.resolve().then(() => console.log('p2'));
});
queueMicrotask(() => console.log('m1'));
console.log('sync');
```

**Output:** `sync p1 m1 p2 t1 t2`. The microtask queue is drained completely (including microtasks added while draining) before the next timer runs.

**Q50 — `await` of a non-promise still yields**

```js
async function a() {
  console.log(1);
  await null;
  console.log(2);
}
a();
Promise.resolve().then(() => console.log(3));
console.log(4);
```

**Output:** `1 4 2 3`. `await null` wraps the value in a resolved promise and suspends; the continuation is queued before the `.then` registered afterwards.

**Q51 — `forEach` doesn't wait for async callbacks**

```js
const wait = (ms) => new Promise((r) => setTimeout(() => r(ms), ms));
async function run() {
  [30, 10, 20].forEach(async (ms) => console.log(await wait(ms)));
  console.log('done');
}
run();
```

**Output:** `done 10 20 30`. `forEach` ignores the returned promises. Use `for...of` with `await` (sequential: `30 10 20 done`) or `await Promise.all(arr.map(...))` (parallel).

**Q52 — `try/catch` can't catch a later callback's error**

```js
try {
  setTimeout(() => {
    throw new Error('late');
  }, 0);
} catch (e) {
  console.log('caught', e.message);
}
console.log('done');
```

**Output:** `done`, then `Uncaught Error: late`. The `try` block has already finished when the callback runs; handle errors inside the callback (or use `await` with promises).

**Q53 — timers run by due time, after the blocked stack**

```js
setTimeout(() => console.log('B'), 10);
setTimeout(() => console.log('A'), 0);
const start = Date.now();
while (Date.now() - start < 50) {}
console.log('C');
```

**Output:** `C A B`. Timers can't interrupt running code; once the stack is free, both are due and fire in order of their due time. The delay is a minimum, not a guarantee.

**Q54 — `Promise.all`, `allSettled`, `race`, `any`**

```js
const ok = (v, ms) => new Promise((r) => setTimeout(() => r(v), ms));
const fail = (e, ms) => new Promise((_, r) => setTimeout(() => r(e), ms));

Promise.all([ok('a', 30), fail('boom', 10)]).then(console.log, (e) => console.log('all:', e));
Promise.allSettled([ok('a', 30), fail('boom', 10)]).then((r) =>
  console.log(r.map((x) => x.status)),
);
Promise.race([ok('a', 30), fail('boom', 10)]).catch((e) => console.log('race:', e));
Promise.any([ok('a', 30), fail('boom', 10)]).then((v) => console.log('any:', v));
```

**Output:** `all: boom`, `race: boom` (at 10 ms), then `['fulfilled', 'rejected']` and `any: a` (at 30 ms). `all` fails fast on the first rejection; `race` settles with the first to settle; `allSettled` waits for all; `any` waits for the first fulfillment.

**Q55 — `catch` recovers; `finally` passes the value through**

```js
Promise.reject(new Error('x'))
  .catch((e) => e.message)
  .then((v) => console.log('then:', v))
  .finally(() => console.log('finally'))
  .then((v) => console.log('after finally:', v));
```

**Output:** `then: x`, `finally`, `after finally: undefined`. A `catch` that returns a value resolves the chain; `finally` receives no argument and forwards the previous result (here `undefined`, the return value of the `then` before it).

**Q56 — arrow functions in object literals**

```js
const user = {
  name: 'Ada',
  regular() {
    return this.name;
  },
  arrow: () => this?.name,
};
console.log(user.regular(), user.arrow());
```

**Output:** `Ada undefined` (in an ES module). Arrows take `this` from the enclosing scope, which is the module, where `this` is `undefined`; an object literal doesn't create a scope. (In a classic browser script `this` is `window`, so it prints `window.name`, usually `''`.)

**Q57 — losing `this` when extracting a method**

```js
'use strict';
const counter = {
  count: 0,
  inc() {
    this.count++;
    return this.count;
  },
};
const inc = counter.inc;
console.log(counter.inc());
console.log(inc());
```

**Output:** `1`, then `TypeError: Cannot read properties of undefined (reading 'count')`. `this` is set by how a function is called; a bare call has `this === undefined` in strict mode. Fix with `counter.inc.bind(counter)` or an arrow wrapper.

**Q58 — `bind` can't be re-bound**

```js
function who() {
  return this.name;
}
const a = { name: 'A' };
const b = { name: 'B' };
console.log(who.bind(a).bind(b)());
console.log(who.bind(a).call(b));
```

**Output:** `A A`. A bound function's `this` is fixed; later `bind`, `call` or `apply` can't change it (only `new` can).

**Q59 — class fields vs methods as callbacks**

```js
class Button {
  label = 'Save';
  handleArrow = () => this.label;
  handleMethod() {
    return this?.label;
  }
}
const { handleArrow, handleMethod } = new Button();
console.log(handleArrow(), handleMethod());
```

**Output:** `Save undefined`. The arrow field is created per instance with `this` captured; the method lives on the prototype and, detached, runs with `this === undefined` (class bodies are strict).

**Q60 — a constructor that returns an object**

```js
function Person(name) {
  this.name = name;
  return { name: 'Override' };
}
function Animal(name) {
  this.name = name;
  return 'ignored';
}
console.log(new Person('Ada').name, new Animal('Rex').name);
```

**Output:** `Override Rex`. `new` returns the constructor's return value only if it is an object; primitives are ignored and `this` is returned.

**Q61 — shadowing a prototype property**

```js
function Car() {}
Car.prototype.wheels = 4;
const car = new Car();
car.wheels = 3;
console.log(car.wheels);
delete car.wheels;
console.log(car.wheels);
delete car.wheels;
console.log(car.wheels);
```

**Output:** `3 4 4`. Assignment creates an own property that shadows the prototype's; `delete` removes only own properties, so the second `delete` does nothing.

**Q62 — `instanceof` checks the prototype chain, not the constructor**

```js
function A() {}
const a = new A();
A.prototype = {};
console.log(a instanceof A, Object.getPrototypeOf(a) === A.prototype);
```

**Output:** `false false`. `instanceof` asks "is `A.prototype` in `a`'s chain?". `a` still points at the old prototype object.

**Q63 — a variable and a function with the same name**

```js
var foo = 1;
function foo() {}
console.log(typeof foo);
```

**Output:** `number` (in a classic script). The function declaration is hoisted first; then the assignment `foo = 1` runs in place and overwrites it. In an ES module it's a `SyntaxError: Identifier 'foo' has already been declared`, because top-level declarations in modules can't be redeclared.

**Q64 — `var` hoisting inside a function shadows the global**

```js
var x = 'global';
function show() {
  console.log(x);
  var x = 'local';
}
show();
```

**Output:** `undefined`. The local `var x` is hoisted to the top of `show` (initialized to `undefined`), shadowing the global for the whole function.

**Q65 — `typeof` and the TDZ**

```js
console.log(typeof notDeclared);
console.log(typeof later);
let later = 1;
```

**Output:** `undefined`, then `ReferenceError: Cannot access 'later' before initialization`. `typeof` is safe for undeclared names but not for `let`/`const` in their temporal dead zone.

**Q66 — closures keep their own state**

```js
function makeCounter() {
  let count = 0;
  return { inc: () => count++, get: () => count };
}
const c1 = makeCounter();
const c2 = makeCounter();
console.log(c1.inc(), c1.inc(), c1.get(), c2.get());
```

**Output:** `0 1 2 0`. Post-increment returns the old value; each call of `makeCounter` creates a separate `count`.

**Q67 — fixing the `var` loop with an IIFE**

```js
var fns = [];
for (var i = 0; i < 3; i++) {
  fns.push(
    (
      (j) => () =>
        j
    )(i),
  );
}
console.log(fns.map((f) => f()));
```

**Output:** `[0, 1, 2]`. The IIFE copies the current `i` into its own parameter `j` on each iteration (the pre-`let` fix).

**Q68 — unary plus conversions**

```js
console.log(+[], +{}, +'', +' 42 ', +'4px', +[5], +[1, 2]);
```

**Output:** `0 NaN 0 42 NaN 5 NaN`. Objects convert via `toString` first: `[]` → `''` → `0`, `[5]` → `'5'` → `5`, `[1, 2]` → `'1,2'` → `NaN`. Whitespace is trimmed; `'4px'` isn't a number.

**Q69 — `+` with arrays, objects and strings**

```js
console.log([] + {});
console.log([1, 2] + [3]);
console.log('b' + 'a' + +'a' + 'a');
```

**Output:** `[object Object]`, `1,23`, `baNaNa`. With an object operand, `+` converts both sides to primitives (strings here) and concatenates; `+'a'` is `NaN`.

**Q70 — `Math.max` and `Math.min` with no or bad arguments**

```js
console.log(Math.max(), Math.min(), Math.max([1, 2]), Math.max(...[1, 2]));
```

**Output:** `-Infinity Infinity NaN 2`. The empty cases return the identity for comparison; an array argument converts to `NaN`, so spread it.

**Q71 — `||` vs `??` and optional chaining**

```js
const settings = { volume: 0, title: '' };
console.log(settings.volume || 50, settings.volume ?? 50);
console.log(settings.title || 'Untitled', settings.title ?? 'Untitled');
console.log(settings.missing?.deep, settings.run?.());
```

**Output:** `50 0`, `Untitled` and an empty string, `undefined undefined`. `||` falls back on any falsy value (`0`, `''`); `??` only on `null`/`undefined`. `?.` short-circuits property access and calls.

**Q72 — `Number` vs `parseInt`**

```js
console.log(Number(''), Number(null), Number(undefined), Number('12px'));
console.log(parseInt('12px'), parseInt('1e3'), Number('1e3'), parseInt(0.0000005));
```

**Output:** `0 0 NaN NaN`, then `12 1 1000 5`. `Number` converts the whole string; `parseInt` reads leading digits. `0.0000005` becomes the string `'5e-7'`, so `parseInt` reads `5`.

**Q73 — property order in objects**

```js
const o = { b: 1, 2: 'two', a: 1, 1: 'one', '-1': 'neg' };
console.log(Object.keys(o));
```

**Output:** `['1', '2', 'b', 'a', '-1']`. Integer-like keys come first in ascending order, then string keys in insertion order (`'-1'` isn't an array index, so it's a string key).

**Q74 — `for...in` vs `for...of` on arrays**

```js
const arr = [10, 20];
arr.extra = 'x';
for (const k in arr) console.log(k);
for (const v of arr) console.log(v);
```

**Output:** `0 1 extra`, then `10 20`. `for...in` iterates enumerable keys (as strings, including added properties); `for...of` iterates the array's values.

**Q75 — `JSON.stringify` drops and converts values**

```js
console.log(
  JSON.stringify({
    a: undefined,
    b: () => 1,
    c: NaN,
    d: null,
    e: [undefined, () => 1],
    f: new Date(0),
  }),
);
```

**Output:** `{"c":null,"d":null,"e":[null,null],"f":"1970-01-01T00:00:00.000Z"}`. `undefined` and functions are dropped from objects but become `null` in arrays; `NaN` becomes `null`; dates use `toJSON()`.

**Q76 — spreading an object runs its getters**

```js
const src = {
  get now() {
    return 'computed';
  },
};
const copy = { ...src };
console.log(
  Object.getOwnPropertyDescriptor(copy, 'now').value,
  typeof Object.getOwnPropertyDescriptor(copy, 'now').get,
);
```

**Output:** `computed undefined`. Spread (and `Object.assign`) read the getter once and copy the value; the copy has a plain data property.

**Q77 — array `length` and holes**

```js
const arr = [1, 2, 3];
arr[10] = 11;
console.log(arr.length, arr.filter(() => true).length);
arr.length = 2;
console.log(arr);
```

**Output:** `11 4`, then `[1, 2]`. Writing past the end creates holes (skipped by `filter`); setting `length` truncates the array.

**Q78 — `sort` mutates; `toSorted` doesn't**

```js
const nums = [3, 1, 2];
const sorted = nums.sort((a, b) => a - b);
console.log(sorted === nums, nums);
const safe = [3, 1, 2];
console.log(
  safe.toSorted((a, b) => b - a),
  safe,
);
```

**Output:** `true [1, 2, 3]`, then `[3, 2, 1] [3, 1, 2]`. `sort` sorts in place and returns the same array; ES2023 `toSorted`, `toReversed` and `toSpliced` return copies.

**Q79 — reassigning a `const`**

```js
const list = [1, 2];
list.push(3);
console.log(list);
list = [];
```

**Output:** `[1, 2, 3]`, then `TypeError: Assignment to constant variable.` `const` freezes the binding, not the value: mutating the array is fine, reassigning isn't.

**Q80 — `0.1 + 0.2` and comparing floats**

```js
console.log(0.1 + 0.2, 0.1 + 0.2 === 0.3);
console.log(Math.abs(0.1 + 0.2 - 0.3) < Number.EPSILON);
```

**Output:** `0.30000000000000004 false`, then `true`. Binary floating point can't represent 0.1 or 0.2 exactly; compare with a tolerance, or use integers (cents) for money.
