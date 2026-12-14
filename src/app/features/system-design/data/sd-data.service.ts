import { Injectable, signal } from '@angular/core';
import { SdCompany, SdIndex, SdQuestionDetail } from './sd.models';

const BASE_URL = 'data/system-design';

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

/**
 * The question index loads once (small). Each question's conversation is its own file,
 * fetched when opened and cached for the session.
 */
@Injectable({ providedIn: 'root' })
export class SdDataService {
  readonly index = signal<SdIndex | null>(null);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);

  private readonly questions = new Map<string, Promise<SdQuestionDetail>>();

  loadIndex(): void {
    if (this.index() || this.loading()) return;
    this.loading.set(true);
    this.error.set(null);
    getJson<SdIndex>(`${BASE_URL}/index.json`)
      .then((index) => this.index.set(index))
      .catch((err: unknown) =>
        this.error.set(`Could not load system design questions (${String(err)}).`),
      )
      .finally(() => this.loading.set(false));
  }

  company(slug: string): SdCompany | undefined {
    return this.index()?.companies.find((c) => c.slug === slug);
  }

  question(id: string): Promise<SdQuestionDetail> {
    let pending = this.questions.get(id);
    if (!pending) {
      pending = getJson<SdQuestionDetail>(`${BASE_URL}/q/${encodeURIComponent(id)}.json`);
      // Don't cache failures, so a retry refetches.
      pending.catch(() => this.questions.delete(id));
      this.questions.set(id, pending);
    }
    return pending;
  }
}
