import { Injectable } from '@angular/core';
import { StudyDoc } from './study.models';

/** Fetches study documents by URL and caches them for the session. */
@Injectable({ providedIn: 'root' })
export class StudyDocService {
  private readonly cache = new Map<string, Promise<StudyDoc>>();

  doc(src: string): Promise<StudyDoc> {
    let pending = this.cache.get(src);
    if (!pending) {
      pending = fetch(src).then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<StudyDoc>;
      });
      // Don't cache failures, so a retry refetches.
      pending.catch(() => this.cache.delete(src));
      this.cache.set(src, pending);
    }
    return pending;
  }
}
