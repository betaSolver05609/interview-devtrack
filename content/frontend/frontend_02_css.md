# CSS: Interview Refresher + 10 Live Coding Questions

Target: 3–8 years of experience. Interviewers test **layout fundamentals (flex/grid), the cascade and specificity, positioning and stacking contexts, responsiveness, animation performance, and modern CSS** (custom properties, container queries, `:has()`, nesting, layers). Live rounds are usually "build this UI from a screenshot in 20 minutes."

---

# PART 1: REFRESHER

## 1. The Box Model

```
margin → border → padding → content
```
- `box-sizing: content-box` (default): `width` = content only. `border-box`: `width` includes padding + border. Common reset: `*, *::before, *::after { box-sizing: border-box; }`.
- **Margin collapsing:** vertical margins of adjacent block siblings (and parent/first-child when no padding/border/BFC separates them) collapse to the larger one. It doesn't happen in flex/grid items, or with `overflow` other than visible, floats, absolutely positioned elements.
- **BFC (Block Formatting Context)** created by: `overflow: hidden/auto`, `display: flow-root`, flex/grid items, floats, `position: absolute/fixed`. BFC contains floats and prevents margin collapse through it. `display: flow-root` is the clean modern way.
- `inline` elements ignore width/height and vertical margins; `inline-block` respects them.

## 2. Selectors, Specificity, and the Cascade

**Specificity (a, b, c):** a = IDs, b = classes/attributes/pseudo-classes, c = elements/pseudo-elements. Inline styles beat all selectors; `!important` beats normal declarations.
- `:where()` has **zero** specificity; `:is()`, `:not()`, `:has()` take the specificity of their most specific argument.
- Order of cascade decisions: origin/importance → **cascade layers** (`@layer`) → specificity → source order.
- Inheritance: typography/color inherit (`color`, `font-*`, `line-height`, `visibility`), box properties don't (`margin`, `border`, `background`). Keywords: `inherit`, `initial`, `unset`, `revert`, `revert-layer`.

| Selector | Meaning |
|---|---|
| `a > b` | direct child |
| `a + b` | next sibling |
| `a ~ b` | later siblings |
| `[data-x="1"]`, `[href^="https"]`, `[class*="btn"]` | attribute selectors |
| `:nth-child(2n+1)`, `:first-child`, `:last-of-type` | structural |
| `:not(.x)`, `:is(h1,h2)`, `:where(...)`, `:has(> img)` | functional (`:has` = parent/relational selector) |
| `:focus-visible` | keyboard-focus ring (prefer over `:focus`) |
| `::before/::after` | generated content (need `content`) |

## 3. Display and Positioning

| `position` | Behavior |
|---|---|
| `static` | Default, normal flow |
| `relative` | Offset from its normal place; creates an anchor for absolute children |
| `absolute` | Removed from flow, positioned vs nearest positioned ancestor |
| `fixed` | Relative to viewport (unless an ancestor has `transform`/`filter`/`perspective`) |
| `sticky` | Relative until a scroll threshold, then fixed within its container (needs `top`, ancestors must not have `overflow` clipping) |

**Stacking contexts:** `z-index` only works within the same stacking context. A new one is created by: root, positioned + `z-index` not auto, `opacity < 1`, `transform`, `filter`, `will-change`, `isolation: isolate`, flex/grid children with `z-index`. "My z-index: 9999 doesn't work" = trapped in a lower stacking context.

## 4. Flexbox

```css
.container { display: flex; flex-direction: row; flex-wrap: wrap; gap: 1rem;
             justify-content: space-between;  /* main axis */
             align-items: center; }           /* cross axis */
.item { flex: 1 1 200px; }                    /* grow shrink basis */
```
- `justify-*` = main axis; `align-*` = cross axis (swap when `flex-direction: column`).
- `flex: 1` = `1 1 0%`. `flex: auto` = `1 1 auto`. `flex: none` = `0 0 auto`.
- `min-width: auto` on flex items prevents shrinking below content: use `min-width: 0` (also for text truncation inside flex).
- `align-content` only applies with multiple lines (wrap). `align-self`, `order`, `margin-left: auto` (push item to the end).
- Use flex for **one-dimensional** layout (rows or columns).

## 5. Grid

```css
.grid { display: grid;
        grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));  /* responsive without media queries */
        grid-template-areas: "header header" "sidebar main" "footer footer";
        gap: 1rem; }
.item { grid-column: 1 / -1; }  /* span all columns */
```
- Two-dimensional layout. Units: `fr`, `minmax()`, `auto`, `min-content`, `max-content`, `fit-content()`.
- **`auto-fit` vs `auto-fill`:** `auto-fit` collapses empty tracks (items stretch); `auto-fill` keeps empty tracks.
- Implicit vs explicit grid, `grid-auto-flow: dense`, `grid-auto-rows`, `place-items`, `place-content`, named lines/areas, **subgrid** (align nested grids to parent tracks).
- Flex vs Grid: content-driven, 1-D → flex; layout-driven, 2-D → grid. They compose.

## 6. Units and Sizing

| Unit | Notes |
|---|---|
| `px` | Absolute CSS pixel |
| `em` | Relative to element's font-size (compounds on nesting; for padding it's relative to its own font-size) |
| `rem` | Relative to root font-size (respects user preferences) |
| `%` | Relative to containing block (width vs height semantics differ) |
| `vw/vh` | Viewport; mobile browser UI makes `100vh` too tall → use `dvh/svh/lvh` |
| `ch`, `ex`, `lh` | Typographic units (`max-width: 65ch` for readable lines) |
| `fr` | Grid fraction |
| `clamp(min, preferred, max)` | Fluid type/spacing: `font-size: clamp(1rem, 2vw + .5rem, 2rem)` |
| `min()`, `max()`, `calc()` | Math in values |

`aspect-ratio: 16/9`, `object-fit: cover|contain` (for img/video), `inline-size/block-size` (logical properties).

## 7. Responsive Design

- **Mobile-first**: base styles for small screens, `@media (min-width: 768px)` to enhance.
- Viewport meta tag required. Relative units, fluid grids, `clamp`, intrinsic layouts (grid `auto-fit`, flex-wrap) reduce breakpoints.
- Media features: `min-width`, `prefers-color-scheme`, `prefers-reduced-motion`, `hover: hover`, `pointer: coarse`, `orientation`, `print`.
- **Container queries:** `container-type: inline-size;` on the parent, then `@container (min-width: 400px) { .card { ... } }`: components respond to their container, not the viewport.
- Range syntax: `@media (width >= 768px)`.

## 8. Custom Properties, Theming, and Modern CSS

```css
:root { --bg: #fff; --fg: #111; --space: 1rem; }
@media (prefers-color-scheme: dark) { :root { --bg: #111; --fg: #eee; } }
[data-theme="dark"] { --bg: #111; --fg: #eee; }
body { background: var(--bg); color: var(--fg); }
```
- Variables are **inherited and runtime-dynamic** (unlike Sass variables); can be changed via JS (`el.style.setProperty`) and scoped per component. Fallback: `var(--x, 10px)`. `@property` registers typed, animatable custom properties.
- Native nesting (`.card { & .title {...} &:hover {...} }`), `@layer` (control cascade order: `@layer reset, base, components, utilities;`), `:has()`, `color-mix()`, `oklch()`, `light-dark()`, `accent-color`, `scroll-snap`, `scroll-behavior`, `@starting-style`, view transitions, scroll-driven animations (verify support before relying on newest features).

## 9. Transitions, Animations, and Performance

- **Cheap to animate:** `transform` and `opacity` (compositor-only, no layout/paint). **Expensive:** `width/height/top/left/margin` (layout), `box-shadow/background` (paint).
- Rendering pipeline: **Style → Layout (reflow) → Paint → Composite**. Avoid layout thrashing (interleaving DOM reads and writes in JS).
- `transition: transform .2s ease` (state changes) vs `@keyframes` + `animation` (multi-step/looping). `will-change: transform` sparingly (creates layers, uses memory).
- Respect `@media (prefers-reduced-motion: reduce)`.
- `transform-origin`, 3D (`perspective`), `translate/scale/rotate` as individual properties.

## 10. Common Layout Patterns (Know Them Cold)

| Pattern | Technique |
|---|---|
| Center horizontally + vertically | `display:grid; place-items:center` or flex center or abs + `inset:0; margin:auto` |
| Sticky footer | `body{min-height:100dvh; display:grid; grid-template-rows:auto 1fr auto}` |
| Holy grail | Grid areas |
| Equal-height columns | Flex/grid (default stretch) |
| Truncate one line | `overflow:hidden; text-overflow:ellipsis; white-space:nowrap` |
| Truncate N lines | `display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden` (or `line-clamp`) |
| Visually hidden (a11y) | `position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap` |
| Responsive square/video | `aspect-ratio` |
| Full-bleed within container | `margin-inline: calc(50% - 50vw)` (mind scrollbars) or grid with full-width rows |
| Clearfix (legacy) | `display:flow-root` |
| Hide scrollbar but keep scroll | `scrollbar-width:none` |

## 11. Architecture and Methodology

- **BEM** (`.block__element--modifier`), utility-first (Tailwind), CSS Modules, CSS-in-JS (styled-components, Emotion; runtime cost; vs zero-runtime like vanilla-extract/Linaria/Panda), Sass/PostCSS, CSS variables for design tokens.
- Keep specificity low and flat, avoid `!important`, avoid deep nesting and ID selectors, use layers for third-party CSS, co-locate styles with components.
- **Performance:** minimize CSS size (purge unused), critical CSS, avoid `@import`, prefer class selectors (selector matching is right-to-left but rarely a real bottleneck today), reduce layout thrashing, `content-visibility: auto` for long off-screen content.

## 12. Rapid-Fire Q&A

| Question | Short answer |
|---|---|
| `display:none` vs `visibility:hidden` vs `opacity:0` | none: removed from layout + a11y; hidden: space kept, not interactive; opacity 0: still interactive and in a11y tree |
| `em` vs `rem` | em: parent/own font-size (compounds); rem: root |
| Why is my `margin-top` on child affecting parent? | Margin collapsing; fix with padding/border/`flow-root` |
| What's `position: sticky` needing? | A threshold (`top`) and no clipping ancestor overflow |
| `reset` vs `normalize` | reset: strip all defaults; normalize: make consistent |
| What makes `z-index` fail? | Not positioned (non-flex/grid) or different stacking context |
| `:is` vs `:where` | Specificity of arg vs zero |
| `px` for fonts bad? | Ignores user font size preferences in some contexts; prefer `rem` |
| `inline` vs `inline-block` vs `block` | Flow behavior and box model support |
| `float` today? | Wrapping text around images only |
| How to detect support? | `@supports (display: grid)` |
| What causes layout shift? | Missing dimensions, late-loaded fonts/content |
| Pseudo-class vs pseudo-element | State (`:hover`) vs part (`::before`) |
| `rem` for media queries? | Respects user zoom/font-size (`em` in media queries is equivalent to rem) |

---

# PART 2: 10 LIVE CODING QUESTIONS

Format: **Prompt → Looks for → Solution → Follow-ups.** Most are 10–20 minute tasks. Write mobile-first and mention accessibility where relevant.

---

## Q1: Center a Box (Five Ways) ⭐

**Prompt:** Center a 200×100 box in its parent (both axes). Give multiple approaches and when each applies.

```html
<div class="parent"><div class="box">Centered</div></div>
```
```css
.parent { height: 100vh; }
.box { width: 200px; height: 100px; background: #4c6ef5; color: #fff; }

/* 1. Grid (shortest) */
.parent { display: grid; place-items: center; }

/* 2. Flexbox */
.parent { display: flex; justify-content: center; align-items: center; }

/* 3. Absolute + inset + margin auto (needs explicit size) */
.parent { position: relative; }
.box { position: absolute; inset: 0; margin: auto; }

/* 4. Absolute + transform (works with unknown size) */
.box { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); }

/* 5. Text-centering for inline content */
.parent { text-align: center; line-height: 100vh; }   /* hacky; single-line only */
```
**Looks for:** modern techniques first, awareness of tradeoffs (transform can blur text on fractional pixels; abs removes from flow; margin auto works only with defined size).
**Follow-ups:** center only horizontally (`margin-inline: auto` with width), center a block of unknown height in the viewport (`min-height: 100dvh`), why `margin: auto` vertically fails in normal flow.

---

## Q2: Holy Grail Layout with Grid ⭐⭐

**Prompt:** Header, footer, main content, left nav, right aside. Footer sticks to bottom on short pages. Collapses to a single column on mobile.

```html
<body class="layout">
  <header>Header</header>
  <nav>Nav</nav>
  <main>Main</main>
  <aside>Aside</aside>
  <footer>Footer</footer>
</body>
```
```css
*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; }

.layout {
  min-height: 100dvh;
  display: grid;
  grid-template-columns: 1fr;
  grid-template-areas: "header" "nav" "main" "aside" "footer";
  grid-template-rows: auto auto 1fr auto auto;
  gap: 1rem;
}
header { grid-area: header; }
nav    { grid-area: nav; }
main   { grid-area: main; min-width: 0; }   /* min-width:0 lets content shrink (e.g., wide tables/pre) */
aside  { grid-area: aside; }
footer { grid-area: footer; }

@media (min-width: 900px) {
  .layout {
    grid-template-columns: 220px minmax(0, 1fr) 260px;
    grid-template-areas:
      "header header header"
      "nav    main   aside"
      "footer footer footer";
    grid-template-rows: auto 1fr auto;
  }
}
```
**Looks for:** `grid-template-areas`, `1fr` row for sticky footer, `minmax(0, 1fr)`, mobile-first, `dvh`.
**Follow-ups:** reorder visually vs DOM order (a11y implication), sticky sidebar (`position: sticky; top: 1rem; align-self: start`), the same layout with flexbox (and why grid is cleaner).

---

## Q3: Responsive Card Grid Without Media Queries ⭐⭐

**Prompt:** Product cards in a responsive grid (min 240px each), consistent gap, image on top (16:9), title clamped to 2 lines, "Buy" button pinned to the card bottom even if text height varies.

```html
<ul class="cards">
  <li class="card">
    <img src="p1.jpg" alt="Product 1" width="640" height="360">
    <div class="body">
      <h3 class="title">A very long product title that should be clamped to two lines max</h3>
      <p class="price">$49</p>
      <button class="buy">Buy</button>
    </div>
  </li>
  <!-- more -->
</ul>
```
```css
.cards {
  list-style: none; margin: 0; padding: 1rem;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(240px, 100%), 1fr));
  gap: 1rem;
}
.card {
  display: flex; flex-direction: column;
  border: 1px solid #e5e7eb; border-radius: 12px; overflow: hidden; background: #fff;
}
.card img { width: 100%; aspect-ratio: 16 / 9; object-fit: cover; display: block; }
.body { display: flex; flex-direction: column; gap: .5rem; padding: 1rem; flex: 1; }
.title {
  margin: 0; font-size: 1rem;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.price { margin: 0; font-weight: 700; }
.buy { margin-top: auto; padding: .6rem 1rem; border: 0; border-radius: 8px; background: #1c7ed6; color: #fff; cursor: pointer; }
.buy:focus-visible { outline: 3px solid #74c0fc; outline-offset: 2px; }
```
**Looks for:** `repeat(auto-fill/auto-fit, minmax())`, `min(240px,100%)` to avoid overflow on tiny screens, `aspect-ratio`, `object-fit`, `margin-top:auto` in a column flex for bottom pinning, line clamp.
**Follow-ups:** `auto-fit` vs `auto-fill`, container queries to make the card itself adapt (horizontal layout when wide), hover lift with `transform` (not `top`), focus styles.

---

## Q4: Sticky Header, Scrolling Content, and Sticky Table Header ⭐⭐

**Prompt:** Page with a sticky top navbar that gains a shadow after scrolling, and a long table whose header row stays visible inside a scrollable container.

```html
<header class="navbar">Logo · Links</header>
<div class="table-wrap" tabindex="0">
  <table>
    <thead><tr><th>Name</th><th>Role</th><th>Team</th></tr></thead>
    <tbody><!-- 100 rows --></tbody>
  </table>
</div>
```
```css
.navbar {
  position: sticky; top: 0; z-index: 100;
  background: rgb(255 255 255 / .9); backdrop-filter: blur(8px);
  padding: .75rem 1rem; border-bottom: 1px solid #eee;
}
.table-wrap { max-height: 60vh; overflow: auto; border: 1px solid #eee; }
table { border-collapse: separate; border-spacing: 0; width: 100%; }
thead th {
  position: sticky; top: 0; background: #f8f9fa; z-index: 1;    /* relative to .table-wrap scroll container */
  text-align: left; padding: .6rem 1rem; box-shadow: 0 1px 0 #ddd;   /* border-collapse hides borders on sticky cells */
}
tbody td { padding: .6rem 1rem; border-top: 1px solid #f1f3f5; }
```
Optional scroll shadow with a tiny JS snippet or the sentinel trick:
```js
const nav = document.querySelector('.navbar');
const sentinel = document.createElement('div');
sentinel.style.cssText = 'position:absolute;top:0;height:1px;width:1px;pointer-events:none';
document.body.prepend(sentinel);                              // must be in the DOM to be observed
new IntersectionObserver(([e]) => nav.classList.toggle('scrolled', !e.isIntersecting)).observe(sentinel);
// CSS: .navbar.scrolled { box-shadow: 0 2px 8px rgb(0 0 0 / .1); }
```
**Looks for:** `position: sticky` requirements (threshold, no overflow-clipping ancestor), `z-index`, `border-collapse` gotcha, scroll container identification.
**Follow-ups:** why sticky stops working (ancestor `overflow: hidden`), scroll-driven animations alternative, `scroll-margin-top` for anchor links under sticky header, `scroll-padding-top` on `html`.

---

## Q5: Pure CSS Tooltip and Dropdown ⭐⭐

**Prompt:** Tooltip appears above a button on hover **and keyboard focus**; plus a dropdown menu opening on hover/focus-within.

```html
<button class="tip" aria-describedby="t1">Save
  <span id="t1" role="tooltip">Saves your changes</span>
</button>

<div class="dropdown">
  <button aria-haspopup="true" aria-expanded="false">Menu</button>
  <ul class="menu">
    <li><a href="#">Profile</a></li>
    <li><a href="#">Settings</a></li>
  </ul>
</div>
```
```css
.tip { position: relative; }
.tip [role="tooltip"] {
  position: absolute; bottom: calc(100% + 8px); left: 50%;
  transform: translateX(-50%) translateY(4px);
  background: #212529; color: #fff; padding: .4rem .6rem; border-radius: 6px; font-size: .85rem;
  white-space: nowrap; pointer-events: none;
  opacity: 0; visibility: hidden; transition: opacity .15s, transform .15s, visibility .15s;
}
.tip [role="tooltip"]::after {            /* arrow */
  content: ""; position: absolute; top: 100%; left: 50%; margin-left: -5px;
  border: 5px solid transparent; border-top-color: #212529;
}
.tip:hover [role="tooltip"], .tip:focus-visible [role="tooltip"] {
  opacity: 1; visibility: visible; transform: translateX(-50%) translateY(0);
}

.dropdown { position: relative; display: inline-block; }
.menu { position: absolute; top: 100%; left: 0; min-width: 160px; margin: 0; padding: .25rem; list-style: none;
        background: #fff; border: 1px solid #dee2e6; border-radius: 8px;
        opacity: 0; visibility: hidden; transform: translateY(-4px); transition: .15s; }
.dropdown:hover .menu, .dropdown:focus-within .menu { opacity: 1; visibility: visible; transform: none; }
.menu a { display: block; padding: .5rem .75rem; text-decoration: none; color: inherit; }
.menu a:hover, .menu a:focus-visible { background: #f1f3f5; }

@media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
```
**Looks for:** keyboard parity (`:focus-visible`, `:focus-within`), `visibility` with transition (so hidden items aren't focusable), `pointer-events`, arrow via pseudo-element, a11y (`role="tooltip"`, `aria-describedby`).
**Follow-ups:** hover gap problem (no gap between trigger and menu or use padding bridge), viewport collision (needs JS/Popover API + anchor positioning), touch devices (no hover), `popover` attribute and CSS anchor positioning.

---

## Q6: Toggle Switch and Custom Checkbox ⭐⭐

**Prompt:** Style a native checkbox as a toggle switch with a smooth knob animation and visible focus; no JS.

```html
<label class="toggle">
  <input type="checkbox">
  <span class="slider"></span>
  Notifications
</label>
```
```css
.toggle { display: inline-flex; align-items: center; gap: .6rem; cursor: pointer; user-select: none; }
.toggle input { position: absolute; opacity: 0; width: 1px; height: 1px; }
.slider { width: 46px; height: 26px; border-radius: 999px; background: #adb5bd; position: relative; transition: background .2s; }
.slider::before {
  content: ""; position: absolute; inset: 3px auto 3px 3px; aspect-ratio: 1; border-radius: 50%; background: #fff;
  transition: transform .2s cubic-bezier(.4, 0, .2, 1);
}
.toggle input:checked + .slider { background: #2f9e44; }
.toggle input:checked + .slider::before { transform: translateX(20px); }
.toggle input:focus-visible + .slider { outline: 3px solid #74c0fc; outline-offset: 2px; }
.toggle input:disabled + .slider { opacity: .5; cursor: not-allowed; }
```
Modern shortcut: `appearance: none` on the checkbox itself and style it directly, or use `accent-color` for simple recoloring.
**Looks for:** adjacent sibling selector, hiding input accessibly (not `display:none`), animating `transform` not `left`, focus states.
**Follow-ups:** indeterminate state, RTL support (logical properties), dark mode via variables.

---

## Q7: CSS-Only Loader and Skeleton Shimmer ⭐⭐

**Prompt:** Build a spinner and a skeleton loading placeholder with a shimmer.

```html
<div class="spinner" role="status" aria-label="Loading"></div>

<div class="skeleton-card" aria-hidden="true">
  <div class="sk sk-avatar"></div>
  <div class="sk sk-line"></div>
  <div class="sk sk-line short"></div>
</div>
```
```css
.spinner {
  width: 40px; height: 40px; border-radius: 50%;
  border: 4px solid #dee2e6; border-top-color: #228be6;
  animation: spin .8s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }

.skeleton-card { display: grid; gap: .75rem; width: 280px; padding: 1rem; }
.sk {
  border-radius: 6px;
  background: linear-gradient(90deg, #eee 25%, #f7f7f7 37%, #eee 63%);
  background-size: 400% 100%;
  animation: shimmer 1.4s ease infinite;
}
.sk-avatar { width: 48px; height: 48px; border-radius: 50%; }
.sk-line { height: 14px; }
.sk-line.short { width: 60%; }
@keyframes shimmer { from { background-position: 100% 0; } to { background-position: 0 0; } }

@media (prefers-reduced-motion: reduce) {
  .spinner, .sk { animation-duration: 3s; }          /* or disable shimmer */
}
```
**Looks for:** `@keyframes`, animating `transform`/`background-position` (cheap), `prefers-reduced-motion`, a11y semantics (status/aria-busy).
**Follow-ups:** `content-visibility`, avoiding CLS by matching skeleton dimensions, `animation-timeline` or `@property` for conic progress rings.

---

## Q8: Text Truncation and Layout Overflow Bugs ⭐⭐

**Prompt:** (a) Truncate a title to one line with ellipsis inside a flex row next to an icon; (b) clamp a description to 3 lines; (c) fix a flex child that refuses to shrink and overflows.

```html
<div class="row">
  <img class="icon" src="i.svg" alt="" width="24" height="24">
  <div class="text">
    <h3 class="one-line">An extremely long title that should never wrap onto a second line</h3>
    <p class="three-lines">Long description text… (many words)</p>
  </div>
  <button>Open</button>
</div>
```
```css
.row { display: flex; align-items: center; gap: .75rem; max-width: 420px; }
.icon { flex: none; }                  /* don't shrink the icon */
.text { flex: 1; min-width: 0; }       /* KEY: allow flex child to shrink below content width */
button { flex: none; }

.one-line { margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.three-lines {
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; overflow: hidden;
}
```
**Looks for:** `min-width: 0` (the classic bug), `flex: none`, `text-overflow` needs `overflow: hidden` + `white-space: nowrap`, line clamp.
**Follow-ups:** same issue in grid (`minmax(0, 1fr)`), long unbroken strings (`overflow-wrap: anywhere`, `word-break`), ellipsis in the middle (not CSS-only), tooltips for truncated text.

---

## Q9: Aspect Ratio Media, Fluid Typography, and Container Queries ⭐⭐⭐

**Prompt:** Build a responsive video embed (16:9) and a card component that switches from stacked to horizontal layout based on the **card's width**, with fluid heading size.

```html
<div class="video"><iframe src="https://www.youtube.com/embed/..." title="Intro video" allowfullscreen loading="lazy"></iframe></div>

<div class="card-wrap">
  <article class="card">
    <img src="cover.jpg" alt="">
    <div class="content"><h2>Fluid heading</h2><p>Description…</p></div>
  </article>
</div>
```
```css
.video { aspect-ratio: 16 / 9; width: min(100%, 800px); }
.video iframe { width: 100%; height: 100%; border: 0; }

h2 { font-size: clamp(1.25rem, 1rem + 1.5vw, 2rem); line-height: 1.2; }

.card-wrap { container-type: inline-size; container-name: card; }
.card { display: grid; gap: 1rem; }
.card img { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; border-radius: 8px; }

@container card (min-width: 520px) {
  .card { grid-template-columns: 200px 1fr; align-items: start; }
  .card img { aspect-ratio: 1; }
}
```
**Looks for:** `aspect-ratio` (vs. padding-bottom hack: `padding-top: 56.25%`), `clamp()` math, container queries and when they beat media queries (reusable components in different layouts).
**Follow-ups:** container query units (`cqw`), style queries, fallback with `@supports (container-type: inline-size)`, `text-wrap: balance/pretty`.

---

## Q10: Theming with Custom Properties and Dark Mode ⭐⭐

**Prompt:** Implement light/dark themes with system preference default, a manual override toggle, and component-level variables. Avoid flash of wrong theme.

```html
<html data-theme="auto">
<head>
  <script>
    // run before paint to avoid FOUC
    try { const t = localStorage.getItem('theme'); if (t) document.documentElement.dataset.theme = t; } catch {}
  </script>
</head>
<body>
  <button id="toggle" type="button" aria-pressed="false">Toggle theme</button>
  <article class="card"><h2>Title</h2><p>Body</p><button class="btn">Action</button></article>
</body>
```
```css
:root {
  color-scheme: light dark;                       /* native controls/scrollbars follow theme */
  --bg: #ffffff; --fg: #1b1b1f; --muted: #5c5f66; --primary: #1c7ed6; --card: #f8f9fa; --radius: 12px;
}
@media (prefers-color-scheme: dark) {
  :root:where([data-theme="auto"]) { --bg: #121317; --fg: #e9ecef; --muted: #adb5bd; --primary: #4dabf7; --card: #1b1d23; }
}
:root[data-theme="dark"]  { --bg: #121317; --fg: #e9ecef; --muted: #adb5bd; --primary: #4dabf7; --card: #1b1d23; }
:root[data-theme="light"] { --bg: #ffffff; --fg: #1b1b1f; --muted: #5c5f66; --primary: #1c7ed6; --card: #f8f9fa; }

body { background: var(--bg); color: var(--fg); transition: background .2s, color .2s; }
.card { background: var(--card); border-radius: var(--radius); padding: 1rem; }
.card p { color: var(--muted); }
.btn { --btn-bg: var(--primary); background: var(--btn-bg); color: #fff; border: 0; padding: .5rem 1rem; border-radius: 8px; }
.btn:hover { --btn-bg: color-mix(in srgb, var(--primary), black 15%); }   /* component-level override */
```
```js
const root = document.documentElement;
document.getElementById('toggle').addEventListener('click', e => {
  const isDark = (root.dataset.theme === 'dark') ||
    (root.dataset.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  const next = isDark ? 'light' : 'dark';
  root.dataset.theme = next;
  localStorage.setItem('theme', next);
  e.currentTarget.setAttribute('aria-pressed', String(next === 'dark'));
});
```
**Looks for:** design tokens as custom properties, `prefers-color-scheme`, `color-scheme`, avoiding FOUC with early inline script, cascade/specificity awareness (`:where` for low specificity), contrast.
**Follow-ups:** `light-dark()` function, SSR cookie-based theme to avoid flash, `@property` for animating colors, semantic token layers (primitive → semantic → component).

---

## Interview-Day Tips (CSS)

1. **Start with the layout model** (flow, flex, or grid?) and say why.
2. Write **mobile-first**, add breakpoints only when content demands.
3. Use **logical, semantic class names** and keep specificity flat.
4. Always style **`:focus-visible`** and mention **reduced motion** and **contrast**.
5. When a bug appears, name the cause: *margin collapse, stacking context, `min-width:auto`, BFC, percent-height needs a defined parent height*.
6. Know **why** a technique is performant (compositor-only properties) and be ready to explain the rendering pipeline.
7. Mention fallbacks/`@supports` when using newer features (container queries, `:has()`, anchor positioning).
