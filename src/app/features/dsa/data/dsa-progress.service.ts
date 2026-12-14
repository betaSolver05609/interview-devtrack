import { computed, Injectable } from '@angular/core';
import { persistedSignal } from '../../../core/persisted-signal';

export interface QuestionProgress {
  /** ISO date the question was marked solved. */
  solvedAt?: string;
  /** Flagged to come back to. */
  revisit?: boolean;
}

/**
 * Per-question progress keyed by LeetCode slug, shared by every DSA view:
 * solving a question under one company marks it solved everywhere.
 */
@Injectable({ providedIn: 'root' })
export class DsaProgressService {
  private readonly progress = persistedSignal<Record<string, QuestionProgress>>('dsa.progress', {});
  private readonly starred = persistedSignal<string[]>('dsa.starredCompanies', []);

  readonly starredCompanies = computed(() => new Set(this.starred()));
  readonly solvedCount = computed(
    () => Object.values(this.progress()).filter((p) => p.solvedAt).length,
  );

  isSolved(slug: string): boolean {
    return !!this.progress()[slug]?.solvedAt;
  }

  isRevisit(slug: string): boolean {
    return !!this.progress()[slug]?.revisit;
  }

  toggleSolved(slug: string): void {
    this.update(slug, (p) => ({
      ...p,
      solvedAt: p.solvedAt ? undefined : new Date().toISOString(),
    }));
  }

  toggleRevisit(slug: string): void {
    this.update(slug, (p) => ({ ...p, revisit: !p.revisit || undefined }));
  }

  isStarred(companySlug: string): boolean {
    return this.starredCompanies().has(companySlug);
  }

  toggleStar(companySlug: string): void {
    this.starred.update((list) =>
      list.includes(companySlug) ? list.filter((s) => s !== companySlug) : [...list, companySlug],
    );
  }

  private update(slug: string, fn: (p: QuestionProgress) => QuestionProgress): void {
    this.progress.update((all) => {
      const next = fn(all[slug] ?? {});
      const copy = { ...all };
      if (next.solvedAt || next.revisit) copy[slug] = next;
      else delete copy[slug];
      return copy;
    });
  }
}
