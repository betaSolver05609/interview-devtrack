import { Injectable } from '@angular/core';
import { StudyProgress } from '../../../shared/study/study-progress';

/**
 * Progress for the Topic-wise refresher, which is rendered by the shared study viewer. The
 * refresher is prose only today, so this stays empty unless question cards are added.
 */
@Injectable({ providedIn: 'root' })
export class SdTopicsProgress extends StudyProgress {
  constructor() {
    super('sd.topics.progress');
  }
}
