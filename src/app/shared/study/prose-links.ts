import { Router } from '@angular/router';

/**
 * Click handler for rendered notes (`.st-prose`):
 *  - a code block's Copy button copies that block's code;
 *  - `#anchor` links scroll within the page;
 *  - app paths navigate with the router instead of reloading the page;
 *  - external links open in a new tab.
 * Modified clicks (ctrl/cmd/shift, middle button) keep the browser's default behaviour.
 */
export function handleProseClick(event: MouseEvent, router: Router): void {
  const target = event.target as Element | null;
  const copy = target?.closest?.('.st-copy');
  if (copy) {
    void copyCode(copy);
    return;
  }

  const link = target?.closest?.('.st-prose a[href]');
  if (!link || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const href = link.getAttribute('href') ?? '';
  if (href.startsWith('#')) {
    // In-page anchor (e.g. a table of contents). With <base href="/"> the browser would
    // navigate to "/#…", so scroll to the target here instead.
    event.preventDefault();
    document.getElementById(decodeURIComponent(href.slice(1)))?.scrollIntoView({ block: 'start' });
  } else if (href.startsWith('/') && !href.startsWith('//')) {
    event.preventDefault();
    void router.navigateByUrl(href);
  } else if (/^https?:/i.test(href)) {
    event.preventDefault();
    window.open(href, '_blank', 'noopener');
  }
}

async function copyCode(button: Element): Promise<void> {
  const code = button.closest('.st-codeblock')?.querySelector('code')?.textContent ?? '';
  try {
    await navigator.clipboard.writeText(code);
    button.textContent = 'Copied';
  } catch {
    button.textContent = 'Copy failed';
  }
  setTimeout(() => (button.textContent = 'Copy'), 1500);
}
