import { Injectable } from '@angular/core';
import { StudyProgress } from '../../../shared/study/study-progress';

/** One document of a track or area (written by scripts/build-frontend-data.mjs). */
export interface FeDocRef {
  kind: string;
  label: string;
  icon: string;
  doc: string;
  sections: number;
  questions: number;
}

/** A tab (HTML … Angular) or an Advanced Frontend area. */
export interface FeGroup {
  id: string;
  title: string;
  icon: string;
  docs: FeDocRef[];
}

export interface FeIndex {
  tracks: FeGroup[];
  advanced: FeGroup[];
}

export const feDocUrl = (doc: string) => `data/frontend/${doc}.json`;

/** Loads data/frontend/index.json once per session. */
@Injectable({ providedIn: 'root' })
export class FeDataService {
  private index_: Promise<FeIndex> | null = null;

  index(): Promise<FeIndex> {
    if (!this.index_) {
      this.index_ = fetch('data/frontend/index.json').then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<FeIndex>;
      });
      this.index_.catch(() => (this.index_ = null));
    }
    return this.index_;
  }
}

/**
 * Practiced questions across the Frontend section. Provided to the shared study viewer as
 * `StudyProgress` in the frontend routes.
 */
@Injectable({ providedIn: 'root' })
export class FeProgressService extends StudyProgress {
  constructor() {
    super('frontend.progress');
  }
}
