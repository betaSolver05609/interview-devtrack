import { effect, signal, WritableSignal } from '@angular/core';

const PREFIX = 'devtrack.';

/**
 * A writable signal whose value is loaded from and saved to localStorage.
 * Must be created in an injection context (e.g. a service field initializer).
 */
export function persistedSignal<T>(key: string, initial: T): WritableSignal<T> {
  const storageKey = PREFIX + key;
  let start = initial;
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw !== null) start = JSON.parse(raw) as T;
  } catch {
    // Corrupt or unavailable storage: fall back to the initial value.
  }
  const state = signal<T>(start);
  effect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(state()));
    } catch {
      // Quota exceeded / private mode: keep working in memory.
    }
  });
  return state;
}
