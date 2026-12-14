import { Injectable } from '@angular/core';
import { LldIndex, LldProblem } from './lld.models';

const BASE_URL = 'data/lld';

/** Loads the problem index once and each problem's tutorials on demand, cached per session. */
@Injectable({ providedIn: 'root' })
export class LldDataService {
  private index_: Promise<LldIndex> | null = null;
  private readonly problems = new Map<string, Promise<LldProblem>>();

  index(): Promise<LldIndex> {
    if (!this.index_) {
      this.index_ = getJson<LldIndex>(`${BASE_URL}/index.json`);
      this.index_.catch(() => (this.index_ = null));
    }
    return this.index_;
  }

  problem(id: string): Promise<LldProblem> {
    let pending = this.problems.get(id);
    if (!pending) {
      pending = getJson<LldProblem>(`${BASE_URL}/p/${encodeURIComponent(id)}.json`);
      pending.catch(() => this.problems.delete(id));
      this.problems.set(id, pending);
    }
    return pending;
  }
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}
