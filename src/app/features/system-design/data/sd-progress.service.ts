import { computed, Injectable } from '@angular/core';
import { persistedSignal } from '../../../core/persisted-signal';

export interface SdQuestionProgress {
  /** ISO date the question was marked practiced. */
  practicedAt?: string;
  /** Flagged to come back to. */
  revisit?: boolean;
}

/** Per-question practice progress for System Design, keyed by question id (e.g. `uber-02`). */
@Injectable({ providedIn: 'root' })
export class SdProgressService {
  private readonly progress = persistedSignal<Record<string, SdQuestionProgress>>(
    'sd.progress',
    {},
  );

  readonly practicedCount = computed(
    () => Object.values(this.progress()).filter((p) => p.practicedAt).length,
  );

  isPracticed(id: string): boolean {
    return !!this.progress()[id]?.practicedAt;
  }

  isRevisit(id: string): boolean {
    return !!this.progress()[id]?.revisit;
  }

  togglePracticed(id: string): void {
    this.update(id, (p) => ({
      ...p,
      practicedAt: p.practicedAt ? undefined : new Date().toISOString(),
    }));
  }

  toggleRevisit(id: string): void {
    this.update(id, (p) => ({ ...p, revisit: !p.revisit || undefined }));
  }

  private update(id: string, fn: (p: SdQuestionProgress) => SdQuestionProgress): void {
    this.progress.update((all) => {
      const next = fn(all[id] ?? {});
      const copy = { ...all };
      if (next.practicedAt || next.revisit) copy[id] = next;
      else delete copy[id];
      return copy;
    });
  }
}
