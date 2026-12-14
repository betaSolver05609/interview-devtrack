# React: Interview Refresher + 10 Live Coding Questions

Target: 3–8 years of experience. Interviews combine **mental-model questions** (rendering, reconciliation, effects, closures) with **live builds** (typeahead, infinite scroll, modal, form, custom hooks) and **performance debugging**. Version note: examples target React 18/19 (function components + hooks). Check the current docs for newest APIs; React 19 features are flagged.

---

# PART 1: REFRESHER

## 1. Core Mental Model

- **UI = f(state).** Components are functions returning a description (React elements). React compares the new description to the previous one (**reconciliation**) and commits minimal DOM changes.
- **Render phase** (pure; calculates what to show; may run multiple times/be discarded, e.g., Strict Mode double-invokes) vs. **commit phase** (DOM updates; layout effects, then passive effects).
- A component re-renders when: its **state changes**, its **parent re-renders** (even if props are equal, unless memoized), or a **context** it consumes changes. Props changing isn't the cause, the parent re-render is.
- **State updates are batched** (React 18 batches everywhere, including promises/timeouts) and **asynchronous**: `setX(x + 1)` doesn't change `x` in the current render. Use the functional form `setX(prev => prev + 1)` when new state depends on old state.
- **State is a snapshot:** each render has its own props/state/handlers (closures). Stale closures arise when an effect/callback captures old values.
- Never mutate state/props; create new objects/arrays (immutability enables cheap change detection).

## 2. Reconciliation and Keys

- Same element type at the same position → update; different type → unmount/remount (state lost).
- **Keys** identify list items across renders: stable and unique among siblings (use IDs). Using array **index** as key breaks state/order when items are reordered/inserted/removed (input values and component state jump to wrong rows). Changing a `key` intentionally **resets** a component's state.
- Don't define components inside components (new type each render → remount every time).

## 3. Hooks: What to Know Cold

| Hook | Purpose | Gotchas |
|---|---|---|
| `useState` | Local state; lazy init `useState(() => expensive())` | Setter identity stable; object state must be replaced, not mutated |
| `useReducer` | Complex/related state, state machines, dispatch passed down | Reducer must be pure |
| `useEffect` | Sync with external systems (subscriptions, fetch, timers, DOM APIs) | Dependency array rules, cleanup, Strict Mode double-mount in dev |
| `useLayoutEffect` | Measure/mutate DOM before paint | Blocks paint; avoid in SSR (warning) |
| `useRef` | Mutable box that doesn't trigger re-render; DOM refs; previous values; timers | Don't read/write `ref.current` during render for logic |
| `useMemo` / `useCallback` | Cache a computed value / function identity | Optimization only; has cost; useful for expensive calc or stable props to memoized children / effect deps |
| `useContext` | Read context | All consumers re-render when value changes (split contexts; memoize value) |
| `useId` | Stable unique IDs (a11y labels) SSR-safe | |
| `useTransition` / `useDeferredValue` | Mark updates non-urgent; keep UI responsive | Concurrent features |
| `useSyncExternalStore` | Subscribe to external stores safely (Redux/Zustand use it) | |
| `useImperativeHandle` | Customize ref exposed to parent | Rare |
| React 19: `use`, `useActionState`, `useFormStatus`, `useOptimistic` | Read promise/context in render; form actions; optimistic UI | Know the idea; verify APIs in docs |

**Rules of Hooks:** call hooks at the top level (no conditions/loops/nested functions), only in components or custom hooks. Reason: React identifies hooks by call order.

### `useEffect` Deep Dive
```js
useEffect(() => {
  const controller = new AbortController();
  fetch(url, { signal: controller.signal }).then(...).catch(...);
  return () => controller.abort();            // cleanup runs before next effect and on unmount
}, [url]);                                    // re-run when `url` changes
```
- No deps → every render; `[]` → mount/unmount only; `[a, b]` → when changed (shallow `Object.is`).
- **Don't use effects for derived data** (compute during render) or **for event-driven logic** (put in the handler). "You might not need an effect."
- Race conditions: stale responses overwrite newer ones → abort or ignore flag.
- Strict Mode (dev) mounts → unmounts → mounts to surface missing cleanups; it's not a bug.
- **Stale closure** example: `setInterval(() => setCount(count + 1))` with `[]` deps → stuck. Fix: `setCount(c => c + 1)`.
- Lint rule `react-hooks/exhaustive-deps` is your friend; fix the code instead of disabling.

## 4. Component Patterns

- **Controlled vs. uncontrolled** inputs: controlled → value in React state (`value` + `onChange`); uncontrolled → DOM holds value (read via ref/FormData). Mixing → warning.
- **Lifting state up**, **composition over inheritance** (`children`, render props, slots), **custom hooks** to share logic (not state), **compound components** (Tabs + Tab with context), **container/presentational**, **HOCs** (legacy-ish), **render props**, **controlled/uncontrolled API for your own components**, **error boundaries** (class-based or `react-error-boundary`; catch render errors, not event handlers/async).
- **Portals** (`createPortal`) for modals/tooltips; **Suspense** for loading (lazy code + data with supporting frameworks); `React.lazy` for code-splitting.
- **Refs:** DOM access, focus management, imperative APIs; in React 19 `ref` is a normal prop for function components (`forwardRef` mostly unnecessary).

## 5. Performance

- Measure first (React DevTools Profiler, "why did this render"). Typical wins, in order:
  1. **Move state down / lift content up** (colocate state; pass `children` so parents re-rendering doesn't re-render them).
  2. **Split contexts** or use selectors/stores (Zustand/Redux) to avoid whole-tree re-renders.
  3. `React.memo` for expensive pure children **plus** stable props (`useCallback`/`useMemo`).
  4. **Virtualize** long lists (react-window, TanStack Virtual).
  5. **Code-split** (`lazy`, route-level), lazy-load heavy libs, image optimization.
  6. `useTransition`/`useDeferredValue` for expensive non-urgent updates (filtering big lists).
  7. Avoid creating components/objects inline when they cause child re-renders with memo.
- **React Compiler** (opt-in, stable in recent versions) auto-memoizes; know that manual memoization is becoming less necessary but understanding re-render causes remains essential.
- `useMemo` is not a semantic guarantee, only a performance hint.

## 6. State Management Landscape

| Need | Tool |
|---|---|
| Local UI state | `useState`/`useReducer` |
| Cross-tree light state (theme, auth user) | Context |
| Global client state | Redux Toolkit, Zustand, Jotai, Recoil (legacy) |
| **Server state** (fetching, caching, invalidation, retries) | **TanStack Query**, SWR, RTK Query; (RSC/frameworks like Next for data) |
| Forms | React Hook Form, Formik, native `FormData`/Actions |
| URL state | Router search params |

Key interview point: **separate server state from client state**; most "global state" is actually cached server data.

## 7. Server Components and Modern React (High-Level)

- **React Server Components (RSC):** run on the server only; can `await` data directly; send zero JS for those components; can't use state/effects/browser APIs. Client Components (`'use client'`) hydrate in the browser. Frameworks (Next.js App Router) implement RSC.
- **SSR** (HTML on server, then hydration) vs **CSR** vs **SSG** vs streaming SSR with Suspense. **Hydration mismatch** errors come from server/client output differing (dates, random, `window` checks).
- **Actions** (React 19): `<form action={fn}>`, `useActionState`, `useFormStatus`, `useOptimistic`; **`use(promise)`**; document metadata support; ref as prop; improved Suspense/error reporting.

## 8. Testing

- **React Testing Library**: test behavior, query by role/label/text (`getByRole`), `userEvent`, `findBy*` for async, `waitFor`. Avoid testing implementation details (state, internals). Mock network with MSW. Jest/Vitest. E2E: Playwright/Cypress. Accessibility tests: `jest-axe`.

## 9. Common Pitfalls (Great Interview Fodder)

| Pitfall | Fix |
|---|---|
| `useEffect` infinite loop (object/array/function in deps recreated each render, setState in effect without guard) | Stabilize via `useMemo/useCallback`, move inside effect, correct deps |
| Stale closure in intervals/handlers | Functional updates, refs, correct deps |
| Mutating state (`arr.push; setArr(arr)`) | Copy: `[...arr, x]` |
| Index as key | Stable IDs |
| Derived state stored in `useState` (copying props to state) | Compute during render or reset with `key` |
| Fetch in effect with no cleanup → race/memory leak | `AbortController`, ignore flag, or TanStack Query |
| Conditional hooks | Move condition inside the hook |
| Context value recreated each render → all consumers re-render | `useMemo(value)`, split contexts |
| Unnecessary `useMemo/useCallback` everywhere | Measure; use where identity matters |
| `{count && <X/>}` renders `0` | Use `count > 0 &&` or ternary |
| Using `async` function directly in `useEffect` | Define inner async function and call it |
| Setting state during render | Only allowed for derived-state-from-props pattern; prefer other designs |

## 10. Rapid-Fire Q&A

| Question | Short answer |
|---|---|
| Virtual DOM? | In-memory tree of elements; React diffs to update the real DOM efficiently |
| Why keys? | Identify items across renders for correct reuse/reordering |
| State vs props? | State: owned/mutable by component (via setters); props: read-only inputs |
| `useEffect` vs `useLayoutEffect`? | After paint (async) vs before paint (sync, blocking) |
| `useMemo` vs `useCallback`? | Cache value vs cache function (`useCallback(fn, d)` ≡ `useMemo(() => fn, d)`) |
| Why not mutate state? | Change detection uses reference equality; breaks memoization/batched updates |
| What causes re-render? | State/context change or parent re-render |
| Controlled vs uncontrolled? | React state owns input vs DOM owns input |
| What is lifting state up? | Moving shared state to the nearest common ancestor |
| Error boundaries catch? | Render/lifecycle errors in children; not event handlers, async, SSR |
| `React.memo` vs `useMemo`? | Memoize component render vs memoize a value |
| Prop drilling solutions? | Composition, context, state libraries |
| Why hooks order matters? | React maps hook calls by order per component |
| Fragment? | Group children without extra DOM node |
| `StrictMode`? | Dev-only checks: double render/effects to find impurities |
| Suspense? | Declarative loading boundaries for lazy code/data |
| SSR vs CSR? | Server-rendered HTML + hydration vs client-rendered |
| What's hydration? | Attaching event handlers/state to server HTML |

---

# PART 2: 10 LIVE CODING QUESTIONS

Format: **Prompt → Looks for → Solution → Follow-ups.** Solutions are in plain JSX (works in TS with types added). Clarify requirements first: *loading/error/empty states? accessibility? keyboard support?*

---

## Q1: Todo List (Add, Toggle, Delete, Filter) ⭐

**Prompt:** Build a todo app: add on Enter/click, toggle complete, delete, filter All/Active/Done, show remaining count. Persist to `localStorage`.

**Looks for:** immutable updates, keys with stable IDs, derived values computed in render (not stored), controlled input, semantics (`form`, `ul`, `button`, labels), lazy state init.

```jsx
import { useState, useEffect, useMemo, useId } from 'react';

const FILTERS = { all: () => true, active: t => !t.done, done: t => t.done };

export default function Todos() {
  const [todos, setTodos] = useState(() => {
    try { return JSON.parse(localStorage.getItem('todos')) ?? []; } catch { return []; }
  });
  const [text, setText] = useState('');
  const [filter, setFilter] = useState('all');
  const inputId = useId();

  useEffect(() => { localStorage.setItem('todos', JSON.stringify(todos)); }, [todos]);

  const visible = useMemo(() => todos.filter(FILTERS[filter]), [todos, filter]);   // derived, not stored
  const remaining = todos.filter(FILTERS.active).length;

  function addTodo(e) {
    e.preventDefault();
    const title = text.trim();
    if (!title) return;
    setTodos(prev => [...prev, { id: crypto.randomUUID(), title, done: false }]);
    setText('');
  }
  const toggle = id => setTodos(prev => prev.map(t => (t.id === id ? { ...t, done: !t.done } : t)));
  const remove = id => setTodos(prev => prev.filter(t => t.id !== id));

  return (
    <main>
      <h1>Todos</h1>
      <form onSubmit={addTodo}>
        <label htmlFor={inputId}>New todo</label>
        <input id={inputId} value={text} onChange={e => setText(e.target.value)} placeholder="What needs doing?" />
        <button type="submit">Add</button>
      </form>

      <div role="group" aria-label="Filter todos">
        {Object.keys(FILTERS).map(f => (
          <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>{f}</button>
        ))}
      </div>

      <ul>
        {visible.map(t => (
          <li key={t.id}>
            <label style={{ textDecoration: t.done ? 'line-through' : 'none' }}>
              <input type="checkbox" checked={t.done} onChange={() => toggle(t.id)} /> {t.title}
            </label>
            <button type="button" aria-label={`Delete ${t.title}`} onClick={() => remove(t.id)}>×</button>
          </li>
        ))}
      </ul>
      <p>{remaining} item{remaining === 1 ? '' : 's'} left</p>
    </main>
  );
}
```
**Follow-ups:** edit-in-place, `useReducer` refactor, undo, drag-reorder, optimistic server sync, memoizing `TodoItem` with `React.memo`, why `crypto.randomUUID()` not `Math.random()` or index for keys.

---

## Q2: Debounced Search / Typeahead with Race-Condition Handling ⭐⭐

**Prompt:** Search box calling `/api/search?q=`; debounce 300ms; show loading/error/empty; ignore stale responses; keyboard-navigable results (arrow keys + Enter).

**Looks for:** `useDebouncedValue`, `AbortController` cleanup, state machine for status, accessible combobox attributes.

```jsx
import { useEffect, useState, useRef } from 'react';

function useDebouncedValue(value, delay = 300) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(id);
  }, [value, delay]);
  return debounced;
}

export default function Typeahead({ onSelect }) {
  const [query, setQuery] = useState('');
  const debounced = useDebouncedValue(query.trim(), 300);
  const [state, setState] = useState({ status: 'idle', items: [], error: null });
  const [active, setActive] = useState(-1);
  const listId = 'search-results';

  useEffect(() => {
    if (!debounced) { setState({ status: 'idle', items: [], error: null }); return; }
    const controller = new AbortController();
    setState(s => ({ ...s, status: 'loading', error: null }));
    fetch(`/api/search?q=${encodeURIComponent(debounced)}`, { signal: controller.signal })
      .then(res => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json(); })
      .then(items => { setState({ status: 'success', items, error: null }); setActive(-1); })
      .catch(err => { if (err.name !== 'AbortError') setState({ status: 'error', items: [], error: err.message }); });
    return () => controller.abort();                    // cancels stale request when query changes/unmounts
  }, [debounced]);

  function onKeyDown(e) {
    const n = state.items.length;
    if (!n) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(i => (i + 1) % n); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(i => (i - 1 + n) % n); }
    else if (e.key === 'Enter' && active >= 0) { onSelect?.(state.items[active]); }
    else if (e.key === 'Escape') { setQuery(''); }
  }

  return (
    <div>
      <input
        role="combobox" aria-expanded={state.items.length > 0} aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={active >= 0 ? `opt-${active}` : undefined}
        value={query} onChange={e => setQuery(e.target.value)} onKeyDown={onKeyDown} placeholder="Search…"
      />
      <div aria-live="polite">
        {state.status === 'loading' && 'Loading…'}
        {state.status === 'error' && `Error: ${state.error}`}
        {state.status === 'success' && state.items.length === 0 && 'No results'}
      </div>
      <ul id={listId} role="listbox">
        {state.items.map((item, i) => (
          <li key={item.id} id={`opt-${i}`} role="option" aria-selected={i === active}
              onMouseDown={() => onSelect?.(item)} style={{ background: i === active ? '#e7f5ff' : undefined }}>
            {item.name}
          </li>
        ))}
      </ul>
    </div>
  );
}
```
**Follow-ups:** cache previous queries, min length, highlight matched text, replace with TanStack Query (`useQuery({ queryKey, queryFn, enabled })`), `useDeferredValue` alternative (no fixed delay), why debounce the *value* rather than the handler.

---

## Q3: `useFetch` Custom Hook with Abort, Refetch, and Caching Hook ⭐⭐

**Prompt:** Write `useFetch(url, options)` returning `{ data, error, loading, refetch }` that cancels in-flight requests and avoids setting state after unmount.

```jsx
import { useCallback, useEffect, useReducer, useRef } from 'react';

function reducer(state, action) {
  switch (action.type) {
    case 'start':   return { ...state, loading: true, error: null };
    case 'success': return { data: action.data, loading: false, error: null };
    case 'error':   return { ...state, loading: false, error: action.error };
    default: return state;
  }
}

export function useFetch(url, { enabled = true } = {}) {
  const [state, dispatch] = useReducer(reducer, { data: null, loading: false, error: null });
  const controllerRef = useRef(null);

  const run = useCallback(async () => {
    controllerRef.current?.abort();                     // cancel previous
    const controller = new AbortController();
    controllerRef.current = controller;
    dispatch({ type: 'start' });
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      dispatch({ type: 'success', data });
    } catch (error) {
      if (error.name !== 'AbortError') dispatch({ type: 'error', error });
    }
  }, [url]);

  useEffect(() => {
    if (!enabled || !url) return;
    run();
    return () => controllerRef.current?.abort();        // abort on unmount / url change
  }, [run, enabled, url]);

  return { ...state, refetch: run };
}

// Usage
function UserCard({ id }) {
  const { data, loading, error, refetch } = useFetch(`/api/users/${id}`);
  if (loading) return <p>Loading…</p>;
  if (error) return <button onClick={refetch}>Retry ({error.message})</button>;
  return <h2>{data?.name}</h2>;
}
```
**Looks for:** reducer for related state, cleanup, `useCallback` for stable `run`, handling `AbortError`, refetch API.
**Follow-ups:** in-memory cache + dedupe in-flight requests, stale-while-revalidate, polling with cleanup, why TanStack Query/SWR exist (and when hand-rolled is fine), React 19 `use(promise)` + Suspense.

---

## Q4: Infinite Scroll ⭐⭐

**Prompt:** Load paginated items; fetch the next page when the user nears the bottom; handle loading, end-of-list, and errors; avoid duplicate fetches.

```jsx
import { useState, useEffect, useRef, useCallback } from 'react';

export default function InfiniteList() {
  const [items, setItems] = useState([]);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('idle');         // idle | loading | error | done
  const loadingRef = useRef(false);                     // guard against double-trigger

  const loadPage = useCallback(async (p) => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setStatus('loading');
    try {
      const res = await fetch(`/api/items?page=${p}&limit=20`);
      if (!res.ok) throw new Error('Failed');
      const { items: next, hasMore } = await res.json();
      setItems(prev => [...prev, ...next]);
      setStatus(hasMore ? 'idle' : 'done');
    } catch {
      setStatus('error');
    } finally {
      loadingRef.current = false;
    }
  }, []);

  useEffect(() => { loadPage(page); }, [page, loadPage]);

  // Sentinel observed via callback ref (re-attaches if the node changes)
  const observerRef = useRef(null);
  const sentinelRef = useCallback(node => {
    observerRef.current?.disconnect();
    if (!node) return;
    observerRef.current = new IntersectionObserver(
      ([entry]) => { if (entry.isIntersecting && !loadingRef.current) setPage(p => p + 1); },
      { rootMargin: '200px' }                            // prefetch before reaching the bottom
    );
    observerRef.current.observe(node);
  }, []);

  return (
    <>
      <ul>{items.map(i => <li key={i.id}>{i.title}</li>)}</ul>
      {status === 'error' && <button onClick={() => loadPage(page)}>Retry</button>}
      {status === 'loading' && <p role="status">Loading…</p>}
      {status === 'done' && <p>You've reached the end.</p>}
      {(status === 'idle' || status === 'loading') && <div ref={sentinelRef} style={{ height: 1 }} />}
    </>
  );
}
```
**Looks for:** `IntersectionObserver` (not scroll listeners), duplicate-request guard, cleanup, error + retry, accessibility.
**Follow-ups:** virtualization for thousands of rows (`react-window`), cursor-based vs page-based pagination, restoring scroll position, TanStack Query `useInfiniteQuery`, "Load more" button fallback for a11y.

---

## Q5: Accordion and Tabs (Compound Components) ⭐⭐

**Prompt:** Build a reusable `Accordion` supporting single or multiple open panels, with keyboard support and ARIA; then show how you'd build `Tabs` as compound components with context.

```jsx
import { createContext, useContext, useId, useState } from 'react';

const AccordionCtx = createContext(null);

export function Accordion({ children, multiple = false, defaultOpen = [] }) {
  const [open, setOpen] = useState(() => new Set(defaultOpen));
  const toggle = id => setOpen(prev => {
    const next = new Set(multiple ? prev : []);
    prev.has(id) ? next.delete(id) : next.add(id);
    return next;
  });
  return <AccordionCtx.Provider value={{ open, toggle }}><div>{children}</div></AccordionCtx.Provider>;
}

export function AccordionItem({ id, title, children }) {
  const { open, toggle } = useContext(AccordionCtx);
  const uid = useId();
  const isOpen = open.has(id);
  return (
    <div>
      <h3>
        <button id={`${uid}-btn`} aria-expanded={isOpen} aria-controls={`${uid}-panel`} onClick={() => toggle(id)}>
          {title}
        </button>
      </h3>
      <div id={`${uid}-panel`} role="region" aria-labelledby={`${uid}-btn`} hidden={!isOpen}>{children}</div>
    </div>
  );
}

// Usage
// <Accordion multiple defaultOpen={['a']}>
//   <AccordionItem id="a" title="Shipping">…</AccordionItem>
//   <AccordionItem id="b" title="Returns">…</AccordionItem>
// </Accordion>

// --- Tabs as compound components ---
const TabsCtx = createContext(null);
export function Tabs({ defaultValue, children }) {
  const [value, setValue] = useState(defaultValue);
  return <TabsCtx.Provider value={{ value, setValue }}>{children}</TabsCtx.Provider>;
}
Tabs.List = ({ children }) => <div role="tablist">{children}</div>;
Tabs.Tab = function Tab({ value: v, children }) {
  const { value, setValue } = useContext(TabsCtx);
  const selected = value === v;
  return <button role="tab" aria-selected={selected} tabIndex={selected ? 0 : -1} onClick={() => setValue(v)}>{children}</button>;
};
Tabs.Panel = function Panel({ value: v, children }) {
  const { value } = useContext(TabsCtx);
  return value === v ? <div role="tabpanel">{children}</div> : null;
};
```
**Looks for:** composition API design, context for implicit state sharing, `Set` immutability, ARIA, controlled vs uncontrolled variants (`value`/`onValueChange` props).
**Follow-ups:** make it controlled/uncontrolled, arrow-key roving focus for Tabs, animate height, performance (memoize context value), why compound components beat prop-heavy APIs.

---

## Q6: Star Rating Component ⭐

**Prompt:** Build a 5-star rating with hover preview, click to set, keyboard support, and a read-only mode.

```jsx
import { useState } from 'react';

export default function StarRating({ value, onChange, max = 5, readOnly = false }) {
  const [hover, setHover] = useState(0);
  const display = hover || value;

  return (
    <div role="radiogroup" aria-label="Rating" onMouseLeave={() => setHover(0)}>
      {Array.from({ length: max }, (_, i) => {
        const n = i + 1;
        return (
          <button
            key={n} type="button" role="radio" aria-checked={value === n} aria-label={`${n} star${n > 1 ? 's' : ''}`}
            disabled={readOnly}
            onMouseEnter={() => !readOnly && setHover(n)}
            onFocus={() => !readOnly && setHover(n)} onBlur={() => setHover(0)}
            onClick={() => onChange?.(n === value ? 0 : n)}        // click again to clear
            style={{ background: 'none', border: 0, fontSize: 28, cursor: readOnly ? 'default' : 'pointer', color: n <= display ? '#f59f00' : '#ced4da' }}
          >
            ★
          </button>
        );
      })}
    </div>
  );
}

// Usage: controlled
function Demo() {
  const [rating, setRating] = useState(3);
  return <StarRating value={rating} onChange={setRating} />;
}
```
**Looks for:** controlled component API (`value`/`onChange`), hover state separate from value, accessibility, array generation without index-as-state, edge cases (clear, read-only).
**Follow-ups:** half stars, fractional display (`width: %` overlay), `useMemo` unnecessary here (explain), uncontrolled fallback with `defaultValue`.

---

## Q7: Modal with Portal, Focus Management, and Esc/Backdrop Close ⭐⭐⭐

**Prompt:** Build `<Modal open onClose>` rendering into `document.body`, locking scroll, closing on Esc/backdrop, trapping focus, restoring focus to the opener.

```jsx
import { useEffect, useRef, useId } from 'react';
import { createPortal } from 'react-dom';

const FOCUSABLE = 'a[href], button:not([disabled]), textarea, input, select, [tabindex]:not([tabindex="-1"])';

export function Modal({ open, onClose, title, children }) {
  const dialogRef = useRef(null);
  const previouslyFocused = useRef(null);
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    previouslyFocused.current = document.activeElement;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';                           // scroll lock

    const dialog = dialogRef.current;
    (dialog.querySelector(FOCUSABLE) ?? dialog).focus();

    function onKeyDown(e) {
      if (e.key === 'Escape') { onClose(); return; }
      if (e.key === 'Tab') {                                          // focus trap
        const nodes = [...dialog.querySelectorAll(FOCUSABLE)];
        if (!nodes.length) { e.preventDefault(); return; }
        const first = nodes[0], last = nodes[nodes.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    }
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
      previouslyFocused.current?.focus?.();                           // restore focus
    };
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div className="backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}
         style={{ position: 'fixed', inset: 0, background: 'rgb(0 0 0 / .5)', display: 'grid', placeItems: 'center' }}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
           style={{ background: '#fff', padding: 24, borderRadius: 12, minWidth: 320 }}>
        <h2 id={titleId}>{title}</h2>
        {children}
        <button type="button" onClick={onClose}>Close</button>
      </div>
    </div>,
    document.body
  );
}
```
Mention the simpler modern route: a native `<dialog>` with a ref and `showModal()` inside an effect gives focus trap/Esc/backdrop with far less code.
**Looks for:** portals, effect cleanup (remove listeners, restore overflow/focus), keyboard trapping, ARIA, `onClose` stability (parent should `useCallback`, or store in a ref).
**Follow-ups:** nested modals/stack, animations with unmount delay, `inert` for background, SSR safety (`document` only in effects), event bubbling through portals (React synthetic events bubble through the React tree, not the DOM tree).

---

## Q8: Controlled Form with Validation and Async Submit ⭐⭐

**Prompt:** Registration form (name, email, password, confirm). Validate on blur and on submit, disable submit while pending, show server errors, and reset on success. Avoid libraries first, then discuss them.

```jsx
import { useState } from 'react';

const validators = {
  name: v => (v.trim() ? '' : 'Name is required'),
  email: v => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? '' : 'Enter a valid email'),
  password: v => (v.length >= 8 ? '' : 'At least 8 characters'),
  confirm: (v, all) => (v === all.password ? '' : 'Passwords do not match'),
};
const initial = { name: '', email: '', password: '', confirm: '' };

export default function RegisterForm() {
  const [values, setValues] = useState(initial);
  const [touched, setTouched] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState('');

  const errors = Object.fromEntries(Object.keys(validators).map(k => [k, validators[k](values[k], values)]));   // derived
  const isValid = Object.values(errors).every(e => !e);

  const handleChange = e => setValues(v => ({ ...v, [e.target.name]: e.target.value }));
  const handleBlur = e => setTouched(t => ({ ...t, [e.target.name]: true }));

  async function handleSubmit(e) {
    e.preventDefault();
    setTouched({ name: true, email: true, password: true, confirm: true });
    if (!isValid) return;
    setSubmitting(true); setServerError('');
    try {
      const res = await fetch('/api/register', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: values.name, email: values.email, password: values.password }),
      });
      if (!res.ok) throw new Error((await res.json()).message ?? 'Registration failed');
      setValues(initial); setTouched({});
    } catch (err) {
      setServerError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  const field = (name, label, type = 'text') => (
    <div>
      <label htmlFor={name}>{label}</label>
      <input id={name} name={name} type={type} value={values[name]} onChange={handleChange} onBlur={handleBlur}
             aria-invalid={Boolean(touched[name] && errors[name])} aria-describedby={`${name}-err`} autoComplete={name === 'email' ? 'email' : undefined} />
      <p id={`${name}-err`} role="alert">{touched[name] ? errors[name] : ''}</p>
    </div>
  );

  return (
    <form onSubmit={handleSubmit} noValidate>
      {field('name', 'Name')}
      {field('email', 'Email', 'email')}
      {field('password', 'Password', 'password')}
      {field('confirm', 'Confirm password', 'password')}
      {serverError && <p role="alert">{serverError}</p>}
      <button type="submit" disabled={submitting}>{submitting ? 'Submitting…' : 'Register'}</button>
    </form>
  );
}
```
**Looks for:** errors **derived** from values (no duplicated state), touched pattern, accessible errors, disabling duplicate submit, `try/finally`.
**Follow-ups:** React Hook Form + Zod resolver (uncontrolled inputs → fewer re-renders), React 19 `<form action>` + `useActionState`/`useFormStatus`, async username-availability validation with debounce, preventing data loss on navigation.

---

## Q9: Custom Hooks: `useLocalStorage`, `usePrevious`, `useOnClickOutside`, `useInterval` ⭐⭐

**Prompt:** Implement these hooks correctly (cleanup, stale closures, SSR safety).

```jsx
import { useState, useEffect, useRef, useCallback } from 'react';

// 1) useLocalStorage: lazy init, JSON-safe, sync across tabs
export function useLocalStorage(key, initial) {
  const [value, setValue] = useState(() => {
    try {
      const raw = typeof window !== 'undefined' ? localStorage.getItem(key) : null;
      return raw !== null ? JSON.parse(raw) : typeof initial === 'function' ? initial() : initial;
    } catch { return typeof initial === 'function' ? initial() : initial; }
  });

  useEffect(() => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} }, [key, value]);

  useEffect(() => {                                           // cross-tab sync
    const onStorage = e => { if (e.key === key && e.newValue !== null) setValue(JSON.parse(e.newValue)); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [key]);

  return [value, setValue];
}

// 2) usePrevious: ref updated after render
export function usePrevious(value) {
  const ref = useRef();
  useEffect(() => { ref.current = value; });                  // runs after render → during render it still holds the old value
  return ref.current;
}

// 3) useOnClickOutside: stable listener using latest handler
export function useOnClickOutside(ref, handler) {
  const handlerRef = useRef(handler);
  useEffect(() => { handlerRef.current = handler; }, [handler]);
  useEffect(() => {
    const listener = e => { if (ref.current && !ref.current.contains(e.target)) handlerRef.current(e); };
    document.addEventListener('pointerdown', listener);
    return () => document.removeEventListener('pointerdown', listener);
  }, [ref]);
}

// 4) useInterval (Dan Abramov's pattern): fixes stale closure, supports pause with null
export function useInterval(callback, delay) {
  const saved = useRef(callback);
  useEffect(() => { saved.current = callback; }, [callback]);
  useEffect(() => {
    if (delay === null) return;
    const id = setInterval(() => saved.current(), delay);
    return () => clearInterval(id);
  }, [delay]);
}

// Usage
function Clock() {
  const [t, setT] = useState(0);
  const [running, setRunning] = useState(true);
  useInterval(() => setT(x => x + 1), running ? 1000 : null);
  return <button onClick={() => setRunning(r => !r)}>{t}s {running ? '(pause)' : '(resume)'}</button>;
}
```
**Looks for:** the **latest-ref pattern** (store the callback in a ref to avoid re-subscribing), cleanup, lazy init, SSR guards, `storage` event semantics (fires in *other* tabs).
**Follow-ups:** `useSyncExternalStore` for localStorage, `useDebounce`/`useThrottle`, `useEventListener`, `useMediaQuery`, React 19 `useEffectEvent` (stable-API status: verify) as an official version of the latest-ref pattern.

---

## Q10: Diagnose and Fix Slow Re-Renders ⭐⭐⭐

**Prompt:** Typing in a search field lags in this app. Identify why and fix.

```jsx
// BEFORE
const ThemeContext = createContext();

function App() {
  const [theme, setTheme] = useState('light');
  const [query, setQuery] = useState('');
  const [products] = useState(makeProducts(5000));

  const filtered = products.filter(p => p.name.toLowerCase().includes(query.toLowerCase()));   // runs every render
  return (
    <ThemeContext.Provider value={{ theme, setTheme }}>        {/* new object every render → all consumers re-render */}
      <input value={query} onChange={e => setQuery(e.target.value)} />
      <ProductList products={filtered} onSelect={id => console.log(id)} />   {/* new function each render */}
      <Sidebar />
    </ThemeContext.Provider>
  );
}
function ProductList({ products, onSelect }) {
  return products.map(p => <ProductRow key={p.id} product={p} onSelect={onSelect} />);
}
function ProductRow({ product, onSelect }) { /* expensive-ish */ return <div onClick={() => onSelect(product.id)}>{product.name}</div>; }
```

**Diagnosis (say this out loud):** every keystroke updates `query` → `App` re-renders → (1) filter runs on 5000 items synchronously, (2) context value identity changes, so all consumers re-render, (3) `ProductList` and 5000 `ProductRow`s re-render because `onSelect` is a new function and nothing is memoized, (4) `Sidebar` re-renders needlessly. Confirm with the React Profiler ("Why did this render?").

```jsx
// AFTER
import { useState, useMemo, useCallback, useDeferredValue, memo, createContext } from 'react';

const ThemeContext = createContext(null);

function ThemeProvider({ children }) {                            // isolate theme state; `children` identity is stable
  const [theme, setTheme] = useState('light');
  const value = useMemo(() => ({ theme, setTheme }), [theme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

const ProductRow = memo(function ProductRow({ product, onSelect }) {
  return <div onClick={() => onSelect(product.id)}>{product.name}</div>;
});

const ProductList = memo(function ProductList({ products, onSelect }) {
  return products.map(p => <ProductRow key={p.id} product={p} onSelect={onSelect} />);
});

const Sidebar = memo(function Sidebar() { return <aside>…</aside>; });

function Catalog({ products }) {
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);                  // keep typing responsive; list updates at lower priority
  const filtered = useMemo(() => {
    const q = deferredQuery.toLowerCase();
    return products.filter(p => p.name.toLowerCase().includes(q));
  }, [products, deferredQuery]);
  const handleSelect = useCallback(id => console.log(id), []);   // stable identity

  return (
    <>
      <input value={query} onChange={e => setQuery(e.target.value)} />
      <ProductList products={filtered} onSelect={handleSelect} />
    </>
  );
}

export default function App() {
  const [products] = useState(() => makeProducts(5000));
  return (
    <ThemeProvider>
      <Catalog products={products} />
      <Sidebar />
    </ThemeProvider>
  );
}
```
Further wins to mention: **virtualize** the 5000-row list (`react-window`/TanStack Virtual) since rendering fewer DOM nodes beats memoizing 5000 rows; `useTransition` when the update is triggered by your own handler; move filtering to a Web Worker or server for huge datasets; React Compiler can auto-memoize but won't fix unnecessary work or giant lists.
**Looks for:** profiling first, identifying each cause (state placement, context identity, prop identity, expensive compute, list size), proportionate fixes, knowing `memo` fails when props change identity.
**Follow-ups:** why `useMemo` for the context value, selector-based stores to avoid context re-renders, measuring with `<Profiler>`, `key` vs `memo`, children-as-props trick to avoid re-rendering static subtrees.

---

## Interview-Day Tips (React)

1. **Clarify requirements** (states: loading/empty/error, accessibility, controlled vs uncontrolled) before coding; build the MVP, then iterate.
2. **Name state minimally**: store the source of truth, **derive the rest** during render.
3. Always think about **cleanup, race conditions, and stale closures** in effects.
4. Explain **why** (rendering model, identity, batching), not just *what*; mention **keys, immutability, and effect dependencies** proactively.
5. Treat **performance as measured work**: profile → identify cause → smallest fix → re-measure.
6. Use **semantic HTML + ARIA** in widgets; test with keyboard.
7. Know when to **reach for libraries** (TanStack Query, React Hook Form, Zustand) and what they solve; also when plain React is enough.
8. Be ready to discuss **Server Components/SSR/hydration** at a conceptual level, including their constraints.
