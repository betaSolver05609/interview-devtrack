import { Component, computed, inject, Injectable, resource, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LldDataService } from '../data/lld-data.service';
import { LldProgressService, problemProgressId } from '../data/lld-progress.service';
import { LldProblemMeta } from '../data/lld.models';

/** List filters, kept in a root service so they survive opening a problem and coming back. */
@Injectable({ providedIn: 'root' })
export class LldListFilters {
  readonly search = signal('');
  readonly kind = signal<'' | 'design' | 'dsa'>('');
  readonly topOnly = signal(false);
  readonly hidePracticed = signal(false);

  reset(): void {
    this.search.set('');
    this.kind.set('');
    this.topOnly.set(false);
    this.hidePracticed.set(false);
  }
}

@Component({
  selector: 'app-lld-problem-list',
  imports: [RouterLink],
  templateUrl: './lld-problem-list.html',
  styleUrl: './lld-problem-list.scss',
})
export class LldProblemList {
  private readonly data = inject(LldDataService);
  protected readonly progress = inject(LldProgressService);
  protected readonly f = inject(LldListFilters);
  protected readonly progressId = problemProgressId;

  protected readonly index = resource({ loader: () => this.data.index() });
  protected readonly all = computed(() => this.index.value()?.problems ?? []);

  protected readonly filtered = computed(() => {
    const term = this.f.search().trim().toLowerCase();
    const kind = this.f.kind();
    const top = this.f.topOnly();
    const hide = this.f.hidePracticed();
    return this.all().filter(
      (p) =>
        (!kind || p.kind === kind) &&
        (!top || p.top) &&
        (!hide || !this.progress.isPracticed(problemProgressId(p.id))) &&
        (!term || matches(p, term)),
    );
  });

  protected readonly practiced = computed(() =>
    this.progress.countOf(this.all().map((p) => problemProgressId(p.id))),
  );
  protected readonly counts = computed(() => ({
    design: this.all().filter((p) => p.kind === 'design').length,
    dsa: this.all().filter((p) => p.kind === 'dsa').length,
    top: this.all().filter((p) => p.top).length,
  }));
}

function matches(p: LldProblemMeta, term: string): boolean {
  return (
    String(p.number) === term ||
    p.title.toLowerCase().includes(term) ||
    (p.summary ?? '').toLowerCase().includes(term)
  );
}
