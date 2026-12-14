import { Injectable } from '@angular/core';
import { StudyProgress } from '../../../shared/study/study-progress';

/**
 * Practiced questions across the Database section (`sql-practice:B1`, `company:<id>`, ...).
 * Provided to the shared study viewer as `StudyProgress` in the database routes.
 */
@Injectable({ providedIn: 'root' })
export class DbProgressService extends StudyProgress {
  constructor() {
    super('db.progress');
  }
}
