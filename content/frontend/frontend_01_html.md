# HTML: Interview Refresher + 10 Live Coding Questions

Target: 3–8 years of experience. At this level, HTML questions are rarely "what does `<div>` do". They test **semantics, accessibility, forms, performance (critical rendering path), security, and the ability to build accessible widgets without a framework**.

---

# PART 1: REFRESHER

## 1. Document Structure and Parsing

```html
<!DOCTYPE html>                       <!-- triggers standards mode (without it: quirks mode) -->
<html lang="en">                      <!-- lang matters for a11y, SEO, hyphenation, translation -->
<head>
  <meta charset="utf-8">              <!-- first 1024 bytes -->
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Page title</title>
  <link rel="stylesheet" href="app.css">
  <script src="app.js" defer></script>
</head>
<body>...</body>
</html>
```

- **Standards vs. quirks mode:** missing doctype → quirks (legacy box model behaviors, etc.).
- The HTML parser is **forgiving** (auto-closes tags, fixes nesting), builds the **DOM**; CSS builds the **CSSOM**; together they form the **render tree**.
- **Critical Rendering Path:** HTML → DOM, CSS → CSSOM (render-blocking), JS can block parsing (parser-blocking) unless `async`/`defer`/`type="module"` → render tree → layout → paint → composite.

## 2. Script Loading (Very Common Question)

| Attribute | Download | Execution | Order preserved | Use for |
|---|---|---|---|---|
| (none) | Blocks parsing | Immediately, blocking | Yes | Rarely good |
| `async` | Parallel | As soon as downloaded (may interrupt parsing) | No | Independent scripts (analytics) |
| `defer` | Parallel | After HTML parsed, before `DOMContentLoaded` | Yes | App scripts needing DOM |
| `type="module"` | Parallel | Deferred by default | Dependency order | Modern ES modules |

Resource hints: `preload` (fetch critical resource now, high priority; needs `as=`), `prefetch` (low-priority, for next navigation), `preconnect` (DNS+TCP+TLS early), `dns-prefetch`, `modulepreload`. `fetchpriority="high"` on LCP image. CSS in `<head>` is render-blocking; use `media` queries on `<link>` to unblock non-matching styles.

## 3. Semantic HTML

Use elements for **meaning**, not looks: `header, nav, main, article, section, aside, footer, figure/figcaption, time, address, mark, button, a, ul/ol/li, table`.

| Question | Answer |
|---|---|
| `<div>` vs `<section>` | `section` = thematic grouping that normally has a heading; `div` = no semantics |
| `<article>` vs `<section>` | `article` is self-contained/redistributable (post, comment, card); `section` is a part of a larger whole |
| `<button>` vs `<a>` | `button` performs an **action**; `a` **navigates** (needs `href`). Never `<div onclick>` |
| `<b>`/`<i>` vs `<strong>`/`<em>` | `strong`/`em` = importance/stress (semantic); `b`/`i` = stylistic offset |
| One `<main>` per page | Yes. One `<h1>` is the recommendation (not enforced); don't skip heading levels |
| Block vs inline | Block starts new line/takes width; inline flows; `inline-block` mixes (CSS decides, not HTML) |

**Why semantics matter:** accessibility (screen reader landmarks, headings navigation), SEO, built-in keyboard behavior, maintainability, reader mode.

## 4. Forms (High-Frequency Topic)

- Always associate labels: `<label for="id">` or wrap the input. Placeholder is **not** a label.
- Types: `email, tel, url, number, date, time, search, password, color, range, file, hidden`. `type` triggers mobile keyboards + built-in validation. `inputmode`, `autocomplete` (`email`, `one-time-code`, `new-password`, `given-name`), `enterkeyhint` improve UX.
- **Constraint validation:** `required, minlength, maxlength, min, max, step, pattern, type`. JS: `input.validity`, `checkValidity()`, `reportValidity()`, `setCustomValidity()`, `:valid/:invalid/:user-invalid` pseudo-classes. `novalidate` on form to take over messaging.
- `<fieldset>` + `<legend>` for groups (radio sets). Radios share `name`; checkbox groups share `name` and submit multiple values.
- `button` default `type` inside a form is **submit**: always set `type="button"` for non-submit buttons.
- `disabled` fields are not submitted and not focusable; `readonly` fields are submitted.
- `method="get"` puts data in URL (idempotent, bookmarkable); `post` in body. `enctype="multipart/form-data"` for file uploads.
- `FormData(form)` collects values in JS; `form.requestSubmit()` triggers validation, `form.submit()` doesn't.
- Never trust client validation; server must validate.

## 5. Accessibility (a11y) Essentials

- **First rule of ARIA:** don't use ARIA if a native element does the job. Native `button`, `dialog`, `details`, `input` bring keyboard + semantics free.
- **Accessible name** sources (in order): `aria-labelledby` → `aria-label` → native label/`alt`/content → `title`.
- Common attributes: `aria-expanded`, `aria-controls`, `aria-hidden` (don't use on focusable elements), `aria-live` (`polite`/`assertive`), `aria-describedby` (hints/errors), `aria-invalid`, `aria-current="page"`, `aria-selected`, `aria-pressed`, `role`.
- **Keyboard:** everything operable by keyboard; visible `:focus-visible` outline; logical tab order (avoid positive `tabindex`); `tabindex="0"` puts in tab order, `-1` programmatically focusable only.
- **Images:** meaningful `alt`; decorative `alt=""`; complex images described elsewhere. SVG: `role="img"` + `<title>`, or `aria-hidden` if decorative.
- Landmarks + skip link ("Skip to main content") + proper headings. Color contrast: WCAG AA = 4.5:1 body text, 3:1 large text/UI components. Don't rely on color alone. Respect `prefers-reduced-motion`.
- **Focus management:** when opening a modal move focus in, trap it, restore on close. After route change in SPA, move focus/announce.
- Tools: axe, Lighthouse, WAVE, screen readers (NVDA, VoiceOver), keyboard-only test.

## 6. Media and Responsive Images

```html
<img src="hero-800.jpg"
     srcset="hero-400.jpg 400w, hero-800.jpg 800w, hero-1600.jpg 1600w"
     sizes="(min-width: 900px) 50vw, 100vw"
     width="800" height="450" alt="Team at work" loading="lazy" decoding="async">

<picture>
  <source type="image/avif" srcset="hero.avif">
  <source type="image/webp" srcset="hero.webp">
  <img src="hero.jpg" alt="..." width="800" height="450">
</picture>
```
- `srcset` + `sizes` = resolution switching (browser picks); `<picture>` = art direction / format negotiation.
- Always set `width`/`height` (or CSS `aspect-ratio`) to prevent **CLS**.
- `loading="lazy"` for below-the-fold only; **never lazy-load the LCP image**; use `fetchpriority="high"` instead.
- `<video>`: `controls`, `preload`, `poster`, `muted playsinline` for autoplay on mobile; `<track kind="captions">` for captions.

## 7. Performance and Core Web Vitals (HTML Angle)

- **LCP** (largest contentful paint): optimize hero image/text, preload, server response, avoid render-blocking CSS/JS.
- **CLS** (layout shift): reserve space for images/ads/embeds, `font-display: swap` + size-adjust, avoid inserting content above existing.
- **INP** (interaction to next paint; replaced FID): keep main thread free, split long tasks.
- Minimize DOM size, defer non-critical JS, inline critical CSS, compress (gzip/brotli), cache headers, use CDN, HTTP/2/3.

## 8. Meta, SEO, and Social

`<title>`, `<meta name="description">`, `<link rel="canonical">`, Open Graph (`og:title`, `og:image`) / Twitter cards, `<meta name="robots">`, structured data (JSON-LD), `hreflang`, semantic headings, crawlable `<a href>` links (not JS-only navigation), `lang` attribute. SPAs need SSR/prerendering for reliable SEO.

## 9. Security Touchpoints

- **XSS:** never inject untrusted strings via `innerHTML`; use `textContent`; sanitize (DOMPurify); CSP header.
- External links with `target="_blank"` should include `rel="noopener noreferrer"` (modern browsers imply noopener, still good practice).
- `<iframe sandbox>` + `allow` attributes; `Content-Security-Policy`; Subresource Integrity (`integrity="sha384-..."` + `crossorigin`).
- CSRF tokens / `SameSite` cookies for form posts; `autocomplete="off"` is not a security control.

## 10. Newer / Often-Asked Elements and Attributes

| Feature | Notes |
|---|---|
| `<dialog>` | `showModal()` gives focus trapping, top layer, `::backdrop`, Esc to close, inert background |
| `<details>/<summary>` | Native disclosure; `name` attribute makes exclusive accordion groups |
| `popover` attribute | Declarative popovers/menus in the top layer with light-dismiss (`popovertarget`) |
| `inert` | Makes a subtree non-interactive and hidden from assistive tech |
| `<template>` / `<slot>` | Inert fragments; Web Components |
| Custom elements / Shadow DOM | Encapsulated components; know the basics |
| `contenteditable`, `draggable`, `data-*` | `el.dataset.fooBar` ↔ `data-foo-bar` |
| `<output>`, `<meter>`, `<progress>` | Semantic result/gauge/progress |
| `hidden` attribute vs `display:none` vs `visibility:hidden` vs `aria-hidden` | `hidden`/`display:none`: removed from layout and a11y tree; `visibility:hidden`: keeps space, removed from a11y tree; `aria-hidden`: only hides from AT |

## 11. Rapid-Fire Q&A

| Question | Short answer |
|---|---|
| `defer` vs `async`? | defer: ordered, after parse; async: unordered, ASAP |
| What is `<!DOCTYPE>`? | Selects standards mode |
| `id` uniqueness? | Must be unique per document |
| `<br>` for spacing? | No; use CSS margin/padding |
| `alt` on decorative image? | `alt=""` |
| `<label>` click behavior? | Focuses/activates associated input |
| Cookie vs localStorage vs sessionStorage? | Cookie: sent with requests, ~4KB; local: persistent, ~5MB, sync; session: per-tab |
| `<script>` placement? | `<head>` with `defer`, or end of body |
| HTML5 semantic elements purpose? | Meaning, a11y, SEO |
| Block vs inline-block for forms? | CSS concern; HTML defines content model (e.g., `<p>` can't contain `<div>`) |
| Why not `<div>` as button? | No keyboard/role/focus semantics for free |
| `target="_blank"` risk? | `window.opener` access (tabnabbing) |
| What triggers reflow? | DOM/CSS geometry changes, reading layout props after writes |

---

# PART 2: 10 LIVE CODING QUESTIONS

Format per question: **Prompt → What interviewers look for → Solution → Follow-ups.** Timebox 10–20 minutes each.

---

## Q1: Accessible Sign-Up Form with Validation ⭐⭐

**Prompt:** Build a sign-up form: email, password (min 8), confirm password, plan (radio: Free/Pro), terms checkbox. Show inline errors accessibly. No frameworks.

**Looks for:** labels, correct types/autocomplete, `fieldset/legend`, `aria-describedby`, error announcements, native validation + custom messages, `type="button"` vs submit.

```html
<form id="signup" novalidate aria-labelledby="form-title">
  <h1 id="form-title">Create account</h1>

  <div class="field">
    <label for="email">Email</label>
    <input id="email" name="email" type="email" autocomplete="email" required
           aria-describedby="email-error">
    <p id="email-error" class="error" role="alert" hidden></p>
  </div>

  <div class="field">
    <label for="pw">Password <small>(min 8 characters)</small></label>
    <input id="pw" name="password" type="password" minlength="8" autocomplete="new-password" required
           aria-describedby="pw-error">
    <p id="pw-error" class="error" role="alert" hidden></p>
  </div>

  <div class="field">
    <label for="pw2">Confirm password</label>
    <input id="pw2" name="confirm" type="password" autocomplete="new-password" required
           aria-describedby="pw2-error">
    <p id="pw2-error" class="error" role="alert" hidden></p>
  </div>

  <fieldset>
    <legend>Plan</legend>
    <label><input type="radio" name="plan" value="free" checked> Free</label>
    <label><input type="radio" name="plan" value="pro"> Pro</label>
  </fieldset>

  <label><input type="checkbox" name="terms" required> I accept the terms</label>

  <button type="submit">Sign up</button>
</form>

<script>
  const form = document.getElementById('signup');
  const messages = {
    email: { valueMissing: 'Email is required.', typeMismatch: 'Enter a valid email.' },
    password: { valueMissing: 'Password is required.', tooShort: 'Use at least 8 characters.' },
  };

  function showError(input, text) {
    const err = document.getElementById(input.getAttribute('aria-describedby'));
    if (!err) return;
    err.textContent = text || '';
    err.hidden = !text;
    input.setAttribute('aria-invalid', String(Boolean(text)));
  }

  function validate(input) {
    input.setCustomValidity('');
    if (input.name === 'confirm' && input.value !== form.password.value) {
      input.setCustomValidity('Passwords do not match.');
    }
    if (input.validity.valid) { showError(input, ''); return true; }
    const v = input.validity;
    const custom = messages[input.name];
    const key = Object.keys(custom || {}).find(k => v[k]);
    showError(input, input.validationMessage && !key ? input.validationMessage : custom?.[key] || input.validationMessage);
    return false;
  }

  form.addEventListener('blur', e => { if (e.target.matches('input')) validate(e.target); }, true);
  form.addEventListener('submit', e => {
    e.preventDefault();
    const inputs = [...form.querySelectorAll('input[required]')];
    const results = inputs.map(validate);
    if (results.every(Boolean)) {
      console.log(Object.fromEntries(new FormData(form)));
    } else {
      inputs.find(i => !i.validity.valid)?.focus();     // move focus to first error
    }
  });
</script>
```
**Follow-ups:** `:user-invalid` CSS, server-side validation and error mapping, `aria-live` summary at top, password visibility toggle (`button` with `aria-pressed`), why not rely on `placeholder`, preventing double submit.

---

## Q2: Semantic Page Layout ⭐

**Prompt:** Mark up a blog page: site header with navigation, a list of articles (title, date, excerpt), sidebar with related links, footer. Focus on correct semantics and landmarks.

**Looks for:** landmark elements, heading hierarchy, `time`, `nav` labeling, `article` vs `section`, skip link.

```html
<body>
  <a class="skip-link" href="#main">Skip to main content</a>

  <header>
    <a href="/" aria-label="Acme Blog home"><img src="logo.svg" alt="Acme" width="120" height="32"></a>
    <nav aria-label="Primary">
      <ul>
        <li><a href="/" aria-current="page">Home</a></li>
        <li><a href="/articles">Articles</a></li>
        <li><a href="/about">About</a></li>
      </ul>
    </nav>
  </header>

  <main id="main">
    <h1>Latest articles</h1>
    <section aria-labelledby="recent-heading">
      <h2 id="recent-heading" class="visually-hidden">Recent posts</h2>
      <article>
        <h3><a href="/posts/semantic-html">Why semantic HTML matters</a></h3>
        <p><time datetime="2026-11-03">3 Nov 2026</time> · by <a href="/authors/asha" rel="author">Asha</a></p>
        <p>Short excerpt text…</p>
      </article>
      <!-- more articles -->
    </section>
  </main>

  <aside aria-labelledby="related-heading">
    <h2 id="related-heading">Related</h2>
    <ul><li><a href="/posts/a11y-basics">Accessibility basics</a></li></ul>
  </aside>

  <footer>
    <nav aria-label="Footer"><ul><li><a href="/privacy">Privacy</a></li></ul></nav>
    <p><small>© 2026 Acme</small></p>
  </footer>
</body>
```
**Follow-ups:** why label multiple `nav`s; `aside` inside vs. outside `main`; heading outline; schema.org JSON-LD for `BlogPosting`.

---

## Q3: Accessible Modal Dialog ⭐⭐

**Prompt:** Build a modal that opens from a button, traps focus, closes on Esc and backdrop click, and returns focus.

**Looks for:** use of native `<dialog>`; knowing what it gives free; fallback knowledge (manual focus trap) when asked.

```html
<button id="open" type="button">Delete account</button>

<dialog id="confirm" aria-labelledby="dlg-title" aria-describedby="dlg-desc">
  <form method="dialog">
    <h2 id="dlg-title">Delete account?</h2>
    <p id="dlg-desc">This action cannot be undone.</p>
    <menu>
      <button value="cancel" autofocus>Cancel</button>
      <button value="confirm">Delete</button>
    </menu>
  </form>
</dialog>

<script>
  const dlg = document.getElementById('confirm');
  const opener = document.getElementById('open');

  opener.addEventListener('click', () => dlg.showModal());      // top layer, inert background, focus trap, Esc closes

  dlg.addEventListener('click', e => {                           // backdrop click: target is the dialog itself
    const r = dlg.getBoundingClientRect();
    const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    if (!inside) dlg.close('cancel');
  });

  dlg.addEventListener('close', () => {
    if (dlg.returnValue === 'confirm') console.log('deleted');
    opener.focus();                                              // restore focus (browsers usually do this too)
  });
</script>

<style>
  dialog::backdrop { background: rgb(0 0 0 / .5); }
</style>
```
**Follow-ups:** manual implementation (`role="dialog" aria-modal="true"`, trap Tab, `inert` on siblings, restore focus), scroll locking (`body:has(dialog[open]) { overflow: hidden }`), difference between `show()` and `showModal()`, `popover` for non-modal UI.

---

## Q4: Accessible Tabs (ARIA Pattern) ⭐⭐⭐

**Prompt:** Implement a tabs widget with keyboard support (Left/Right arrows, Home/End).

**Looks for:** `tablist/tab/tabpanel` roles, `aria-selected`, `aria-controls`, roving `tabindex`, automatic activation.

```html
<div class="tabs">
  <div role="tablist" aria-label="Account settings">
    <button role="tab" id="tab-profile" aria-selected="true"  aria-controls="panel-profile">Profile</button>
    <button role="tab" id="tab-billing" aria-selected="false" aria-controls="panel-billing" tabindex="-1">Billing</button>
    <button role="tab" id="tab-team"    aria-selected="false" aria-controls="panel-team"    tabindex="-1">Team</button>
  </div>
  <div role="tabpanel" id="panel-profile" aria-labelledby="tab-profile" tabindex="0">Profile content</div>
  <div role="tabpanel" id="panel-billing" aria-labelledby="tab-billing" tabindex="0" hidden>Billing content</div>
  <div role="tabpanel" id="panel-team"    aria-labelledby="tab-team"    tabindex="0" hidden>Team content</div>
</div>

<script>
  const list = document.querySelector('[role="tablist"]');
  const tabs = [...list.querySelectorAll('[role="tab"]')];

  function select(tab) {
    tabs.forEach(t => {
      const active = t === tab;
      t.setAttribute('aria-selected', String(active));
      t.tabIndex = active ? 0 : -1;                                   // roving tabindex
      document.getElementById(t.getAttribute('aria-controls')).hidden = !active;
    });
    tab.focus();
  }

  list.addEventListener('click', e => { const t = e.target.closest('[role="tab"]'); if (t) select(t); });

  list.addEventListener('keydown', e => {
    const i = tabs.indexOf(document.activeElement);
    if (i < 0) return;
    const keys = {
      ArrowRight: (i + 1) % tabs.length,
      ArrowLeft:  (i - 1 + tabs.length) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    };
    if (e.key in keys) { e.preventDefault(); select(tabs[keys[e.key]]); }
  });
</script>
```
**Follow-ups:** manual vs automatic activation, vertical tabs (`aria-orientation`, Up/Down), deep linking via hash, lazy-loading panel content.

---

## Q5: Responsive, Performant Image ⭐⭐

**Prompt:** Serve a hero image that's art-directed (square crop on mobile, wide on desktop), modern formats, no layout shift, and optimal LCP.

```html
<head>
  <link rel="preload" as="image" href="hero-wide.avif" type="image/avif"
        media="(min-width: 800px)" fetchpriority="high">
</head>
<picture>
  <source media="(min-width: 800px)" type="image/avif" srcset="hero-wide-800.avif 800w, hero-wide-1600.avif 1600w" sizes="100vw">
  <source media="(min-width: 800px)" type="image/webp" srcset="hero-wide-800.webp 800w, hero-wide-1600.webp 1600w" sizes="100vw">
  <source type="image/avif" srcset="hero-sq-400.avif 400w, hero-sq-800.avif 800w" sizes="100vw">
  <source type="image/webp" srcset="hero-sq-400.webp 400w, hero-sq-800.webp 800w" sizes="100vw">
  <img src="hero-sq-800.jpg" width="1600" height="900" alt="Developers pairing at a desk"
       fetchpriority="high" decoding="async" style="width:100%;height:auto">
</picture>
```
**Looks for:** `picture` for art direction/format, `srcset/sizes` for resolution, width/height to reserve space, **no `loading="lazy"` on the LCP image**, preload, `alt`.
**Follow-ups:** how `sizes` is used (before layout), DPR handling (`2x` descriptors vs `w`), CDN image transforms, blur-up placeholders.

---

## Q6: Accordion Without JavaScript ⭐

**Prompt:** FAQ accordion where only one item is open at a time.

```html
<details name="faq" open>
  <summary>What is your refund policy?</summary>
  <p>30 days, no questions asked.</p>
</details>
<details name="faq">
  <summary>Do you ship internationally?</summary>
  <p>Yes, to 40+ countries.</p>
</details>
<details name="faq">
  <summary>How do I contact support?</summary>
  <p>Email support@example.com.</p>
</details>

<style>
  details { border: 1px solid #ccc; border-radius: 8px; padding: .5rem 1rem; }
  summary { cursor: pointer; font-weight: 600; }
  summary:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }
  details[open] summary { margin-bottom: .5rem; }
</style>
```
**Looks for:** native `details/summary` (keyboard + a11y free), `name` attribute for exclusive groups (modern browsers; fall back to JS in older ones), no ARIA reinvention.
**Follow-ups:** animating open/close (`::details-content`, `interpolate-size` / `grid-template-rows` trick), "expand all", analytics on `toggle` event, when to prefer custom ARIA accordion (heading buttons with `aria-expanded`).

---

## Q7: Accessible Data Table ⭐⭐

**Prompt:** Mark up an invoices table with sortable column headers, a caption, and a totals row.

```html
<table>
  <caption>Invoices, Q4 2026</caption>
  <thead>
    <tr>
      <th scope="col" aria-sort="descending"><button type="button">Date</button></th>
      <th scope="col"><button type="button">Customer</button></th>
      <th scope="col" class="num">Amount (USD)</th>
    </tr>
  </thead>
  <tbody>
    <tr><th scope="row"><time datetime="2026-12-01">1 Dec</time></th><td>Acme</td><td class="num">1,200.00</td></tr>
    <tr><th scope="row"><time datetime="2026-11-15">15 Nov</time></th><td>Globex</td><td class="num">860.50</td></tr>
  </tbody>
  <tfoot>
    <tr><th scope="row" colspan="2">Total</th><td class="num">2,060.50</td></tr>
  </tfoot>
</table>
<style>
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .table-wrap { overflow-x: auto; }   /* wrap the table for small screens */
</style>
```
**Looks for:** `caption`, `thead/tbody/tfoot`, `scope`, `aria-sort`, buttons inside headers for sort, no layout tables, responsive overflow strategy.
**Follow-ups:** complex headers (`headers`/`id`), sticky header, virtualization for 10k rows (HTML table alternatives with `role="grid"`), announcing sort changes via `aria-live`.

---

## Q8: Accessible Toggle Switch ⭐⭐

**Prompt:** Build an on/off switch (like "Dark mode") using HTML + CSS only if possible.

```html
<label class="switch">
  <input type="checkbox" role="switch" id="dark" aria-describedby="dark-hint">
  <span class="track" aria-hidden="true"><span class="thumb"></span></span>
  <span class="label-text">Dark mode</span>
</label>
<p id="dark-hint">Reduces glare in low light.</p>

<style>
  .switch { display: inline-flex; align-items: center; gap: .5rem; cursor: pointer; }
  .switch input { position: absolute; opacity: 0; width: 1px; height: 1px; }   /* visually hidden, still focusable */
  .track { width: 44px; height: 24px; background: #888; border-radius: 12px; position: relative; transition: background .2s; }
  .thumb { position: absolute; top: 2px; left: 2px; width: 20px; height: 20px; background: #fff; border-radius: 50%; transition: transform .2s; }
  input:checked + .track { background: #2b8a3e; }
  input:checked + .track .thumb { transform: translateX(20px); }
  input:focus-visible + .track { outline: 3px solid #1971c2; outline-offset: 2px; }
  @media (prefers-reduced-motion: reduce) { .track, .thumb { transition: none; } }
</style>
```
**Looks for:** native checkbox as the control (keyboard, form participation), `role="switch"`, don't use `display:none` (removes from a11y tree/focus), visible focus, reduced motion.
**Follow-ups:** `aria-checked` not needed on native checkbox, switch vs checkbox semantics (immediate effect), persisting to localStorage/`prefers-color-scheme`.

---

## Q9: Optimize the `<head>` for Performance ⭐⭐

**Prompt:** Given a page that loads slowly, rewrite the head/body asset loading for best LCP/CLS/INP.

```html
<!-- BEFORE -->
<head>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css?family=Inter">
  <script src="https://cdn.example.com/analytics.js"></script>
  <script src="/bundle.js"></script>
  <link rel="stylesheet" href="/styles.css">
</head>
<body><img src="/hero.jpg"><img src="/footer-banner.jpg"></body>

<!-- AFTER -->
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>…</title>

  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="preload" href="/fonts/inter-var.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" as="image" href="/hero.avif" fetchpriority="high">

  <style>/* inlined critical CSS for above-the-fold */</style>
  <link rel="stylesheet" href="/styles.css" media="print" onload="this.media='all'">  <!-- non-critical CSS pattern -->
  <noscript><link rel="stylesheet" href="/styles.css"></noscript>

  <script src="/bundle.js" type="module"></script>                     <!-- deferred by default -->
  <script src="https://cdn.example.com/analytics.js" async></script>   <!-- independent -->
</head>
<body>
  <img src="/hero.avif" width="1600" height="900" alt="…" fetchpriority="high">
  <img src="/footer-banner.avif" width="1600" height="300" alt="…" loading="lazy" decoding="async">
</body>
```
**Looks for:** blocking vs non-blocking scripts, critical CSS, font loading (`font-display: swap`), preload/preconnect used sparingly (over-preloading hurts), explicit dimensions, lazy-loading only below the fold, avoiding third-party blocking.
**Follow-ups:** measuring (Lighthouse, WebPageTest, RUM/CrUX), `Priority Hints`, speculation rules for prerender, HTTP caching headers, compression.

---

## Q10: Accessible Responsive Navigation (Disclosure Menu) ⭐⭐⭐

**Prompt:** Build a nav with a hamburger button on mobile that toggles the menu. Must be keyboard and screen-reader friendly.

```html
<header>
  <a class="skip-link" href="#main">Skip to content</a>
  <nav aria-label="Primary">
    <button type="button" id="menu-btn" aria-expanded="false" aria-controls="menu">
      <span class="visually-hidden">Menu</span>
      <svg aria-hidden="true" focusable="false" width="24" height="24" viewBox="0 0 24 24"><path d="M3 6h18M3 12h18M3 18h18" stroke="currentColor" stroke-width="2"/></svg>
    </button>
    <ul id="menu">
      <li><a href="/" aria-current="page">Home</a></li>
      <li><a href="/products">Products</a></li>
      <li><a href="/pricing">Pricing</a></li>
    </ul>
  </nav>
</header>
<main id="main" tabindex="-1">…</main>

<style>
  .visually-hidden { position:absolute; width:1px; height:1px; overflow:hidden; clip-path: inset(50%); white-space:nowrap; }
  .skip-link { position:absolute; left:-9999px; }
  .skip-link:focus { left: 1rem; top: 1rem; background:#fff; padding:.5rem; z-index:10; }
  #menu { display: none; list-style: none; padding: 0; }
  #menu-btn[aria-expanded="true"] + #menu { display: block; }
  @media (min-width: 768px) {
    #menu-btn { display: none; }
    #menu { display: flex; gap: 1rem; }
  }
</style>

<script>
  const btn = document.getElementById('menu-btn');
  const menu = document.getElementById('menu');
  const setOpen = open => btn.setAttribute('aria-expanded', String(open));
  btn.addEventListener('click', () => setOpen(btn.getAttribute('aria-expanded') !== 'true'));
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && btn.getAttribute('aria-expanded') === 'true') { setOpen(false); btn.focus(); }
  });
</script>
```
**Looks for:** disclosure pattern (`aria-expanded` + `aria-controls`) rather than the heavy `role="menu"` (which implies application menus), skip link, `aria-current`, Esc to close, hidden icon from AT, CSS-driven responsive switch.
**Follow-ups:** submenus (nested disclosure buttons), hover vs click, focus out closes menu, `popover` API alternative, mobile scroll lock.

---

## Interview-Day Tips (HTML)

1. Start with **semantics** (what element is right?) before styling. Say it aloud.
2. Prefer **native elements** (`dialog`, `details`, `button`, `input`) over ARIA reinvention, and explain why.
3. Mention **keyboard and screen reader** behavior even if not asked.
4. Call out **performance** implications (script loading, image dimensions, lazy loading).
5. Know the **why** behind answers (rendering pipeline, a11y tree), not just attributes.
6. When asked to "make it accessible," test with Tab/Shift+Tab/Enter/Space/Esc live.
