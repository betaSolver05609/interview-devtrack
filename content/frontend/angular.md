# Angular: Interview Refresher + 10 Live Coding Questions

Target: 3–8 years of experience. Angular interviews mix **framework internals** (change detection, DI, zones vs signals), **RxJS fluency**, **forms**, and **live builds** (typeahead, custom form controls, guards, reusable components). Version note: examples target modern Angular (v19+): standalone components by default, signals, the built-in control flow (`@if`/`@for`), `inject()`, and functional guards/interceptors. Interviewers still ask about NgModules, Zone.js and decorators-based APIs, so know both eras.

---

# PART 1: REFRESHER

## 1. Building Blocks

| Piece     | What it is                                         | Modern form                                                                                     |
| --------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Component | Class + template + styles; a directive with a view | `@Component({ selector, imports, template })`, standalone by default                            |
| Directive | Behavior on an existing element                    | Attribute directive (`[appTooltip]`), structural (`*ngIf`, now mostly replaced by control flow) |
| Pipe      | Pure transform used in templates                   | `{{ price                                                                                       | currency:'EUR' }}`, `@Pipe({ name, pure: true })` |
| Service   | Injectable class for shared logic/state            | `@Injectable({ providedIn: 'root' })` + `inject(MyService)`                                     |
| NgModule  | Legacy compilation/DI grouping unit                | Optional since v14; standalone is the default since v19                                         |

```ts
import { Component, input, output, computed } from '@angular/core';

@Component({
  selector: 'app-product-card',
  template: `
    <h3>{{ product().name }}</h3>
    <p>{{ priceLabel() }}</p>
    <button type="button" (click)="added.emit(product().id)">Add to cart</button>
  `,
})
export class ProductCard {
  readonly product = input.required<{ id: string; name: string; price: number }>();
  readonly added = output<string>();
  protected readonly priceLabel = computed(() => `€${this.product().price.toFixed(2)}`);
}
```

- **Standalone components** declare their template dependencies in `imports` (other components, directives, pipes). No module needed.
- **Bootstrapping:** `bootstrapApplication(App, { providers: [provideRouter(routes), provideHttpClient()] })`.
- **Selectors** are usually element selectors (`app-foo`); attribute selectors for directives (`[appFoo]`).

## 2. Templates and Control Flow

```html
@if (user(); as u) {
<p>Hi {{ u.name }}</p>
} @else {
<a routerLink="/login">Sign in</a>
} @for (item of items(); track item.id; let i = $index, last = $last) {
<li [class.last]="last">{{ i + 1 }}. {{ item.title }}</li>
} @empty {
<li>No items</li>
} @switch (status()) { @case ('loading') { <app-spinner /> } @case ('error') {
<p role="alert">Failed</p>
} @default { <app-table [rows]="rows()" /> } } @let total = subtotal() + shipping();
<p>Total: {{ total }}</p>
```

- **Bindings:** interpolation `{{ }}`, property `[value]`, attribute `[attr.aria-label]`, class `[class.active]`, style `[style.width.px]`, event `(click)`, two-way `[(ngModel)]` / `[(value)]` (banana in a box = property + `valueChange` event).
- **`track` is required** in `@for`. Track a stable id, never the object for immutable data (every new object is a new identity → DOM recreated). `track $index` only for static lists.
- **Template reference variables:** `<input #q (keyup.enter)="search(q.value)">`.
- **Safe navigation** `user?.name`, non-null assertion `user!.name`.
- **`@defer`** lazily loads a chunk of template and its dependencies: `@defer (on viewport) { <app-chart /> } @placeholder { … } @loading (minimum 300ms) { … }`. Triggers: `idle` (default), `viewport`, `interaction`, `hover`, `immediate`, `timer(2s)`, `when cond`; `prefetch on …` separately.

## 3. Signals: The Modern Reactivity Model

```ts
const count = signal(0); // writable
const double = computed(() => count() * 2); // derived, lazy, memoized
effect(() => console.log('count is', count())); // side effect, runs when deps change

count.set(5);
count.update((c) => c + 1);
```

- **Reading** a signal inside a template, `computed` or `effect` registers a dependency. Change detection knows exactly which components read a changed signal.
- **`computed`** is lazy and cached; it only recomputes when a dependency changed _and_ someone reads it. It must be pure.
- **`effect`** is for syncing to the outside world (localStorage, logging, imperative DOM/3rd-party APIs). **Not** for deriving state (use `computed`) and avoid setting signals in effects (cycles, glitches).
- **`linkedSignal`**: writable state that resets when a source changes, e.g. the selected option that resets when the option list changes.
- **`resource` / `httpResource`**: async data as signals (`value()`, `isLoading()`, `error()`, `reload()`); re-fetches when its `params` signal changes and cancels the stale request.
- **Signal-based component APIs:** `input()`, `input.required()`, `output()`, `model()` (two-way), `viewChild()`, `viewChildren()`, `contentChild()`, `contentChildren()`.
- **`untracked(() => …)`** reads without creating a dependency.
- **Equality:** signals skip notifications when `Object.is(old, new)`; mutate immutably (`update(list => [...list, x])`), not `list.push(x)`.

## 4. Change Detection

- **Classic model (Zone.js):** Zone.js monkey-patches async APIs (events, timers, XHR, promises). After any async task, Angular runs change detection **top-down over the whole tree**, comparing template bindings to their previous values.
- **`ChangeDetectionStrategy.OnPush`:** a component is checked only when an `@Input`/`input()` reference changes, an event fires inside it, an `async` pipe emits, a signal it reads changes, or `markForCheck()` is called. Forces immutable data flow; the default best practice.
- **Zoneless (`provideZonelessChangeDetection()`)**: no Zone.js. Change detection is scheduled by signals, template events, `async` pipe, `markForCheck`, and `setInput`. Smaller bundles, cleaner stack traces, no "why did CD run" mysteries. Default for new apps in recent versions. Mutating a plain field in a `setTimeout` will **not** update the view; use a signal.
- **`ExpressionChangedAfterItHasBeenCheckedError`** (dev only): a binding changed during the dev-mode second check pass, usually because a child changed parent state during CD or a getter returns a new value each time. Fix the data flow; don't wrap in `setTimeout`.
- **Lifecycle hooks:** `ngOnChanges` → `ngOnInit` → `ngDoCheck` → `ngAfterContentInit/Checked` → `ngAfterViewInit/Checked` → `ngOnDestroy`. Modern alternatives: `afterNextRender` / `afterEveryRender` for DOM work, `DestroyRef.onDestroy` / `takeUntilDestroyed()` for cleanup, `computed` instead of `ngOnChanges` for derived input values.

## 5. Dependency Injection

```ts
@Injectable({ providedIn: 'root' }) // app-wide singleton, tree-shakable
export class CartService {}

export class Checkout {
  private readonly cart = inject(CartService);
  private readonly config = inject(APP_CONFIG, { optional: true });
}

export const APP_CONFIG = new InjectionToken<{ apiUrl: string }>('APP_CONFIG');
bootstrapApplication(App, { providers: [{ provide: APP_CONFIG, useValue: { apiUrl: '/api' } }] });
```

- **Injector hierarchy:** element injectors (component/directive `providers`) → environment injectors (route `providers`, lazy-loaded routes, application root) → platform → null injector. Lookup walks **up** from the requesting element.
- **Provider recipes:** `useClass`, `useValue`, `useFactory` (+ `deps`), `useExisting` (alias), `multi: true` (collect many, e.g. `HTTP_INTERCEPTORS`).
- **Modifiers:** `{ optional, self, skipSelf, host }` on `inject()`.
- **Scope:** a service in a component's `providers` gets a new instance per component instance (good for per-widget state). A service in route `providers` lives as long as that route's environment injector.
- **`inject()` must run in an injection context:** field initializers, constructor, factory functions, `runInInjectionContext`. Not in `ngOnInit` callbacks after an `await`.

## 6. RxJS Essentials

| Operator                                         | Use                                                                  |
| ------------------------------------------------ | -------------------------------------------------------------------- |
| `switchMap`                                      | Latest wins: typeahead, route param → fetch (cancels previous)       |
| `mergeMap`                                       | Run all in parallel: independent saves, uploads                      |
| `concatMap`                                      | Queue in order: sequential writes                                    |
| `exhaustMap`                                     | Ignore while busy: login button, "submit" double-clicks              |
| `debounceTime` / `throttleTime`                  | Rate-limit user input / scroll                                       |
| `distinctUntilChanged`                           | Skip duplicates                                                      |
| `combineLatest` / `forkJoin` / `withLatestFrom`  | Combine streams (latest of each / wait for all to complete / sample) |
| `shareReplay({ bufferSize: 1, refCount: true })` | Share one HTTP call between subscribers and cache the last value     |
| `catchError` / `retry({ count, delay })`         | Error handling and retry with backoff                                |
| `takeUntilDestroyed()`                           | Auto-unsubscribe when the component/service is destroyed             |

- **Cold vs hot:** `HttpClient` observables are cold (each subscribe = new request); `Subject`s are hot.
- **Subjects:** `Subject` (no initial), `BehaviorSubject` (current value), `ReplaySubject(n)`, `AsyncSubject`.
- **Interop:** `toSignal(obs$, { initialValue })` and `toObservable(signal)`. Rule of thumb: **RxJS for events over time** (debounce, cancellation, websockets), **signals for state** the template reads.
- **Leaks:** every manual `subscribe` needs a teardown (`takeUntilDestroyed`, `async` pipe, or `toSignal`, which unsubscribes automatically).

## 7. Routing

```ts
export const routes: Routes = [
  { path: '', component: Home },
  { path: 'products/:id', component: ProductPage, resolve: { product: productResolver } },
  {
    path: 'admin',
    canMatch: [() => inject(AuthService).isAdmin()],
    loadChildren: () => import('./admin/admin.routes').then((m) => m.ADMIN_ROUTES),
  },
  { path: '**', loadComponent: () => import('./not-found').then((m) => m.NotFound) },
];

bootstrapApplication(App, {
  providers: [provideRouter(routes, withComponentInputBinding(), withViewTransitions())],
});
```

- **Lazy loading:** `loadComponent` for one standalone component, `loadChildren` for a route array.
- **Functional guards:** `CanActivateFn`, `CanMatchFn` (decides if a route even matches → the lazy chunk isn't downloaded), `CanDeactivateFn` (unsaved changes), returning `boolean | UrlTree | Observable | Promise`. Return `router.createUrlTree(['/login'])` to redirect.
- **Resolvers** fetch before activation (blocks navigation; consider loading states in the component instead for snappier UX).
- **`withComponentInputBinding()`** binds route params, query params and route data to component `input()`s.
- **Preloading:** `withPreloading(PreloadAllModules)` or a custom strategy.
- `routerLink`, `routerLinkActive`, `Router.navigate`, `ActivatedRoute` (`paramMap`, `queryParamMap`).

## 8. Forms

- **Template-driven** (`FormsModule`, `ngModel`): quick, simple forms; logic lives in the template.
- **Reactive** (`ReactiveFormsModule`): `FormControl`, `FormGroup`, `FormArray`, built in code, synchronous, testable, **typed** since v14. Preferred for anything non-trivial.

```ts
private readonly fb = inject(NonNullableFormBuilder);
form = this.fb.group({
  email: ['', [Validators.required, Validators.email]],
  password: ['', [Validators.required, Validators.minLength(8)]],
  addresses: this.fb.array([this.fb.control('')]),
});
// form.value is Partial<...>; form.getRawValue() includes disabled controls
```

- **Validators:** sync `ValidatorFn` returns `ValidationErrors | null`; async `AsyncValidatorFn` returns an Observable/Promise (runs only after sync validators pass). Cross-field validators go on the group.
- **States:** `valid/invalid/pending`, `pristine/dirty`, `touched/untouched`; `updateOn: 'blur' | 'submit'`.
- **`ControlValueAccessor`** makes a custom component work with `formControlName`/`ngModel` (`writeValue`, `registerOnChange`, `registerOnTouched`, `setDisabledState`) registered via `NG_VALUE_ACCESSOR`.
- **Signal Forms** (experimental in recent versions): a signal-based form model; know it exists and that reactive forms remain the stable API.

## 9. HTTP

```ts
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const token = inject(AuthService).token();
  return next(token ? req.clone({ setHeaders: { Authorization: `Bearer ${token}` } }) : req);
};

provideHttpClient(withInterceptors([authInterceptor]), withFetch());
```

- `HttpClient` returns cold observables; nothing happens until subscribe.
- **Interceptors** are functional now (`HttpInterceptorFn`), ordered as listed; the response flows back in reverse. Requests are immutable → `req.clone()`.
- **Errors:** `catchError` per call, or centrally in an interceptor (401 → refresh/redirect). Retry idempotent GETs only.
- `HttpContext` tokens pass per-request flags to interceptors (e.g. "skip auth").

## 10. Performance

- **OnPush everywhere**, or signals + zoneless.
- **`track`** stable ids in `@for`; virtual scrolling (`cdk-virtual-scroll-viewport`) for long lists.
- **Lazy routes** and **`@defer`** to shrink the initial bundle; budgets in `angular.json`.
- **Pure pipes** instead of method calls in templates (a method in a binding runs on every CD pass; a pure pipe or `computed` is memoized).
- **`NgOptimizedImage`** (`ngSrc`): enforces width/height, lazy loading, `priority` for LCP images, srcset generation.
- **Run outside Angular** (Zone apps): `NgZone.runOutsideAngular` for high-frequency listeners (scroll, mousemove).
- **SSR + hydration:** `@angular/ssr`, `provideClientHydration()` (non-destructive hydration), event replay, **incremental hydration** with `@defer (hydrate on viewport)`.
- **Profiling:** Angular DevTools (component tree, change-detection profiler), Chrome Performance panel.

## 11. Testing

- **Unit tests:** `TestBed.configureTestingModule({ imports: [Component], providers: [...] })`, `fixture.detectChanges()` / `await fixture.whenStable()`, `fixture.componentRef.setInput('name', value)` for signal inputs.
- **Runners:** Vitest is the default for new projects in recent versions (Karma/Jasmine is legacy; Jest is common in existing codebases).
- **HTTP:** `provideHttpClientTesting()` + `HttpTestingController` (`expectOne`, `flush`, `verify`).
- **Component harnesses** (`@angular/cdk/testing`) give a stable API over Material components.
- **Async helpers:** `fakeAsync` + `tick` (Zone-based) or real timers/`vi.useFakeTimers()` with zoneless.
- **E2E:** Playwright or Cypress.

## 12. Architecture at Scale

- **Smart vs presentational components:** containers inject services and own state; presentational components only use inputs/outputs (easy to test, OnPush-friendly).
- **State options:** services with signals (most apps), NgRx Store (Redux pattern: actions, reducers, effects, selectors; for large teams needing strict flow and devtools), NgRx SignalStore (lighter, signal-based), component store per feature.
- **Feature folders** with lazy routes; shared UI library; `providedIn: 'root'` for app singletons, route-level providers for feature-scoped state.
- **Monorepos** with Nx: enforced module boundaries, affected builds.
- **Micro-frontends:** Native Federation / Module Federation, used only when team autonomy outweighs the runtime cost.

## 13. Rapid-Fire Q&A

| Question                                                  | Short answer                                                                                                                          |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Component vs directive?                                   | A component is a directive with a template/view                                                                                       |
| Standalone component?                                     | Declares its own template deps in `imports`; no NgModule needed; default since v19                                                    |
| `constructor` vs `ngOnInit`?                              | Constructor: DI and field setup; `ngOnInit`: inputs are set, start work                                                               |
| `signal` vs `BehaviorSubject`?                            | Both hold a current value; signals are sync, glitch-free and read in templates without `async` pipe; RxJS for event streams over time |
| `computed` vs `effect`?                                   | `computed` derives a value (pure, lazy, cached); `effect` performs side effects                                                       |
| What does OnPush do?                                      | Checks the component only on new input references, its own events, async pipe, signal changes or `markForCheck`                       |
| What does Zone.js do?                                     | Patches async APIs so Angular knows when to run change detection                                                                      |
| Zoneless?                                                 | No Zone.js; signals and events schedule change detection                                                                              |
| `providedIn: 'root'`?                                     | App-wide singleton, tree-shaken if unused                                                                                             |
| `switchMap` vs `mergeMap` vs `concatMap` vs `exhaustMap`? | Cancel previous / parallel / queue / ignore while busy                                                                                |
| `async` pipe benefits?                                    | Subscribes, unsubscribes and marks for check automatically                                                                            |
| Template-driven vs reactive forms?                        | Template-driven: simple, in template; reactive: explicit model, typed, testable                                                       |
| `ControlValueAccessor`?                                   | Bridge that lets a custom component act as a form control                                                                             |
| `@defer`?                                                 | Lazy-loads a template block and its dependencies on a trigger                                                                         |
| `track` in `@for`?                                        | Identity for DOM reuse; use a stable id                                                                                               |
| `ViewEncapsulation`?                                      | Emulated (default, attribute-scoped CSS), ShadowDom, None (global)                                                                    |
| `ng-content`?                                             | Content projection (slots via `select`)                                                                                               |
| `ng-template` vs `ng-container`?                          | Template is not rendered until instantiated; container groups without a DOM element                                                   |
| `canMatch` vs `canActivate`?                              | `canMatch` can prevent the route (and its lazy chunk) from matching; `canActivate` runs after match                                   |
| Pure vs impure pipe?                                      | Pure runs only when input references change; impure runs every CD cycle                                                               |
| AOT vs JIT?                                               | AOT compiles templates at build time (default); JIT in the browser (legacy/dev)                                                       |
| Hydration?                                                | Reusing server-rendered DOM instead of re-rendering it on the client                                                                  |
| `ExpressionChangedAfterItHasBeenChecked`?                 | A binding changed during dev-mode verification pass; fix data flow                                                                    |
| `DestroyRef`?                                             | Injectable hook for cleanup: `inject(DestroyRef).onDestroy(fn)`                                                                       |

---

# PART 2: 10 LIVE CODING QUESTIONS

Format: **Prompt → Looks for → Solution → Follow-ups.** Solutions use standalone components, signals and the built-in control flow. Clarify requirements first: _loading/error/empty states? accessibility? Zone or zoneless?_

---

## Q1: Todo List with Signals ⭐

**Prompt:** Build a todo list: add on Enter, toggle, delete, filter All/Active/Done, show remaining count, persist to `localStorage`. Use signals.

**Looks for:** immutable updates, `computed` for derived state (not stored), `@for` with `track`, `effect` only for the side effect (persistence), semantic markup and labels.

```ts
import { Component, computed, effect, signal } from '@angular/core';

interface Todo {
  id: string;
  title: string;
  done: boolean;
}
type Filter = 'all' | 'active' | 'done';

const KEY = 'todos';
const load = (): Todo[] => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]');
  } catch {
    return [];
  }
};

@Component({
  selector: 'app-todos',
  template: `
    <form (submit)="add($event, title)">
      <label for="new-todo">New todo</label>
      <input id="new-todo" #title autocomplete="off" />
      <button type="submit">Add</button>
    </form>

    <div role="group" aria-label="Filter todos">
      @for (f of filters; track f) {
        <button type="button" [attr.aria-pressed]="filter() === f" (click)="filter.set(f)">
          {{ f }}
        </button>
      }
    </div>

    <ul>
      @for (t of visible(); track t.id) {
        <li>
          <label [class.done]="t.done">
            <input type="checkbox" [checked]="t.done" (change)="toggle(t.id)" /> {{ t.title }}
          </label>
          <button type="button" [attr.aria-label]="'Delete ' + t.title" (click)="remove(t.id)">
            ×
          </button>
        </li>
      } @empty {
        <li>Nothing here</li>
      }
    </ul>
    <p>{{ remaining() }} item{{ remaining() === 1 ? '' : 's' }} left</p>
  `,
  styles: `
    .done {
      text-decoration: line-through;
    }
  `,
})
export class Todos {
  protected readonly filters: Filter[] = ['all', 'active', 'done'];
  protected readonly todos = signal<Todo[]>(load());
  protected readonly filter = signal<Filter>('all');

  protected readonly visible = computed(() => {
    const f = this.filter();
    return this.todos().filter((t) => f === 'all' || (f === 'done') === t.done);
  });
  protected readonly remaining = computed(() => this.todos().filter((t) => !t.done).length);

  constructor() {
    effect(() => localStorage.setItem(KEY, JSON.stringify(this.todos())));
  }

  add(event: Event, input: HTMLInputElement) {
    event.preventDefault();
    const title = input.value.trim();
    if (!title) return;
    this.todos.update((list) => [...list, { id: crypto.randomUUID(), title, done: false }]);
    input.value = '';
  }
  toggle(id: string) {
    this.todos.update((list) => list.map((t) => (t.id === id ? { ...t, done: !t.done } : t)));
  }
  remove(id: string) {
    this.todos.update((list) => list.filter((t) => t.id !== id));
  }
}
```

**Follow-ups:** move state into a `TodoStore` service; edit in place; why `track t.id` and not `track t`; what happens if you `push` into the array instead of `update` (no new reference → no notification); write a test with `TestBed`.

---

## Q2: Typeahead Search with RxJS ⭐⭐

**Prompt:** Build a search box that queries `/api/search?q=` as the user types. Don't fire on every keystroke, ignore unchanged queries, never show results for an old query, show loading and error states.

**Looks for:** `debounceTime`, `distinctUntilChanged`, `switchMap` (cancellation of stale requests), error handled _inside_ the inner observable so the stream survives, `toSignal` or `async` pipe (no manual subscribe/leak), accessible combobox basics.

```ts
import { Component, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { toSignal } from '@angular/core/rxjs-interop';
import {
  catchError,
  debounceTime,
  distinctUntilChanged,
  filter,
  map,
  of,
  startWith,
  switchMap,
} from 'rxjs';

interface Hit {
  id: string;
  name: string;
}
type State = { status: 'idle' | 'loading' | 'done' | 'error'; hits: Hit[] };

@Component({
  selector: 'app-search',
  imports: [ReactiveFormsModule],
  template: `
    <label for="q">Search</label>
    <input
      id="q"
      [formControl]="query"
      role="combobox"
      aria-controls="results"
      [attr.aria-expanded]="state().hits.length > 0"
      autocomplete="off"
    />

    @switch (state().status) {
      @case ('loading') {
        <p aria-live="polite">Searching…</p>
      }
      @case ('error') {
        <p role="alert">Search failed. Try again.</p>
      }
    }
    <ul id="results" role="listbox">
      @for (h of state().hits; track h.id) {
        <li role="option">{{ h.name }}</li>
      }
    </ul>
  `,
})
export class Search {
  private readonly http = inject(HttpClient);
  protected readonly query = new FormControl('', { nonNullable: true });

  protected readonly state = toSignal(
    this.query.valueChanges.pipe(
      map((q) => q.trim()),
      debounceTime(250),
      distinctUntilChanged(),
      switchMap((q) =>
        q.length < 2
          ? of<State>({ status: 'idle', hits: [] })
          : this.http.get<Hit[]>('/api/search', { params: { q } }).pipe(
              map((hits): State => ({ status: 'done', hits })),
              catchError(() => of<State>({ status: 'error', hits: [] })),
              startWith<State>({ status: 'loading', hits: [] }),
            ),
      ),
    ),
    { initialValue: { status: 'idle', hits: [] } as State },
  );
}
```

**Follow-ups:** why `catchError` inside `switchMap` (outside, one error completes the whole stream); cache results per query (`Map` + `of(cached)`); keyboard navigation with `aria-activedescendant`; the same thing with `resource`/`httpResource` and a debounced signal; testing with fake timers and `HttpTestingController`.

---

## Q3: Typed Reactive Form with Custom and Async Validators ⭐⭐

**Prompt:** Build a sign-up form: username (required, async "is taken" check), email, password (min 8, must contain a digit), confirm password (must match). Show errors after the field is touched; disable submit while invalid or pending.

**Looks for:** `NonNullableFormBuilder`, `ValidatorFn` returning `ValidationErrors | null`, cross-field validator on the **group**, `AsyncValidatorFn` with debounce, `pending` state, accessible error messages (`aria-describedby`, `aria-invalid`).

```ts
import { Component, inject } from '@angular/core';
import {
  AbstractControl,
  AsyncValidatorFn,
  NonNullableFormBuilder,
  ReactiveFormsModule,
  ValidationErrors,
  ValidatorFn,
  Validators,
} from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { map, of, switchMap, timer, catchError } from 'rxjs';

const hasDigit: ValidatorFn = (c) => (/\d/.test(c.value ?? '') ? null : { digit: true });

const passwordsMatch: ValidatorFn = (group: AbstractControl): ValidationErrors | null =>
  group.get('password')?.value === group.get('confirm')?.value ? null : { mismatch: true };

function usernameFree(http: HttpClient): AsyncValidatorFn {
  return (c) =>
    timer(300).pipe(
      // debounce: a new value re-runs the validator and cancels this timer
      switchMap(() => http.get<{ taken: boolean }>('/api/username', { params: { u: c.value } })),
      map((r) => (r.taken ? { taken: true } : null)),
      catchError(() => of(null)), // don't block sign-up if the check itself fails
    );
}

@Component({
  selector: 'app-signup',
  imports: [ReactiveFormsModule],
  template: `
    <form [formGroup]="form" (ngSubmit)="submit()" novalidate>
      <label for="u">Username</label>
      <input
        id="u"
        formControlName="username"
        [attr.aria-invalid]="show('username')"
        aria-describedby="u-err"
      />
      <p id="u-err">
        @if (form.controls.username.pending) {
          Checking…
        }
        @if (show('username') && form.controls.username.hasError('taken')) {
          That name is taken.
        }
        @if (show('username') && form.controls.username.hasError('required')) {
          Required.
        }
      </p>

      <label for="e">Email</label>
      <input id="e" type="email" formControlName="email" autocomplete="email" />

      <label for="p">Password</label>
      <input
        id="p"
        type="password"
        formControlName="password"
        autocomplete="new-password"
        aria-describedby="p-err"
      />
      <p id="p-err">
        @if (show('password')) {
          At least 8 characters, including a digit.
        }
      </p>

      <label for="c">Confirm password</label>
      <input id="c" type="password" formControlName="confirm" autocomplete="new-password" />
      @if (form.hasError('mismatch') && form.controls.confirm.touched) {
        <p role="alert">Passwords don't match.</p>
      }

      <button type="submit" [disabled]="form.invalid || form.pending">Create account</button>
    </form>
  `,
})
export class Signup {
  private readonly fb = inject(NonNullableFormBuilder);
  private readonly http = inject(HttpClient);

  protected readonly form = this.fb.group(
    {
      username: this.fb.control('', {
        validators: [Validators.required],
        asyncValidators: [usernameFree(this.http)],
      }),
      email: ['', [Validators.required, Validators.email]],
      password: ['', [Validators.required, Validators.minLength(8), hasDigit]],
      confirm: ['', Validators.required],
    },
    { validators: passwordsMatch },
  );

  protected show(name: keyof typeof this.form.controls) {
    const c = this.form.controls[name];
    return c.invalid && (c.touched || c.dirty);
  }

  submit() {
    if (this.form.invalid) return this.form.markAllAsTouched();
    console.log(this.form.getRawValue()); // fully typed
  }
}
```

**Follow-ups:** `updateOn: 'blur'` for the async check; dynamic `FormArray` of phone numbers; server-side errors mapped onto controls with `setErrors`; how typed forms infer `Partial` for `value` but not `getRawValue()`.

---

## Q4: Star Rating as a Custom Form Control ⭐⭐⭐

**Prompt:** Build `<app-rating>` that works with `formControlName` and `ngModel`: 5 stars, hover preview, click to set, keyboard (arrows), disabled state.

**Looks for:** `ControlValueAccessor` (all four methods), `NG_VALUE_ACCESSOR` with `forwardRef` / `useExisting`, calling `onTouched` on blur, honoring `setDisabledState`, radio-group semantics for accessibility.

```ts
import { Component, forwardRef, input, signal } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';

@Component({
  selector: 'app-rating',
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => Rating), multi: true }],
  template: `
    <div
      role="radiogroup"
      [attr.aria-label]="label()"
      (mouseleave)="hover.set(0)"
      (keydown)="onKey($event)"
      (focusout)="onTouched()"
    >
      @for (n of stars(); track n) {
        <button
          type="button"
          role="radio"
          [attr.aria-checked]="value() === n"
          [attr.aria-label]="n + ' star' + (n > 1 ? 's' : '')"
          [tabIndex]="n === (value() || 1) ? 0 : -1"
          [disabled]="disabled()"
          [class.on]="n <= (hover() || value())"
          (mouseenter)="hover.set(n)"
          (click)="set(n)"
        >
          ★
        </button>
      }
    </div>
  `,
  styles: `
    button {
      border: 0;
      background: none;
      font-size: 1.5rem;
      color: #c8ccd4;
    }
    .on {
      color: #e0a100;
    }
  `,
})
export class Rating implements ControlValueAccessor {
  readonly max = input(5);
  readonly label = input('Rating');
  protected readonly stars = () => Array.from({ length: this.max() }, (_, i) => i + 1);

  protected readonly value = signal(0);
  protected readonly hover = signal(0);
  protected readonly disabled = signal(false);

  private onChange: (v: number) => void = () => {};
  protected onTouched: () => void = () => {};

  writeValue(v: number | null) {
    this.value.set(v ?? 0);
  }
  registerOnChange(fn: (v: number) => void) {
    this.onChange = fn;
  }
  registerOnTouched(fn: () => void) {
    this.onTouched = fn;
  }
  setDisabledState(d: boolean) {
    this.disabled.set(d);
  }

  protected set(n: number) {
    if (this.disabled()) return;
    this.value.set(n);
    this.onChange(n);
  }
  protected onKey(e: KeyboardEvent) {
    const delta = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
    if (!delta) return;
    e.preventDefault();
    this.set(Math.min(this.max(), Math.max(1, this.value() + delta)));
  }
}
```

Usage: `<app-rating formControlName="score" />` or `<app-rating [(ngModel)]="score" />`.

**Follow-ups:** half stars; read-only mode; making it also usable as a plain `model()` two-way input; adding a validator via `NG_VALIDATORS`; moving focus to the selected star after arrow keys (roving tabindex).

---

## Q5: Auth: Functional Guard + Interceptor ⭐⭐

**Prompt:** Protect `/dashboard` so only signed-in users reach it (redirect to `/login?returnUrl=…`), attach a bearer token to API calls, and on a 401 sign out and redirect.

**Looks for:** `CanActivateFn` returning a `UrlTree` (not imperatively navigating + `false`), `HttpInterceptorFn` with `req.clone`, `catchError` for 401, only adding the token for your own API, `inject()` inside functions.

```ts
// auth.service.ts
@Injectable({ providedIn: 'root' })
export class AuthService {
  readonly token = signal<string | null>(sessionStorage.getItem('token'));
  readonly isSignedIn = computed(() => this.token() !== null);
  signOut() {
    sessionStorage.removeItem('token');
    this.token.set(null);
  }
}

// auth.guard.ts
export const authGuard: CanActivateFn = (_route, state) => {
  const auth = inject(AuthService);
  return auth.isSignedIn()
    ? true
    : inject(Router).createUrlTree(['/login'], { queryParams: { returnUrl: state.url } });
};

// auth.interceptor.ts
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  const token = auth.token();
  const isApi = req.url.startsWith('/api/');
  const authed =
    token && isApi ? req.clone({ setHeaders: { Authorization: `Bearer ${token}` } }) : req;

  return next(authed).pipe(
    catchError((err: unknown) => {
      if (err instanceof HttpErrorResponse && err.status === 401 && isApi) {
        auth.signOut();
        router.navigate(['/login'], { queryParams: { returnUrl: router.url } });
      }
      return throwError(() => err);
    }),
  );
};

// app.config.ts
export const appConfig: ApplicationConfig = {
  providers: [
    provideRouter([
      { path: 'login', loadComponent: () => import('./login').then((m) => m.Login) },
      {
        path: 'dashboard',
        canActivate: [authGuard],
        loadComponent: () => import('./dashboard').then((m) => m.Dashboard),
      },
    ]),
    provideHttpClient(withInterceptors([authInterceptor])),
  ],
};
```

**Follow-ups:** `canMatch` so the dashboard chunk is never downloaded for guests; refresh-token flow that queues concurrent 401s behind one refresh (`shareReplay` / a single in-flight promise); role-based guards from route `data`; why storing tokens in `localStorage` is an XSS risk (prefer httpOnly cookies).

---

## Q6: Reusable Tabs with Content Projection ⭐⭐

**Prompt:** Build `<app-tabs>` + `<app-tab label="…">` so consumers write tabs declaratively. Only the active panel renders; full keyboard support per the ARIA tabs pattern.

**Looks for:** `contentChildren` (signal query), `ng-content`, `ng-template` + `ngTemplateOutlet` for lazy panels, roving tabindex, `aria-selected`/`aria-controls`, unique ids.

```ts
import { Component, contentChildren, input, signal, TemplateRef, viewChild } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';

let nextId = 0;

@Component({
  selector: 'app-tab',
  template: `<ng-template><ng-content /></ng-template>`,
})
export class Tab {
  readonly label = input.required<string>();
  readonly template = viewChild.required(TemplateRef);
  readonly id = `tab-${nextId++}`;
}

@Component({
  selector: 'app-tabs',
  imports: [NgTemplateOutlet],
  template: `
    <div role="tablist" (keydown)="onKey($event)">
      @for (tab of tabs(); track tab.id; let i = $index) {
        <button
          type="button"
          role="tab"
          [id]="tab.id"
          [attr.aria-controls]="tab.id + '-panel'"
          [attr.aria-selected]="i === active()"
          [tabIndex]="i === active() ? 0 : -1"
          (click)="active.set(i)"
        >
          {{ tab.label() }}
        </button>
      }
    </div>
    @if (tabs()[active()]; as tab) {
      <div role="tabpanel" [id]="tab.id + '-panel'" [attr.aria-labelledby]="tab.id" tabindex="0">
        <ng-container [ngTemplateOutlet]="tab.template()" />
      </div>
    }
  `,
})
export class Tabs {
  protected readonly tabs = contentChildren(Tab);
  protected readonly active = signal(0);

  protected onKey(e: KeyboardEvent) {
    const n = this.tabs().length;
    const next = {
      ArrowRight: this.active() + 1,
      ArrowLeft: this.active() - 1,
      Home: 0,
      End: n - 1,
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    this.active.set((next + n) % n);
    (e.currentTarget as HTMLElement)
      .querySelectorAll<HTMLElement>('[role=tab]')
      [this.active()]?.focus();
  }
}
```

Usage:

```html
<app-tabs>
  <app-tab label="Profile"><app-profile /></app-tab>
  <app-tab label="Billing"><app-billing /></app-tab>
</app-tabs>
```

**Follow-ups:** why wrapping content in `ng-template` makes panels lazy (plain `ng-content` always instantiates projected components, even if hidden); controlled `selectedIndex` via `model()`; syncing the active tab with a query param; `ngProjectAs` and multi-slot projection with `select`.

---

## Q7: Click-Outside and Autofocus Directives ⭐

**Prompt:** Write an attribute directive `appClickOutside` that emits when the user clicks or taps outside the host element (for dropdowns), and an `appAutofocus` directive.

**Looks for:** `host` metadata for listeners (preferred over `@HostListener`), `ElementRef`, `contains` check, signal `output()`, `afterNextRender` for DOM work, no leaks.

```ts
import { Directive, ElementRef, afterNextRender, inject, input, output } from '@angular/core';

@Directive({
  selector: '[appClickOutside]',
  host: { '(document:pointerdown)': 'onDocument($event)' },
})
export class ClickOutside {
  private readonly el = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly appClickOutside = output<PointerEvent>();

  protected onDocument(e: PointerEvent) {
    if (!this.el.nativeElement.contains(e.target as Node)) this.appClickOutside.emit(e);
  }
}

@Directive({ selector: '[appAutofocus]' })
export class Autofocus {
  readonly appAutofocus = input(true, { transform: (v: boolean | '') => v !== false });
  constructor() {
    const el = inject<ElementRef<HTMLElement>>(ElementRef);
    // After the first render, so the element is in the DOM (and SSR-safe: never runs on the server).
    afterNextRender(() => {
      if (this.appAutofocus()) el.nativeElement.focus();
    });
  }
}
```

Usage: `<div class="menu" (appClickOutside)="open.set(false)">…</div>`, `<input appAutofocus />`.

**Follow-ups:** host listeners on `document` are removed automatically when the directive is destroyed; why `pointerdown` instead of `click` (the opening click would close it immediately); `composedPath()` for shadow DOM; ignoring clicks on a trigger button passed as an input.

---

## Q8: Infinite Scroll List ⭐⭐

**Prompt:** Show a paged feed (`/api/posts?page=n`, 20 per page). Load the next page when the user nears the bottom; show loading, error with retry, and an end-of-list message. No duplicate requests.

**Looks for:** `IntersectionObserver` in a directive (not scroll listeners), guarding concurrent loads, signals for state, `track`, cleanup on destroy, SSR safety.

```ts
import { Directive, ElementRef, inject, output, DestroyRef, afterNextRender } from '@angular/core';

@Directive({ selector: '[appInView]' })
export class InView {
  readonly appInView = output<void>();
  constructor() {
    const el = inject<ElementRef<Element>>(ElementRef).nativeElement;
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const io = new IntersectionObserver(
        (entries) => entries.some((e) => e.isIntersecting) && this.appInView.emit(),
        { rootMargin: '400px' }, // start loading before the sentinel is visible
      );
      io.observe(el);
      destroyRef.onDestroy(() => io.disconnect());
    });
  }
}

@Component({
  selector: 'app-feed',
  imports: [InView],
  template: `
    <ul>
      @for (p of posts(); track p.id) {
        <li>{{ p.title }}</li>
      }
    </ul>
    @if (error()) {
      <p role="alert">Couldn't load more. <button type="button" (click)="load()">Retry</button></p>
    } @else if (done()) {
      <p>You're all caught up.</p>
    } @else {
      <div (appInView)="load()" aria-live="polite">{{ loading() ? 'Loading…' : '' }}</div>
    }
  `,
})
export class Feed {
  private readonly http = inject(HttpClient);
  protected readonly posts = signal<{ id: number; title: string }[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal(false);
  protected readonly done = signal(false);
  private page = 0;

  load() {
    if (this.loading() || this.done()) return; // no duplicate requests
    this.loading.set(true);
    this.error.set(false);
    this.http
      .get<{ id: number; title: string }[]>('/api/posts', { params: { page: this.page + 1 } })
      .subscribe({
        next: (batch) => {
          this.page++;
          this.posts.update((list) => [...list, ...batch]);
          this.done.set(batch.length < 20);
          this.loading.set(false);
        },
        error: () => {
          this.error.set(true);
          this.loading.set(false);
        },
      });
  }
}
```

**Follow-ups:** the sentinel stays in view after a short page (re-check after load, or load until it scrolls out); virtual scrolling with `cdk-virtual-scroll-viewport` for thousands of rows; restoring scroll position on back navigation; cursor-based vs page-based pagination; de-duplicating by id.

---

## Q9: Shopping Cart Store with Signals ⭐⭐

**Prompt:** Build a `CartStore` service: add/remove/change quantity, line totals, subtotal, item count badge in the header, persisted across reloads. Components should not be able to mutate state directly.

**Looks for:** private writable signal + public readonly view (`asReadonly()`), `computed` for derived totals, immutable updates, `effect` for persistence, integer cents to avoid floating-point errors, root-provided service.

```ts
import { Injectable, computed, effect, signal } from '@angular/core';

export interface Product {
  id: string;
  name: string;
  priceCents: number;
}
interface Line {
  product: Product;
  qty: number;
}

@Injectable({ providedIn: 'root' })
export class CartStore {
  private readonly lines = signal<Line[]>(JSON.parse(localStorage.getItem('cart') ?? '[]'));

  readonly items = this.lines.asReadonly();
  readonly count = computed(() => this.lines().reduce((n, l) => n + l.qty, 0));
  readonly subtotalCents = computed(() =>
    this.lines().reduce((sum, l) => sum + l.qty * l.product.priceCents, 0),
  );

  constructor() {
    effect(() => localStorage.setItem('cart', JSON.stringify(this.lines())));
  }

  add(product: Product) {
    this.lines.update((ls) =>
      ls.some((l) => l.product.id === product.id)
        ? ls.map((l) => (l.product.id === product.id ? { ...l, qty: l.qty + 1 } : l))
        : [...ls, { product, qty: 1 }],
    );
  }
  setQty(id: string, qty: number) {
    this.lines.update((ls) =>
      qty <= 0
        ? ls.filter((l) => l.product.id !== id)
        : ls.map((l) => (l.product.id === id ? { ...l, qty } : l)),
    );
  }
  remove(id: string) {
    this.setQty(id, 0);
  }
}

// header.ts
@Component({
  selector: 'app-cart-badge',
  imports: [CurrencyPipe],
  template: `<a routerLink="/cart"
    >Cart ({{ cart.count() }}) · {{ cart.subtotalCents() / 100 | currency: 'EUR' }}</a
  >`,
})
export class CartBadge {
  protected readonly cart = inject(CartStore);
}
```

**Follow-ups:** syncing between tabs (`storage` event); server-backed cart with optimistic updates and rollback; when you'd reach for NgRx/SignalStore instead (devtools, effects, large teams); SSR: guard `localStorage` with `isPlatformBrowser` or `afterNextRender`.

---

## Q10: Debug a Slow, Leaky Component ⭐⭐⭐

**Prompt:** This dashboard gets slower the longer it's open and typing in its filter lags with 2,000 rows. Find and fix the problems.

```ts
@Component({
  selector: 'app-dashboard',
  template: `
    <input [(ngModel)]="filter" />
    <div *ngFor="let row of rows">
      @if (matches(row)) {
        <app-row [row]="row" [formatted]="format(row)" />
      }
    </div>
  `,
})
export class Dashboard implements OnInit {
  rows: Row[] = [];
  filter = '';
  constructor(
    private api: Api,
    private ws: Socket,
  ) {}
  ngOnInit() {
    this.api.rows().subscribe((r) => (this.rows = r));
    this.ws.updates$.subscribe((u) => {
      const i = this.rows.findIndex((r) => r.id === u.id);
      this.rows[i] = u; // mutate in place
    });
    setInterval(() => this.api.ping().subscribe(), 5000);
  }
  matches(row: Row) {
    return row.name.toLowerCase().includes(this.filter.toLowerCase());
  }
  format(row: Row) {
    return new Intl.NumberFormat('en', { style: 'currency', currency: 'USD' }).format(row.total);
  }
}
```

**Looks for:** naming each cause: (1) subscriptions and interval never cleaned up → leaks + duplicate work after navigating back; (2) default change detection + method calls in bindings → `matches`/`format` run for every row on every CD pass (every keystroke, every websocket message, every ping); (3) `*ngFor` without `trackBy` → rows re-created; (4) in-place mutation, which also breaks OnPush children; (5) `Intl.NumberFormat` constructed per call. Fix with signals, `computed`, OnPush/zoneless-friendly code, `track`, cleanup.

```ts
const usd = new Intl.NumberFormat('en', { style: 'currency', currency: 'USD' });

@Component({
  selector: 'app-dashboard',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Row],
  template: `
    <input
      [value]="filter()"
      (input)="filter.set($any($event.target).value)"
      aria-label="Filter rows"
    />
    @for (row of visible(); track row.id) {
      <app-row [row]="row" [formatted]="row.formatted" />
    }
  `,
})
export class Dashboard {
  private readonly api = inject(Api);
  private readonly ws = inject(Socket);

  protected readonly filter = signal('');
  private readonly rows = signal<Row[]>([]);

  // Formatting happens once per row change, not once per row per change-detection pass.
  private readonly formatted = computed(() =>
    this.rows().map((r) => ({ ...r, formatted: usd.format(r.total) })),
  );
  protected readonly visible = computed(() => {
    const q = this.filter().toLowerCase();
    return q ? this.formatted().filter((r) => r.name.toLowerCase().includes(q)) : this.formatted();
  });

  constructor() {
    this.api
      .rows()
      .pipe(takeUntilDestroyed())
      .subscribe((r) => this.rows.set(r));
    this.ws.updates$.pipe(takeUntilDestroyed()).subscribe(
      (u) => this.rows.update((rs) => rs.map((r) => (r.id === u.id ? u : r))), // new array, new row
    );
    interval(5000)
      .pipe(
        switchMap(() => this.api.ping()),
        takeUntilDestroyed(),
      )
      .subscribe();
  }
}
```

Further wins to mention: debounce the filter input for very large lists; `cdk-virtual-scroll-viewport` so only visible rows exist in the DOM; batch websocket bursts (`bufferTime`); measure first with the Angular DevTools profiler and confirm the fix with it.

**Follow-ups:** why OnPush alone wouldn't fix the in-place mutation (same reference → child not checked → stale UI); what changes in a zoneless app (the `setInterval` mutation wouldn't even render); finding leaks with heap snapshots (detached DOM, growing listener counts).

---

## Interview-Day Tips (Angular)

1. **Say which era you're coding in.** Default to standalone + signals + control flow, and mention the NgModule/Zone.js equivalent when relevant.
2. **State the data flow:** inputs down, outputs up, services for shared state; derive with `computed`, never duplicate state.
3. **Every subscription needs an end:** `async` pipe, `toSignal`, or `takeUntilDestroyed`. Say it out loud.
4. **Pick the flattening operator deliberately** and explain why (`switchMap` for search, `exhaustMap` for submit).
5. **Default to OnPush** and immutable updates; know what triggers a check.
6. **Accessibility in widgets:** labels, roles, keyboard support, focus management.
7. **Mention testing:** how you'd test the component with `TestBed` and the HTTP layer with `HttpTestingController`.
8. **Know the performance toolbox:** lazy routes, `@defer`, `track`, virtual scroll, `NgOptimizedImage`, SSR + hydration.
