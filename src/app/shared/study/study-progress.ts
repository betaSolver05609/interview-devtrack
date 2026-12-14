import { computed, Signal, WritableSignal } from '@angular/core';
import { persistedSignal } from '../../core/persisted-signal';

/**
 * Practiced questions of one section, keyed by question id, with the ISO date they were
 * marked. Each section subclasses it with its own storage key and provides it to the
 * shared viewer as `StudyProgress` in its routes.
 */
export abstract class StudyProgress {
  private readonly progress: WritableSignal<Record<string, string>>;
  readonly practicedCount: Signal<number>;

  /** Must be constructed in an injection context (services are). */
  protected constructor(storageKey: string) {
    this.progress = persistedSignal<Record<string, string>>(storageKey, {});
    this.practicedCount = computed(() => Object.keys(this.progress()).length);
  }

  isPracticed(id: string): boolean {
    return id in this.progress();
  }

  /** How many of the given ids are practiced. */
  countOf(ids: readonly string[]): number {
    const all = this.progress();
    return ids.filter((id) => id in all).length;
  }

  toggle(id: string): void {
    this.progress.update((all) => {
      const copy = { ...all };
      if (id in copy) delete copy[id];
      else copy[id] = new Date().toISOString();
      return copy;
    });
  }
}
