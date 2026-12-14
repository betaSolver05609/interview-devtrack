import { Injectable } from '@angular/core';
import { CompanySqlData, PracticeSeed } from './db.models';

const BASE_URL = 'data/database';

/** The SQL playground every practice page links to (SQLite in the browser). */
export const PLAYGROUND_URL = 'https://codewithsql.com/playground';

/** Loads the database JSON files on demand and caches them for the session. */
@Injectable({ providedIn: 'root' })
export class DbDataService {
  private readonly cache = new Map<string, Promise<unknown>>();

  companySql(): Promise<CompanySqlData> {
    return this.get<CompanySqlData>('company-sql.json');
  }

  practiceSeed(): Promise<PracticeSeed> {
    return this.get<PracticeSeed>('sql-practice-seed.json');
  }

  private get<T>(file: string): Promise<T> {
    let pending = this.cache.get(file) as Promise<T> | undefined;
    if (!pending) {
      pending = fetch(`${BASE_URL}/${file}`).then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<T>;
      });
      // Don't cache failures, so a retry refetches.
      pending.catch(() => this.cache.delete(file));
      this.cache.set(file, pending);
    }
    return pending;
  }
}
