# TypeScript: Interview Refresher + 10 Live Coding Questions

Target: 3–8 years of experience. Interviews test whether you can **model domains with the type system, write generic reusable code, narrow types safely, and implement utility types**, plus practical concerns (`tsconfig`, `any` vs `unknown`, typing React/Angular code, runtime vs compile-time). Version note: examples work with TypeScript 5.x; check release notes for newer features.

---

# PART 1: REFRESHER

## 1. Core Mental Model

- TypeScript is a **structural, gradually-typed superset of JavaScript** that is **erased at compile time**. Types exist only at compile time: no runtime checks (validate external data with Zod/Valibot/io-ts etc.).
- **Structural typing:** compatibility depends on shape, not names. `{ x: number, y: number }` fits any object with those properties. (**Excess property check** applies only to *fresh object literals*.)
- Type inference is strong: annotate public APIs (function params/returns, exports), let locals infer.
- Enable **`strict: true`**: includes `noImplicitAny`, `strictNullChecks`, `strictFunctionTypes`, `strictBindCallApply`, `strictPropertyInitialization`, `noImplicitThis`, `useUnknownInCatchVariables`, `alwaysStrict`. Also commonly: `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`.

## 2. Basic and Special Types

| Type | Meaning / usage |
|---|---|
| `string, number, boolean, bigint, symbol, null, undefined` | Primitives |
| `any` | Opt out of type checking (infects everything it touches); avoid |
| `unknown` | **Safe `any`**: must narrow before use; use for untrusted input |
| `never` | No possible value: functions that throw/never return, exhaustiveness checks, impossible branches |
| `void` | Function returns nothing meaningful |
| `object` / `{}` / `Object` | `object` = non-primitive; `{}` = any non-nullish value; avoid `Object` |
| Tuples | `[string, number]`, labeled `[name: string, age: number]`, optional/rest elements |
| Literal types | `'GET' \| 'POST'`, `42`, template literal types |
| `readonly`, `as const` | Immutability; `as const` makes literals narrow + readonly |
| `enum` / `const enum` | Runtime object (numeric enums are bidirectional). Prefer **union of string literals** or `as const` objects for most cases |

## 3. `type` vs `interface`

| | `interface` | `type` |
|---|---|---|
| Object shapes | Yes | Yes |
| Extend | `extends` (and class `implements`) | Intersection `&` |
| Declaration merging | **Yes** (augment libraries, global types) | No |
| Unions, tuples, primitives, mapped/conditional types | No | **Yes** |
| Error messages/perf | Slightly better for objects/extends caching | Fine |

Rule of thumb: `interface` for public object contracts/library APIs (mergeable); `type` for unions, utilities, and complex type-level work. Consistency in a codebase matters most.

## 4. Unions, Intersections, and Narrowing

- **Union** `A | B`: value is one of them; only common members accessible until narrowed. **Intersection** `A & B`: has all members (conflicting primitives → `never`).
- **Narrowing techniques:** `typeof`, `instanceof`, `in`, equality/truthiness checks, discriminant property checks, **user-defined type guards** (`x is Foo`), **assertion functions** (`asserts x is Foo`), `Array.isArray`.
- **Discriminated unions** (tagged unions): shared literal property (`kind`/`type`/`status`) enables exhaustive `switch`.

```ts
type Shape =
  | { kind: 'circle'; radius: number }
  | { kind: 'rect'; w: number; h: number };

function area(s: Shape): number {
  switch (s.kind) {
    case 'circle': return Math.PI * s.radius ** 2;
    case 'rect':   return s.w * s.h;
    default: { const _exhaustive: never = s; return _exhaustive; }   // compile error if a case is missing
  }
}
```

## 5. Generics

```ts
function first<T>(xs: readonly T[]): T | undefined { return xs[0]; }
function getProp<T, K extends keyof T>(obj: T, key: K): T[K] { return obj[key]; }
interface Repo<T extends { id: string }> { get(id: string): Promise<T | null>; save(item: T): Promise<void>; }
function create<T = string>(value: T) { return { value }; }       // default type parameter
```
- **Constraints** (`extends`), defaults, multiple params, generic classes/interfaces, `keyof`, indexed access `T[K]`, `typeof`.
- Inference sites; `const` type parameters (`<const T>`) to infer literal types; `NoInfer<T>` to prevent inference from a position.
- Don't over-generify: if a type parameter appears only once, it's probably unnecessary.

## 6. Utility Types (Know the Implementations)

| Utility | Meaning | Implementation sketch |
|---|---|---|
| `Partial<T>` / `Required<T>` | All optional / all required | `{ [K in keyof T]?: T[K] }` / `{ [K in keyof T]-?: T[K] }` |
| `Readonly<T>` | Readonly props | `{ readonly [K in keyof T]: T[K] }` |
| `Pick<T, K>` / `Omit<T, K>` | Select / remove keys | `{ [P in K]: T[P] }` / `Pick<T, Exclude<keyof T, K>>` |
| `Record<K, V>` | Map of keys to value | `{ [P in K]: V }` |
| `Exclude<T, U>` / `Extract<T, U>` | Filter union | `T extends U ? never : T` / `T extends U ? T : never` |
| `NonNullable<T>` | Remove null/undefined | `T & {}` |
| `ReturnType<F>` / `Parameters<F>` | Function types | `F extends (...a: any) => infer R ? R : any` |
| `Awaited<T>` | Unwrap promises | recursive conditional |
| `InstanceType<C>`, `ConstructorParameters<C>`, `ThisParameterType` | Class helpers | |
| `Uppercase/Lowercase/Capitalize/Uncapitalize` | String manipulation | intrinsic |

## 7. Mapped, Conditional, and Template Literal Types

```ts
type Optional<T> = { [K in keyof T]?: T[K] };                         // mapped
type Mutable<T> = { -readonly [K in keyof T]: T[K] };                 // remove modifiers
type Getters<T> = { [K in keyof T as `get${Capitalize<string & K>}`]: () => T[K] };   // key remapping
type IsString<T> = T extends string ? true : false;                   // conditional
type ElementOf<T> = T extends readonly (infer U)[] ? U : never;       // infer
type ToArray<T> = T extends any ? T[] : never;                        // distributive: ToArray<string|number> = string[] | number[]
type NonDist<T> = [T] extends [any] ? T[] : never;                    // wrap in tuple to disable distribution
type Route = `/${'users' | 'posts'}/${number}`;                       // template literal
```
- **Distributive conditional types** distribute over naked type parameter unions.
- `keyof`, `typeof`, indexed access, `T[number]` for array element, `satisfies` operator (check against a type without widening).

## 8. Functions, Overloads, and `this`

- Optional/default/rest params; **overloads** (signatures + one implementation signature not visible externally); generic functions; `this` parameter typing; callback variance (`strictFunctionTypes` makes function parameters contravariant for function-type properties, but method-shorthand remains bivariant).
- `void` return type in callback positions allows returning values (assignability quirk).
- Type predicates, assertion signatures, higher-order function typing, `ReturnType<typeof fn>`.

## 9. Classes and OOP in TS

- Access modifiers `public/private/protected` (compile-time) vs `#private` (runtime-private), `readonly`, parameter properties (`constructor(private x: number)`), `abstract` classes, `implements`, `override`, static members, index signatures, `this` types.
- Decorators: stage-3 standard decorators in TS 5 (Angular still uses its own/legacy `experimentalDecorators` mode depending on version/config).

## 10. Modules, Declaration Files, and Config

- `import type { X }` / `export type`, `verbatimModuleSyntax` / `isolatedModules` (needed for Babel/SWC/esbuild transpilation), `.d.ts` files, `declare module`, `declare global`, `@types/*`, triple-slash directives (rare), module augmentation, ambient declarations.
- `tsconfig` essentials: `target`, `module`, `moduleResolution` (`bundler`/`node16`/`nodenext`), `lib`, `strict`, `paths` (needs bundler support), `baseUrl`, `skipLibCheck`, `esModuleInterop`, `noEmit` (use tsc only for type checking), `incremental`, project references for monorepos.

## 11. Runtime Safety and Patterns

- **Type assertions** (`as T`) don't change runtime: prefer narrowing/validation; `as unknown as T` is a code smell; `!` non-null assertion should be rare.
- **Validate external data** (API responses, env vars, form input) with a schema library and derive types: `type User = z.infer<typeof UserSchema>`.
- **Branded/opaque types:** `type UserId = string & { readonly __brand: 'UserId' }` to prevent mixing IDs.
- **Result types** (`{ ok: true; value } | { ok: false; error }`) vs exceptions; exhaustive checks with `never`; builder pattern with generics; type-safe event emitters; `Record<string, T>` vs `Map`; `Object.keys` returns `string[]` (not `keyof T`), a deliberate design choice.
- `any` vs `unknown`: use `unknown` for values you don't control (`catch (e: unknown)`).

## 12. Typing in Frameworks (Quick Hits)

- **React:** `React.FC` (optional; many prefer explicit props), `props: Props`, `children: React.ReactNode`, event types `React.ChangeEvent<HTMLInputElement>`, `React.ComponentProps<'button'>`, `useState<User | null>(null)`, `useRef<HTMLDivElement>(null)`, generic components `<T,>(props: ListProps<T>)`, discriminated union props, `as const` for custom hook tuples.
- **Angular:** strict templates (`strictTemplates`), typed reactive forms, `inject<T>()`, `HttpClient.get<T>()`, signal types `Signal<T>`, `InputSignal<T>`.
- **Node/Express:** typed request handlers, `declare module 'express-serve-static-core'` augmentation.

## 13. Common Pitfalls and Rapid-Fire Q&A

| Question | Short answer |
|---|---|
| `any` vs `unknown` | `any` disables checks; `unknown` forces narrowing before use |
| `interface` vs `type` | Merging + extends vs unions/mapped/conditional; mostly interchangeable for object shapes |
| What is `never`? | Empty type: unreachable code, exhaustiveness |
| Why does `Object.keys(obj)` return `string[]`? | Objects may have extra runtime keys (structural typing) |
| `readonly` vs `const` | Property/array immutability (compile-time) vs binding immutability |
| What does `as const` do? | Narrow literal types + readonly, deep for object/array literals |
| `enum` downsides? | Runtime code, numeric enum looseness; prefer union literals or `as const` objects |
| `!` operator? | Non-null assertion; unsafe, avoid |
| `strictNullChecks` effect? | `null`/`undefined` no longer assignable to everything |
| Structural vs nominal typing? | Shape-based vs name-based; emulate nominal with brands |
| `satisfies` vs `as`? | `satisfies` validates without widening/changing type; `as` forces |
| Declaration merging? | Interfaces with same name combine (also namespaces, enums+namespace) |
| Variance? | Covariant return/produce, contravariant param/consume (`in`/`out` annotations) |
| Why can't I use `T` at runtime? | Types are erased |
| `Partial<T>` shallow or deep? | Shallow |
| Index signature vs `Record`? | Equivalent for simple cases; `Record<K, V>` with literal union K gives exact keys |
| Function overloads vs union params? | Overloads express correlated input/output; unions are simpler when no correlation |
| Does TS check at runtime? | No |

---

# PART 2: 10 LIVE CODING QUESTIONS

Format: **Prompt → Looks for → Solution → Follow-ups.** Be ready to explain each type-level expression in plain English and to test with example types (`type Test = Expect<Equal<A, B>>` style checks).

---

## Q1: Type a Generic `groupBy`, `getProperty`, and `pluck` ⭐⭐

**Prompt:** Write fully typed `getProperty(obj, key)`, `pluck(items, key)`, and `groupBy(items, keyFn)`.

```ts
function getProperty<T, K extends keyof T>(obj: T, key: K): T[K] {
  return obj[key];
}

function pluck<T, K extends keyof T>(items: readonly T[], key: K): T[K][] {
  return items.map(item => item[key]);
}

function groupBy<T, K extends PropertyKey>(
  items: readonly T[],
  keyFn: (item: T) => K
): Partial<Record<K, T[]>> {
  const out: Record<PropertyKey, T[]> = {};            // internal loose type keeps the implementation simple
  for (const item of items) {
    const k = keyFn(item);
    (out[k] ??= []).push(item);
  }
  return out as Partial<Record<K, T[]>>;               // precise type at the public boundary
}

interface User { id: number; name: string; role: 'admin' | 'user' }
const users: User[] = [
  { id: 1, name: 'Asha', role: 'admin' },
  { id: 2, name: 'Ravi', role: 'user' },
];

const names = pluck(users, 'name');                    // string[]
const byRole = groupBy(users, u => u.role);            // Partial<Record<'admin' | 'user', User[]>>
// getProperty(users[0], 'email');                     // ✗ compile error: 'email' not in keyof User
```
**Looks for:** `K extends keyof T` constraint, indexed access `T[K]`, `PropertyKey`, honest handling of "not all keys exist" via `Partial`, readonly array parameter (accepts both readonly and mutable arrays).
**Follow-ups:** make `groupBy` infer literal `K` (`<const>` / `keyFn` return `as const`), `Map`-based version, `Object.groupBy` typing, overloads for `keyof T` shorthand (`groupBy(users, 'role')`).

---

## Q2: Model API State with Discriminated Unions ⭐⭐

**Prompt:** Model async state (`idle | loading | success | error`), write a `render` function with exhaustive checking, and a typed `Result<T, E>` with `map` and `unwrapOr`.

```ts
type AsyncState<T, E = Error> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'success'; data: T }
  | { status: 'error'; error: E };

function render(state: AsyncState<string[]>): string {
  switch (state.status) {
    case 'idle':    return 'Nothing yet';
    case 'loading': return 'Loading…';
    case 'success': return state.data.join(', ');      // `data` only accessible here
    case 'error':   return `Failed: ${state.error.message}`;
    default: return assertNever(state);
  }
}

function assertNever(x: never): never {
  throw new Error(`Unexpected: ${JSON.stringify(x)}`);
}

// Result type
type Ok<T> = { ok: true; value: T };
type Err<E> = { ok: false; error: E };
type Result<T, E = Error> = Ok<T> | Err<E>;

const ok = <T>(value: T): Ok<T> => ({ ok: true, value });
const err = <E>(error: E): Err<E> => ({ ok: false, error });

function map<T, U, E>(r: Result<T, E>, fn: (v: T) => U): Result<U, E> {
  return r.ok ? ok(fn(r.value)) : r;
}
function unwrapOr<T, E>(r: Result<T, E>, fallback: T): T {
  return r.ok ? r.value : fallback;
}

function parseJson(text: string): Result<unknown, SyntaxError> {
  try { return ok(JSON.parse(text)); }
  catch (e) { return err(e as SyntaxError); }
}
```
**Looks for:** discriminant property, `never` exhaustiveness (compile-time safety when adding a new status), avoiding boolean flags (`isLoading && isError` impossible states), generics with defaults.
**Follow-ups:** convert to a type-safe reducer, type `Action` unions, `Extract<Action, { type: 'x' }>`, why `catch (e)` is `unknown` and how to narrow it.

---

## Q3: Implement `Pick`, `Omit`, `Readonly`, `Partial` Yourself ⭐⭐

**Prompt:** Reimplement built-in utility types without using the built-ins (except where noted). Add `DeepReadonly` and `Mutable`.

```ts
type MyPartial<T>  = { [K in keyof T]?: T[K] };
type MyRequired<T> = { [K in keyof T]-?: T[K] };
type MyReadonly<T> = { readonly [K in keyof T]: T[K] };
type Mutable<T>    = { -readonly [K in keyof T]: T[K] };

type MyPick<T, K extends keyof T> = { [P in K]: T[P] };
type MyExclude<T, U> = T extends U ? never : T;
type MyOmit<T, K extends keyof any> = MyPick<T, MyExclude<keyof T, K>>;
// Variant that preserves modifiers in one pass using key remapping:
type MyOmit2<T, K extends keyof any> = { [P in keyof T as P extends K ? never : P]: T[P] };

type MyRecord<K extends keyof any, V> = { [P in K]: V };

type DeepReadonly<T> =
  T extends (...args: any[]) => any ? T :
  T extends readonly (infer U)[] ? readonly DeepReadonly<U>[] :
  T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } :
  T;

interface Todo { title: string; done: boolean; meta: { tags: string[] } }

type A = MyPick<Todo, 'title'>;                  // { title: string }
type B = MyOmit<Todo, 'meta'>;                   // { title: string; done: boolean }
type C = DeepReadonly<Todo>;                     // meta.tags is readonly string[]

// Tiny type-test helpers
type Equal<X, Y> = (<T>() => T extends X ? 1 : 2) extends (<T>() => T extends Y ? 1 : 2) ? true : false;
type Expect<T extends true> = T;
type _t1 = Expect<Equal<A, { title: string }>>;
```
**Looks for:** mapped type syntax, `-?` / `-readonly` modifiers, `keyof`/`as` remapping, why `K extends keyof T` in `Pick` but `keyof any` in `Omit`, recursion in conditional types.
**Follow-ups:** `RequireAtLeastOne<T>`, `PartialBy<T, K>` (make only some keys optional), `Prettify<T>` (`{ [K in keyof T]: T[K] } & {}`) to flatten intersections in hover tooltips.

---

## Q4: `DeepPartial`, `PathValue`, and Type-Safe `get` ⭐⭐⭐

**Prompt:** Implement `DeepPartial<T>`, and a `get(obj, 'a.b.c')` whose return type is inferred from the dot path.

```ts
type DeepPartial<T> =
  T extends (...args: any[]) => any ? T :
  T extends readonly (infer U)[] ? DeepPartial<U>[] :
  T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } :
  T;

// All valid dot-paths of an object type
type Paths<T> = T extends object
  ? { [K in keyof T & string]: T[K] extends object ? K | `${K}.${Paths<T[K]>}` : K }[keyof T & string]
  : never;

// Resolve the type at a path
type PathValue<T, P extends string> =
  P extends `${infer Head}.${infer Rest}`
    ? Head extends keyof T ? PathValue<T[Head], Rest> : never
    : P extends keyof T ? T[P] : never;

function get<T extends object, P extends Paths<T>>(obj: T, path: P): PathValue<T, P> {
  return path.split('.').reduce<any>((acc, key) => acc?.[key], obj);
}

interface Config {
  server: { host: string; port: number };
  features: { beta: boolean };
}
const cfg: Config = { server: { host: 'localhost', port: 8080 }, features: { beta: true } };

const port = get(cfg, 'server.port');     // number
const beta = get(cfg, 'features.beta');   // boolean
// get(cfg, 'server.nope');               // ✗ compile error
```
**Looks for:** recursive conditional/mapped types, template literal types with `infer`, indexed access to flatten a mapped type into a union, restraint (mention recursion depth limits and compile-time cost).
**Follow-ups:** arrays in paths (`items.0.name`), `Split<S, '.'>` implementation, tuple-based paths (`['a','b']`) as an alternative with simpler inference, performance considerations.

---

## Q5: Type Guards, Assertion Functions, and `unknown` Narrowing ⭐⭐

**Prompt:** Safely handle untrusted data: write a type guard for `User`, an assertion function, and narrow errors in `catch`. Then show a schema-based approach.

```ts
interface User { id: number; name: string; email?: string }

function isUser(value: unknown): value is User {
  return (
    typeof value === 'object' && value !== null &&
    typeof (value as Record<string, unknown>).id === 'number' &&
    typeof (value as Record<string, unknown>).name === 'string' &&
    (!('email' in value) || typeof (value as Record<string, unknown>).email === 'string')
  );
}

function assertIsUser(value: unknown): asserts value is User {
  if (!isUser(value)) throw new TypeError('Invalid user payload');
}

async function loadUser(id: number): Promise<User> {
  const res = await fetch(`/api/users/${id}`);
  const json: unknown = await res.json();       // `unknown`, not `any`
  assertIsUser(json);                           // narrows below
  return json;
}

// Narrowing errors
function toMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === 'string') return e;
  return 'Unknown error';
}

// Narrowing with `in` and arrays
type Fish = { swim(): void }; type Bird = { fly(): void };
const move = (a: Fish | Bird) => ('swim' in a ? a.swim() : a.fly());
function isNonEmpty<T>(xs: readonly T[]): xs is readonly [T, ...T[]] { return xs.length > 0; }

// Schema-first (single source of truth) — e.g., with Zod
// import { z } from 'zod';
// const UserSchema = z.object({ id: z.number(), name: z.string(), email: z.string().email().optional() });
// type User = z.infer<typeof UserSchema>;
// const user = UserSchema.parse(await res.json());   // runtime validation + static type
```
**Looks for:** `unknown` over `any`, correctness of the predicate (a wrong guard defeats the type system), awareness that **types don't validate at runtime**, schema libraries.
**Follow-ups:** `NonNullable` filters (`filter((x): x is NonNullable<typeof x> => x != null)`), discriminating by class with `instanceof`, narrowing via control-flow in closures, `useUnknownInCatchVariables`.

---

## Q6: Function Overloads and Correlated Types ⭐⭐

**Prompt:** Type a `createElement(tag, props)` helper (like `document.createElement`) so the return type depends on the tag; type an overloaded `parse` function that returns `number` for numeric input and `string[]` for CSV input.

```ts
// Map from tag name to element type, reusing the DOM lib map
function create<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: Partial<HTMLElementTagNameMap[K]>
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) Object.assign(el, props);
  return el;
}
const input = create('input', { type: 'email', placeholder: 'you@x.com' });   // HTMLInputElement
const a = create('a', { href: '/home' });                                       // HTMLAnchorElement

// Classic overloads
function parse(input: number): string;
function parse(input: string, asList: true): string[];
function parse(input: string): number;
function parse(input: string | number, asList?: boolean): string | string[] | number {
  if (typeof input === 'number') return String(input);
  return asList ? input.split(',') : Number(input);
}
const s = parse(42);              // string
const list = parse('a,b', true);  // string[]
const n = parse('42');            // number

// Often better than overloads: a conditional/generic return type
type Output<T extends 'json' | 'text'> = T extends 'json' ? unknown : string;
async function fetchBody<F extends 'json' | 'text'>(url: string, format: F): Promise<Output<F>> {
  const res = await fetch(url);
  return (format === 'json' ? res.json() : res.text()) as Promise<Output<F>>;   // cast needed: TS can't correlate F with branch
}
```
**Looks for:** overload signatures listed most-specific-first, implementation signature not callable externally, alternatives (generics/mapped lookups), pragmatic casts and *why* they're needed.
**Follow-ups:** `this` typing in overloads, overloads vs union params, typed `addEventListener` (`keyof HTMLElementEventMap`), typing a polymorphic `as` prop in React.

---

## Q7: Type-Safe Event Emitter ⭐⭐⭐

**Prompt:** Build `Emitter<Events>` where `on`, `off`, `emit` are typed by an event map. Events with no payload shouldn't require an argument.

```ts
type EventMap = Record<string, unknown>;

type EmitArgs<E extends EventMap, K extends keyof E> =
  E[K] extends void | undefined ? [] : [payload: E[K]];

class Emitter<E extends EventMap> {
  // Internal storage is loosely typed; the public methods below enforce the precise per-event types.
  private handlers = new Map<keyof E, Set<(payload: any) => void>>();

  on<K extends keyof E>(event: K, handler: (payload: E[K]) => void): () => void {
    let set = this.handlers.get(event);
    if (!set) { set = new Set(); this.handlers.set(event, set); }
    set.add(handler);
    return () => this.off(event, handler);
  }

  off<K extends keyof E>(event: K, handler: (payload: E[K]) => void): void {
    this.handlers.get(event)?.delete(handler);
  }

  emit<K extends keyof E>(event: K, ...args: EmitArgs<E, K>): void {
    const payload = (args as unknown[])[0];
    this.handlers.get(event)?.forEach(h => h(payload));
  }
}

type AppEvents = {
  login: { userId: string };
  logout: void;
  progress: number;
};

const bus = new Emitter<AppEvents>();
const off = bus.on('login', ({ userId }) => console.log(userId));   // payload inferred
bus.emit('login', { userId: 'u1' });
bus.emit('logout');                                                 // no payload required
bus.emit('progress', 50);
// bus.emit('login');                    // ✗ missing payload
// bus.emit('progress', 'x');            // ✗ wrong type
// bus.on('nope', () => {});             // ✗ unknown event
```
**Looks for:** generic constraints tied to a key (`K extends keyof E`), mapped type for storage, conditional rest args for optional payload, returning an unsubscribe function.
**Follow-ups:** `once`, async handlers, wildcard events, make `EventMap` an `interface` (index signature compatibility issue: `interface` types don't satisfy `Record<string, unknown>` → use `E extends { [K in keyof E]: unknown }`).

---

## Q8: Extract Types from Values: `ReturnType`, `Parameters`, `typeof`, `as const`, `satisfies` ⭐⭐

**Prompt:** Given a runtime config object and an API function map, derive types without duplicating definitions.

```ts
const ROUTES = {
  home: '/',
  user: '/users/:id',
  settings: '/settings',
} as const satisfies Record<string, `/${string}`>;
// `as const`: literal + readonly; `satisfies`: validates shape without widening

type RouteName = keyof typeof ROUTES;                     // 'home' | 'user' | 'settings'
type RoutePath = (typeof ROUTES)[RouteName];              // '/' | '/users/:id' | '/settings'

const STATUSES = ['pending', 'active', 'archived'] as const;
type Status = (typeof STATUSES)[number];                  // 'pending' | 'active' | 'archived'
const isStatus = (s: string): s is Status => (STATUSES as readonly string[]).includes(s);

// Derive from functions
async function fetchUser(id: string) { return { id, name: 'Asha', roles: ['admin'] as const }; }
type User = Awaited<ReturnType<typeof fetchUser>>;        // { id: string; name: string; roles: readonly ['admin'] }
type FetchUserArgs = Parameters<typeof fetchUser>;        // [id: string]

// API client map typed from implementation
const api = {
  getUser: (id: string) => Promise.resolve({ id }),
  listUsers: (page: number, size = 20) => Promise.resolve([{ id: 'x' }]),
};
type Api = typeof api;
type ApiResult<K extends keyof Api> = Awaited<ReturnType<Api[K]>>;
type ListResult = ApiResult<'listUsers'>;                 // { id: string }[]

// Extract params from a route template
type RouteParams<P extends string> =
  P extends `${string}:${infer Param}/${infer Rest}` ? Param | RouteParams<`/${Rest}`> :
  P extends `${string}:${infer Param}` ? Param : never;
type UserParams = RouteParams<'/users/:id/posts/:postId'>;   // 'id' | 'postId'
```
**Looks for:** single source of truth (value → type), `as const`, `typeof`, indexed access with `[number]`, `satisfies` difference vs annotation/`as`.
**Follow-ups:** why `enum` is often replaced by this pattern, `keyof typeof` on enums, `Object.entries` typing, `ReturnType` of generic functions.

---

## Q9: Mapped Types with Key Remapping and Template Literals ⭐⭐⭐

**Prompt:** Generate `getX/setX` accessor types from an object type, prefix all keys, convert snake_case keys to camelCase, and make some keys required while others optional.

```ts
type Getters<T> = { [K in keyof T as `get${Capitalize<string & K>}`]: () => T[K] };
type Setters<T> = { [K in keyof T as `set${Capitalize<string & K>}`]: (value: T[K]) => void };
type Accessors<T> = Getters<T> & Setters<T>;

interface Person { name: string; age: number }
type PersonAccessors = Accessors<Person>;
// { getName(): string; getAge(): number; setName(v: string): void; setAge(v: number): void }

type PrefixKeys<T, P extends string> = { [K in keyof T as `${P}${string & K}`]: T[K] };

// snake_case → camelCase on keys
type SnakeToCamel<S extends string> =
  S extends `${infer Head}_${infer Tail}` ? `${Head}${SnakeToCamel<Capitalize<Tail>>}` : S;
type CamelizeKeys<T> = { [K in keyof T as K extends string ? SnakeToCamel<K> : K]: T[K] };

type ApiUser = { user_id: number; first_name: string; created_at: string };
type DomainUser = CamelizeKeys<ApiUser>;     // { userId: number; firstName: string; createdAt: string }

// Prettify: flatten intersections for readability
type Prettify<T> = { [K in keyof T]: T[K] } & {};

// Make selected keys optional / required
type PartialBy<T, K extends keyof T> = Prettify<Omit<T, K> & Partial<Pick<T, K>>>;
type RequiredBy<T, K extends keyof T> = Prettify<Omit<T, K> & Required<Pick<T, K>>>;
type CreateUser = PartialBy<{ id: string; name: string; email: string }, 'id'>;  // id optional

// Filter keys by value type
type KeysOfType<T, V> = { [K in keyof T]-?: T[K] extends V ? K : never }[keyof T];
type StringKeys = KeysOfType<{ a: string; b: number; c: string }, string>;       // 'a' | 'c'
```
**Looks for:** `as` clause in mapped types, intrinsic string types, recursion with `infer`, knowing that `string & K` narrows `keyof` (which can include `number | symbol`), the "mapped type then index" trick to build unions.
**Follow-ups:** runtime counterpart (implementing `camelizeKeys` with matching types), distributive behavior, compile-time cost/recursion limits.

---

## Q10: Type a React Component and Hook Generically ⭐⭐⭐

**Prompt:** Create a generic `<List<T>>` component, a polymorphic `Button` accepting native button props, and a typed `useLocalStorage<T>` hook.

```tsx
import { useState, useEffect, type ReactNode, type ComponentPropsWithoutRef, type ElementType } from 'react';

// 1) Generic list component
interface ListProps<T> {
  items: readonly T[];
  getKey: (item: T) => string | number;
  renderItem: (item: T, index: number) => ReactNode;
  emptyState?: ReactNode;
}
function List<T>({ items, getKey, renderItem, emptyState = null }: ListProps<T>) {
  if (items.length === 0) return <>{emptyState}</>;
  return <ul>{items.map((item, i) => <li key={getKey(item)}>{renderItem(item, i)}</li>)}</ul>;
}
// <List items={users} getKey={u => u.id} renderItem={u => u.name} />   // T inferred as User

// 2) Button reusing native props + variants
type ButtonProps = ComponentPropsWithoutRef<'button'> & {
  variant?: 'primary' | 'secondary';
  loading?: boolean;
};
function Button({ variant = 'primary', loading, children, disabled, ...rest }: ButtonProps) {
  return <button {...rest} disabled={disabled || loading} data-variant={variant}>{loading ? '…' : children}</button>;
}

// 3) Polymorphic `as` prop
type PolymorphicProps<E extends ElementType, P = {}> =
  P & Omit<ComponentPropsWithoutRef<E>, keyof P | 'as'> & { as?: E };

function Text<E extends ElementType = 'span'>({ as, ...rest }: PolymorphicProps<E>) {
  const Tag: ElementType = as ?? 'span';
  return <Tag {...rest} />;
}
// <Text as="a" href="/x">link</Text>   // `href` allowed; <Text href="/x"> without as → error

// 4) Typed hook with JSON serialization + SSR-safe init
function useLocalStorage<T>(key: string, initial: T | (() => T)) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage.getItem(key) : null;
      if (raw !== null) return JSON.parse(raw) as T;
    } catch { /* ignore corrupted data */ }
    return typeof initial === 'function' ? (initial as () => T)() : (initial as T);
  });
  useEffect(() => {
    try { window.localStorage.setItem(key, JSON.stringify(value)); } catch { /* quota */ }
  }, [key, value]);
  return [value, setValue] as const;     // `as const` → readonly tuple [T, Dispatch<SetStateAction<T>>]
}
const [theme, setTheme] = useLocalStorage<'light' | 'dark'>('theme', 'light');
```
**Looks for:** generic components (`function List<T>` and the `<T,>` arrow-function syntax in `.tsx`), reusing DOM prop types, `as const` for tuple returns, safe JSON parsing, discriminated union props for mutually exclusive props.
**Follow-ups:** `forwardRef` with generics (React 19 allows `ref` as a prop), `React.ComponentProps<typeof X>`, event handler types, context with non-null default pattern, mutually exclusive props (`{ href: string; onClick?: never } | { onClick: () => void; href?: never }`).

---

## Interview-Day Tips (TypeScript)

1. **Prefer inference + explicit public API types**; don't annotate everything.
2. Reach for **`unknown`, discriminated unions, and `never` exhaustiveness** rather than `any` and boolean flags; explain how they prevent bugs.
3. When writing type-level code, **explain in plain English** each piece (`infer`, mapped types, distributive conditionals) and add **example usages** as you go.
4. Mention **runtime vs compile-time** whenever data crosses a boundary (API, storage, forms) and propose schema validation.
5. Be honest about trade-offs: **complex types can hurt compile time and readability**; prefer simpler types when they suffice.
6. Know the config: **`strict`**, `noUncheckedIndexedAccess`, `isolatedModules`, `moduleResolution`, and what each protects against.
7. Practice implementing utility types from memory and typing a **generic function, hook, and component** under time pressure.
