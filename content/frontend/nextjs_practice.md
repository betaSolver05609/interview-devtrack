# Next.js practice

Rapid-fire questions, then 10 live coding questions with model solutions. Version note: examples use the **App Router** on Next.js 15/16: `params`/`searchParams`, `cookies()` and `headers()` are async; `fetch` is **not** cached by default; Next.js 16 renames `middleware.ts` to `proxy.ts`. Caching APIs (`use cache`, `cacheLife`, `cacheTag`) have shifted between versions, so say which version you're assuming.

# Rapid-fire

## Rapid-Fire Q&A

| Question                                          | Short answer                                                                                                                                                  |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server vs Client Component?                       | Server: renders on the server, no JS shipped, can be async and read data directly; Client (`'use client'`): hydrated, can use state, effects and browser APIs |
| Where does `'use client'` go?                     | Top of a file; marks a boundary, everything it imports becomes client code                                                                                    |
| Can a Client Component render a Server Component? | Not by importing it; yes when it's passed in as `children`/props from a Server Component                                                                      |
| What can cross the server → client boundary?      | Serializable props only (no functions, except Server Actions, no class instances)                                                                             |
| `layout.tsx` vs `template.tsx`?                   | Layout persists across navigations (state kept); template remounts on every navigation                                                                        |
| `loading.tsx`?                                    | Wraps the page in a Suspense boundary; shows instantly while the segment streams                                                                              |
| `error.tsx`?                                      | Client error boundary for a segment (gets `error`, `reset`); doesn't catch errors in its own layout                                                           |
| `not-found.tsx`?                                  | Rendered when `notFound()` is called or no route matches                                                                                                      |
| SSG vs SSR vs ISR?                                | Built once / rendered per request / static but regenerated after `revalidate` or on demand                                                                    |
| What makes a route dynamic?                       | Reading `cookies()`, `headers()`, `searchParams`, uncached data, or `connection()`                                                                            |
| `generateStaticParams`?                           | Returns the params to prerender at build time for a dynamic segment                                                                                           |
| `revalidatePath` vs `revalidateTag`?              | Invalidate cached data for a path vs for every fetch/cache entry tagged with a tag                                                                            |
| Server Actions?                                   | `'use server'` async functions callable from forms/client code; POST under the hood; always re-check auth inside                                              |
| Route Handlers?                                   | `app/api/x/route.ts` exporting `GET`/`POST`…; Web `Request`/`Response` APIs                                                                                   |
| Middleware / proxy?                               | Runs before routing on every matched request: redirects, rewrites, headers, coarse auth checks                                                                |
| Why not rely only on middleware for auth?         | It's an optimistic check; verify the session again where data is read or mutated                                                                              |
| `next/image` benefits?                            | Responsive `srcset`, lazy loading, size enforcement (no CLS), modern formats; `priority` for LCP                                                              |
| `next/font`?                                      | Self-hosts fonts at build time, no layout shift, no request to Google at runtime                                                                              |
| `next/link` prefetching?                          | Prefetches routes in the viewport (static: full, dynamic: up to the loading boundary)                                                                         |
| Parallel routes?                                  | `@slot` folders rendered simultaneously in a layout (dashboards, modals)                                                                                      |
| Intercepting routes?                              | `(.)photo/[id]` shows a route in the current layout (modal) while a hard load shows the full page                                                             |
| Edge vs Node runtime?                             | Edge: fast cold start, Web APIs only, limited libraries; Node: full Node.js APIs                                                                              |
| Partial Prerendering?                             | Static shell served instantly, dynamic holes streamed in the same response                                                                                    |
| Hydration mismatch causes?                        | Server/client render different output: dates, `Math.random`, `window` checks during render, invalid HTML nesting                                              |

# Live coding questions

Format: **Prompt → Looks for → Solution → Follow-ups.** Code is TypeScript (App Router). Clarify first: _static or per-user data? how fresh must it be? who can see it?_

---

## Q1: Product Page with Static Generation and Metadata ⭐⭐

**Prompt:** Build `/products/[slug]`: prerender the top products at build time, render others on demand, refresh data at most every 10 minutes, set title/description/Open Graph image per product, and return a proper 404 for unknown slugs.

**Looks for:** async `params`, `generateStaticParams`, `generateMetadata`, `notFound()`, segment-level `revalidate`, deduplicated data access (metadata and page share one cached fetch), `next/image` with `priority`.

```tsx
// app/products/[slug]/page.tsx
import { cache } from 'react';
import Image from 'next/image';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';

export const revalidate = 600; // ISR: regenerate at most every 10 minutes
export const dynamicParams = true; // slugs not prerendered are rendered on first request

type Props = { params: Promise<{ slug: string }> };

// One request per render even though metadata and page both call it.
const getProduct = cache(async (slug: string) => {
  const res = await fetch(`${process.env.API_URL}/products/${slug}`, { next: { revalidate: 600 } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Product API ${res.status}`);
  return (await res.json()) as {
    slug: string;
    name: string;
    summary: string;
    price: number;
    image: string;
  };
});

export async function generateStaticParams() {
  const top: { slug: string }[] = await fetch(`${process.env.API_URL}/products/top`).then((r) =>
    r.json(),
  );
  return top.map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const product = await getProduct((await params).slug);
  if (!product) return { title: 'Product not found' };
  return {
    title: product.name,
    description: product.summary,
    openGraph: { images: [{ url: product.image }] },
  };
}

export default async function ProductPage({ params }: Props) {
  const product = await getProduct((await params).slug);
  if (!product) notFound();

  return (
    <article>
      <h1>{product.name}</h1>
      <Image src={product.image} alt={product.name} width={800} height={600} priority />
      <p>{product.summary}</p>
      <p>${product.price.toFixed(2)}</p>
    </article>
  );
}
```

**Follow-ups:** on-demand revalidation from a CMS webhook (`revalidateTag`) instead of a timer; what happens with `dynamicParams = false`; why throwing on 5xx (shows `error.tsx`, doesn't cache a broken page) but `notFound()` on 404; JSON-LD structured data.

---

## Q2: Server Action Form with Validation and Pending State ⭐⭐

**Prompt:** Add a "New comment" form under a post. Validate on the server, show field errors without losing the user's input, disable the button while submitting, and show the new comment after a successful submit. It should work without JavaScript.

**Looks for:** a `'use server'` action, server-side validation (never trust the client), `useActionState` for returned errors, `useFormStatus`/`isPending`, `revalidatePath` after the mutation, auth check inside the action, progressive enhancement via `<form action>`.

```ts
// app/posts/[id]/actions.ts
'use server';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { getSession } from '@/lib/auth';
import { db } from '@/lib/db';

const Comment = z.object({
  postId: z.string().min(1),
  body: z.string().trim().min(3, 'Write at least 3 characters').max(2000),
});

export type CommentState = {
  errors?: { body?: string[] };
  message?: string;
  values?: { body: string };
};

export async function addComment(_prev: CommentState, formData: FormData): Promise<CommentState> {
  const session = await getSession();
  if (!session) return { message: 'Please sign in to comment.' };

  const parsed = Comment.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return {
      errors: parsed.error.flatten().fieldErrors,
      values: { body: String(formData.get('body') ?? '') },
    };
  }
  await db.comment.create({ data: { ...parsed.data, authorId: session.userId } });
  revalidatePath(`/posts/${parsed.data.postId}`);
  return { message: 'Comment posted.' };
}
```

```tsx
// app/posts/[id]/comment-form.tsx
'use client';
import { useActionState } from 'react';
import { addComment, type CommentState } from './actions';

export function CommentForm({ postId }: { postId: string }) {
  const [state, action, isPending] = useActionState<CommentState, FormData>(addComment, {});
  return (
    <form action={action}>
      <input type="hidden" name="postId" value={postId} />
      <label htmlFor="body">Comment</label>
      <textarea
        id="body"
        name="body"
        defaultValue={state.values?.body}
        aria-invalid={!!state.errors?.body}
        aria-describedby="body-error"
      />
      <p id="body-error">{state.errors?.body?.[0]}</p>
      <button type="submit" disabled={isPending}>
        {isPending ? 'Posting…' : 'Post comment'}
      </button>
      <p aria-live="polite">{state.message}</p>
    </form>
  );
}
```

**Follow-ups:** optimistic display with `useOptimistic`; why a hidden `postId` field must be re-authorized on the server (users can edit it); rate limiting; resetting the form after success (a `key` that changes); Server Actions are public POST endpoints, so treat them like API routes.

---

## Q3: Streaming Dashboard ⭐⭐

**Prompt:** A dashboard shows a header with the user's name (fast), revenue stats (~300 ms) and a recent-orders table (~2 s). Make the page show something immediately and fill in each part as soon as its data is ready.

**Looks for:** parallel fetching (no waterfalls), each slow piece in its own async Server Component inside `<Suspense>` with a skeleton fallback, `loading.tsx` for the whole segment, not making the entire page wait for the slowest query.

```tsx
// app/dashboard/page.tsx
import { Suspense } from 'react';
import { getUser, getStats, getRecentOrders } from '@/lib/data';

export default async function Dashboard() {
  const user = await getUser(); // fast; needed for the header
  return (
    <main>
      <h1>Welcome back, {user.name}</h1>
      <Suspense fallback={<StatsSkeleton />}>
        <Stats userId={user.id} />
      </Suspense>
      <Suspense fallback={<TableSkeleton rows={8} />}>
        <RecentOrders userId={user.id} />
      </Suspense>
    </main>
  );
}

async function Stats({ userId }: { userId: string }) {
  const stats = await getStats(userId);
  return (
    <dl className="stats">
      <div>
        <dt>Revenue</dt>
        <dd>${stats.revenue.toLocaleString()}</dd>
      </div>
      <div>
        <dt>Orders</dt>
        <dd>{stats.orders}</dd>
      </div>
    </dl>
  );
}

async function RecentOrders({ userId }: { userId: string }) {
  const orders = await getRecentOrders(userId);
  return (
    <table>
      <caption>Recent orders</caption>
      <thead>
        <tr>
          <th scope="col">Order</th>
          <th scope="col">Total</th>
        </tr>
      </thead>
      <tbody>
        {orders.map((o) => (
          <tr key={o.id}>
            <td>{o.id}</td>
            <td>${o.total}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
```

Both Suspense children start fetching during the same render, so the 300 ms and 2 s requests run in parallel. When one component needs several independent queries, start them together: `const [a, b] = await Promise.all([getA(), getB()])`.

**Follow-ups:** what the HTML stream looks like (shell first, then `<template>` chunks swapped in); effect on TTFB/LCP; SEO with streamed content; Partial Prerendering making the header static; where `loading.tsx` fits vs component-level Suspense.

---

## Q4: Interactive Islands in a Server Page ⭐

**Prompt:** A product page is a Server Component. Add a quantity picker and "Add to cart" button, and a "Recently viewed" panel that reads `localStorage`. Keep as little JavaScript on the client as possible.

**Looks for:** pushing `'use client'` down to the leaves, passing serializable props, a Server Action for the mutation, avoiding hydration mismatches for browser-only data (`useEffect` or `useSyncExternalStore` with a server snapshot), not marking the whole page as a client component.

```tsx
// app/products/[slug]/page.tsx (Server Component)
export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const product = await getProduct((await params).slug);
  return (
    <>
      <ProductDetails product={product} /> {/* server: zero JS */}
      <AddToCart productId={product.id} max={product.stock} /> {/* client island */}
      <RecentlyViewed current={product.slug} /> {/* client island */}
    </>
  );
}
```

```tsx
// add-to-cart.tsx
'use client';
import { useState, useTransition } from 'react';
import { addToCart } from './actions'; // 'use server'

export function AddToCart({ productId, max }: { productId: string; max: number }) {
  const [qty, setQty] = useState(1);
  const [pending, start] = useTransition();
  return (
    <div>
      <label htmlFor="qty">Quantity</label>
      <input
        id="qty"
        type="number"
        min={1}
        max={max}
        value={qty}
        onChange={(e) => setQty(Math.min(max, Math.max(1, Number(e.target.value))))}
      />
      <button
        type="button"
        disabled={pending || max === 0}
        onClick={() => start(() => addToCart(productId, qty))}
      >
        {max === 0 ? 'Out of stock' : pending ? 'Adding…' : 'Add to cart'}
      </button>
    </div>
  );
}
```

```tsx
// recently-viewed.tsx
'use client';
import { useEffect, useState } from 'react';

export function RecentlyViewed({ current }: { current: string }) {
  const [items, setItems] = useState<string[]>([]); // same on server and first client render
  useEffect(() => {
    const prev: string[] = JSON.parse(localStorage.getItem('recent') ?? '[]');
    setItems(prev.filter((s) => s !== current));
    localStorage.setItem(
      'recent',
      JSON.stringify([current, ...prev.filter((s) => s !== current)].slice(0, 5)),
    );
  }, [current]);
  if (!items.length) return null;
  return (
    <aside>
      <h2>Recently viewed</h2>
      <ul>
        {items.map((s) => (
          <li key={s}>
            <a href={`/products/${s}`}>{s}</a>
          </li>
        ))}
      </ul>
    </aside>
  );
}
```

**Follow-ups:** why reading `localStorage` during render causes a hydration mismatch; passing a Server Component as `children` into a client wrapper; `server-only` package to stop secrets leaking into client bundles; measuring the client bundle per route.

---

## Q5: Search Page with State in the URL ⭐⭐

**Prompt:** Build `/search?q=…&page=…`: results rendered on the server, a search input that updates the URL as you type (debounced) without full reloads, shareable/bookmarkable URLs, and working back/forward.

**Looks for:** `searchParams` (async) read in the Server Component, a small client input using `useRouter`/`usePathname`/`useSearchParams`, `router.replace` (don't spam history), debounce, `useTransition` for pending UI, Suspense keyed by the query.

```tsx
// app/search/page.tsx
import { Suspense } from 'react';
import { SearchBox } from './search-box';

type Props = { searchParams: Promise<{ q?: string; page?: string }> };

export default async function SearchPage({ searchParams }: Props) {
  const { q = '', page = '1' } = await searchParams;
  return (
    <main>
      <SearchBox />
      <Suspense key={q + page} fallback={<p>Searching…</p>}>
        <Results q={q} page={Number(page) || 1} />
      </Suspense>
    </main>
  );
}

async function Results({ q, page }: { q: string; page: number }) {
  if (!q) return <p>Type to search.</p>;
  const { items, total } = await search(q, page);
  return (
    <>
      <p aria-live="polite">
        {total} results for “{q}”
      </p>
      <ul>
        {items.map((i) => (
          <li key={i.id}>{i.title}</li>
        ))}
      </ul>
    </>
  );
}
```

```tsx
// app/search/search-box.tsx
'use client';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useState, useTransition } from 'react';

export function SearchBox() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [value, setValue] = useState(params.get('q') ?? '');
  const [pending, start] = useTransition();

  // Keep the input in sync with back/forward navigation.
  useEffect(() => setValue(params.get('q') ?? ''), [params]);

  useEffect(() => {
    if (value === (params.get('q') ?? '')) return;
    const t = setTimeout(() => {
      const next = new URLSearchParams(params);
      if (value) next.set('q', value);
      else next.delete('q');
      next.delete('page'); // a new query starts at page 1
      start(() => router.replace(`${pathname}?${next}`, { scroll: false }));
    }, 300);
    return () => clearTimeout(t);
  }, [value, params, pathname, router]);

  return (
    <search>
      <label htmlFor="q">Search</label>
      <input id="q" type="search" value={value} onChange={(e) => setValue(e.target.value)} />
      {pending && <span aria-hidden>…</span>}
    </search>
  );
}
```

**Follow-ups:** `useSearchParams` in a client component needs a Suspense boundary for static rendering; `replace` vs `push`; pagination links as plain `<Link href="?q=…&page=2">`; caching popular queries; a `<form action="/search">` fallback without JS.

---

## Q6: Protecting Authenticated Routes ⭐⭐⭐

**Prompt:** `/account/*` must only be visible to signed-in users and `/admin/*` only to admins. Redirect guests to `/login?next=…`. Explain where each check lives and why.

**Looks for:** layered checks: an optimistic redirect in middleware/proxy (cheap cookie check, no DB), the **authoritative** check in a data-access layer used by pages, Server Actions and Route Handlers; never trusting client components or layouts alone; `server-only`.

```ts
// proxy.ts (middleware.ts before Next.js 16)
import { NextResponse, type NextRequest } from 'next/server';

export function proxy(req: NextRequest) {
  const hasSession = req.cookies.has('session');
  if (!hasSession) {
    const url = new URL('/login', req.url);
    url.searchParams.set('next', req.nextUrl.pathname + req.nextUrl.search);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = { matcher: ['/account/:path*', '/admin/:path*'] };
```

```ts
// lib/dal.ts: the real check, used wherever data is read or changed
import 'server-only';
import { cache } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { verifySession } from './session';

export const requireUser = cache(async () => {
  const token = (await cookies()).get('session')?.value;
  const session = token ? await verifySession(token) : null; // signature + expiry + revocation
  if (!session) redirect('/login');
  return session;
});

export async function requireAdmin() {
  const user = await requireUser();
  if (user.role !== 'admin') redirect('/403');
  return user;
}
```

```tsx
// app/admin/users/page.tsx
export default async function AdminUsers() {
  await requireAdmin();
  const users = await db.user.findMany();
  return <UsersTable users={users} />;
}
// …and every admin Server Action starts with `await requireAdmin()` too.
```

**Follow-ups:** why a check only in `layout.tsx` is insufficient (layouts don't re-render on client navigation, and Server Actions/Route Handlers bypass them); the 2025 middleware-bypass vulnerability as a lesson in defense in depth; httpOnly + SameSite cookies; returning DTOs instead of raw DB rows.

---

## Q7: Route Handler API with Caching ⭐⭐

**Prompt:** Expose `GET /api/products?category=…&limit=…` returning JSON for a mobile app. Validate input, cache responses at the CDN for 60 s, and add `POST /api/products` (admin only) that creates a product and invalidates the cached list.

**Looks for:** `route.ts` with named method exports, `NextRequest` search params, input validation with 400 errors, `Cache-Control` headers (`s-maxage`, `stale-while-revalidate`), tagged data fetching, `revalidateTag` after the write, auth in the handler.

```ts
// app/api/products/route.ts
import { NextResponse, type NextRequest } from 'next/server';
import { revalidateTag, unstable_cache } from 'next/cache';
import { z } from 'zod';

const Query = z.object({
  category: z.string().max(50).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const listProducts = unstable_cache(
  (category: string | undefined, limit: number) =>
    db.product.findMany({ where: { category }, take: limit }),
  ['products'],
  { tags: ['products'], revalidate: 60 },
);

export async function GET(req: NextRequest) {
  const parsed = Query.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const products = await listProducts(parsed.data.category, parsed.data.limit);
  return NextResponse.json(products, {
    headers: { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300' },
  });
}

export async function POST(req: NextRequest) {
  const user = await getUserFromRequest(req);
  if (user?.role !== 'admin') return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  const body = await req.json().catch(() => null);
  const parsed = ProductInput.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const product = await db.product.create({ data: parsed.data });
  revalidateTag('products'); // Next.js 16: revalidateTag('products', 'max')
  return NextResponse.json(product, {
    status: 201,
    headers: { Location: `/api/products/${product.id}` },
  });
}
```

**Follow-ups:** `unstable_cache` vs the newer `'use cache'` + `cacheTag`; CORS headers and `OPTIONS` for third-party callers; rate limiting; when a Server Action is better than a Route Handler (same-app mutations) and when it isn't (public/mobile APIs, webhooks).

---

## Q8: Error, Not-Found and Retry UI ⭐

**Prompt:** For `/orders/[id]`: unknown orders show a friendly 404 inside the app layout, unexpected failures show an error panel with "Try again", and a crash in the root layout still shows something.

**Looks for:** `notFound()` + `not-found.tsx`, `error.tsx` as a Client Component with `reset`, knowing `error.tsx` doesn't catch its own segment's layout errors, `global-error.tsx` (must render `<html>`/`<body>`), not leaking server error messages (use `digest`).

```tsx
// app/orders/[id]/page.tsx
export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const order = await getOrder((await params).id);
  if (!order) notFound();
  return <OrderDetails order={order} />;
}

// app/orders/[id]/not-found.tsx
import Link from 'next/link';
export default function OrderNotFound() {
  return (
    <section>
      <h1>Order not found</h1>
      <p>It may have been deleted, or the link is wrong.</p>
      <Link href="/orders">Back to your orders</Link>
    </section>
  );
}

// app/orders/[id]/error.tsx
('use client');
import { useEffect } from 'react';

export default function OrderError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    reportError(error);
  }, [error]); // send to your error tracker
  return (
    <section role="alert">
      <h1>We couldn't load this order</h1>
      <p>Reference: {error.digest}</p>
      <button type="button" onClick={() => reset()}>
        Try again
      </button>
    </section>
  );
}

// app/global-error.tsx: replaces the root layout when it fails
('use client');
export default function GlobalError({ reset }: { reset: () => void }) {
  return (
    <html lang="en">
      <body>
        <h1>Something went wrong</h1>
        <button type="button" onClick={() => reset()}>
          Reload
        </button>
      </body>
    </html>
  );
}
```

**Follow-ups:** in production, server error messages are replaced by a generic message + `digest` (why); `reset` re-renders the segment, but for server data you may also need `router.refresh()`; expected errors (validation) should be return values, not throws.

---

## Q9: Photo Modal with Parallel and Intercepting Routes ⭐⭐⭐

**Prompt:** A photo grid at `/photos`. Clicking a photo opens it in a modal over the grid with the URL changing to `/photos/42`; refreshing or sharing that URL shows a full photo page; back closes the modal.

**Looks for:** a `@modal` parallel route slot in the layout, an intercepting route `(.)[id]` inside it, a `default.tsx` returning `null`, `router.back()` to close, focus management in the dialog.

```
app/photos/
  layout.tsx            ← renders {children} and {modal}
  page.tsx              ← the grid
  [id]/page.tsx         ← full page (direct load / refresh)
  @modal/
    default.tsx         ← return null (no modal)
    (.)[id]/page.tsx    ← intercepted: modal over the grid
```

```tsx
// app/photos/layout.tsx
export default function Layout({
  children,
  modal,
}: {
  children: React.ReactNode;
  modal: React.ReactNode;
}) {
  return (
    <>
      {children}
      {modal}
    </>
  );
}

// app/photos/@modal/default.tsx
export default function Default() {
  return null;
}

// app/photos/@modal/(.)[id]/page.tsx
import { Modal } from './modal';
export default async function PhotoModal({ params }: { params: Promise<{ id: string }> }) {
  const photo = await getPhoto((await params).id);
  return (
    <Modal title={photo.title}>
      <img src={photo.url} alt={photo.alt} />
    </Modal>
  );
}

// app/photos/@modal/(.)[id]/modal.tsx
('use client');
import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';

export function Modal({ title, children }: { title: string; children: React.ReactNode }) {
  const router = useRouter();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []); // native focus trap + Esc
  return (
    <dialog ref={ref} aria-label={title} onClose={() => router.back()}>
      {children}
      <button type="button" onClick={() => router.back()}>
        Close
      </button>
    </dialog>
  );
}
```

Grid links are plain `<Link href={`/photos/${p.id}`}>`: on soft navigation the intercepting route renders in the `@modal` slot; on a hard load `[id]/page.tsx` renders.

**Follow-ups:** why `default.tsx` is required (unmatched slots on hard navigation 404 otherwise); intercepting conventions `(.)`, `(..)`, `(...)`; restoring focus to the clicked thumbnail; the same pattern for login modals and cart drawers.

---

## Q10: Debug a Slow Next.js Page ⭐⭐⭐

**Prompt:** The `/blog/[slug]` page has slow TTFB, a poor LCP, and ships 450 KB of JavaScript. Here is the code. Find the problems and fix them.

```tsx
'use client';
import { useEffect, useState } from 'react';
import { marked } from 'marked';
import moment from 'moment';

export default function Post({ params }) {
  const [post, setPost] = useState(null);
  const [author, setAuthor] = useState(null);
  const [related, setRelated] = useState([]);
  useEffect(() => {
    fetch(`/api/posts/${params.slug}`)
      .then((r) => r.json())
      .then(async (p) => {
        setPost(p);
        setAuthor(await fetch(`/api/authors/${p.authorId}`).then((r) => r.json()));
        setRelated(await fetch(`/api/related/${p.id}`).then((r) => r.json()));
      });
  }, [params.slug]);
  if (!post) return <p>Loading…</p>;
  return (
    <article>
      <img src={post.cover} />
      <h1>{post.title}</h1>
      <p>
        {author?.name} · {moment(post.date).fromNow()}
      </p>
      <div dangerouslySetInnerHTML={{ __html: marked(post.body) }} />
      <Related items={related} />
    </article>
  );
}
```

**Looks for:** naming each cause: (1) the whole page is a Client Component, so the server sends an empty shell and content appears only after JS downloads and fetches run (bad LCP, bad SEO); (2) a **waterfall**: post → author → related run sequentially, from the browser; (3) `marked` and `moment` ship to the client; (4) un-optimized cover image with no dimensions (LCP + CLS); (5) unsanitized HTML (XSS) if posts aren't fully trusted; (6) relative dates differ between server and client (hydration risk).

```tsx
// app/blog/[slug]/page.tsx (Server Component)
import { Suspense } from 'react';
import Image from 'next/image';
import { notFound } from 'next/navigation';
import { renderMarkdown } from '@/lib/markdown'; // marked + sanitize, server-only

export const revalidate = 3600;

export default async function Post({ params }: { params: Promise<{ slug: string }> }) {
  const post = await getPost((await params).slug); // direct DB/API call, cached
  if (!post) notFound();
  const [author, html] = await Promise.all([getAuthor(post.authorId), renderMarkdown(post.body)]);

  return (
    <article>
      <Image
        src={post.cover}
        alt=""
        width={1200}
        height={630}
        priority
        sizes="(max-width: 768px) 100vw, 768px"
      />
      <h1>{post.title}</h1>
      <p>
        {author.name} ·{' '}
        <time dateTime={post.date}>
          {new Date(post.date).toLocaleDateString('en-GB', { dateStyle: 'medium' })}
        </time>
      </p>
      <div dangerouslySetInnerHTML={{ __html: html }} />
      <Suspense fallback={<RelatedSkeleton />}>
        <Related postId={post.id} /> {/* async Server Component, streams in */}
      </Suspense>
    </article>
  );
}
```

Result: HTML with the article arrives in the first response (fast LCP, crawlable), no markdown/date libraries on the client, author and markdown in parallel, related posts streamed, and the page itself cached and regenerated hourly.

**Follow-ups:** measuring with the bundle analyzer and Lighthouse/Web Vitals; `generateStaticParams` for popular posts; when a relative "3 days ago" is wanted, render it in a tiny client component after mount; caching `getPost` with `cache()` so `generateMetadata` reuses it.

---

## Interview-Day Tips (Next.js)

1. **Start from the data:** where does it come from, how fresh must it be, is it per-user? That decides static vs dynamic vs ISR.
2. **Default to Server Components**; add `'use client'` at the smallest interactive leaf.
3. **Hunt waterfalls:** start independent requests together, stream slow parts with Suspense.
4. **Auth in layers:** middleware/proxy for fast redirects, the real check where data is read and mutated.
5. **Say the version** and its caching defaults out loud; they changed between 13, 14, 15 and 16.
6. **Mutations:** Server Actions + validation + `revalidatePath`/`revalidateTag`; treat actions as public endpoints.
7. **Performance vocabulary:** TTFB, LCP, CLS, INP; `next/image`, `next/font`, bundle size, streaming, PPR.
