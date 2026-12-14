import { Injectable } from '@angular/core';
import { persistedSignal } from '../../../core/persisted-signal';
import { StudyProgress } from '../../../shared/study/study-progress';

/** Progress key of a problem (kept apart from document question ids). */
export const problemProgressId = (id: string) => `problem:${id}`;

/** Practiced LLD questions and problems, plus the preferred tutorial language. */
@Injectable({ providedIn: 'root' })
export class LldProgressService extends StudyProgress {
  /** `Python` or `Java`: which tutorial opens first. */
  readonly language = persistedSignal<string>('lld.language', 'Python');

  constructor() {
    super('lld.progress');
  }
}
