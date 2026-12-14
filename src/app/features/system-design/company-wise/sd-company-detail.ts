import { Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { SdDataService } from '../data/sd-data.service';
import { SdProgressService } from '../data/sd-progress.service';
import { SdLevel, SdQuestionSummary } from '../data/sd.models';

type StatusFilter = 'all' | 'todo' | 'practiced' | 'revisit';

@Component({
  selector: 'app-sd-company-detail',
  imports: [FormsModule, RouterLink],
  templateUrl: './sd-company-detail.html',
  styleUrl: './sd-company-detail.scss',
})
export class SdCompanyDetail {
  protected readonly data = inject(SdDataService);
  protected readonly progress = inject(SdProgressService);

  /** Route param `:company`. */
  readonly company = input.required<string>();

  protected readonly levels: SdLevel[] = ['Easy', 'Medium', 'Hard'];
  protected readonly search = signal('');
  protected readonly level = signal<SdLevel | ''>('');
  protected readonly status = signal<StatusFilter>('all');

  protected readonly entry = computed(() =>
    this.data.index() ? this.data.company(this.company()) : undefined,
  );

  protected readonly stats = computed(() => {
    const qs = this.entry()?.questions ?? [];
    const practiced = qs.filter((q) => this.progress.isPracticed(q.id)).length;
    return {
      total: qs.length,
      practiced,
      percent: qs.length ? Math.round((practiced / qs.length) * 100) : 0,
    };
  });

  /** Filtered questions, grouped by the README's category (in source order). */
  protected readonly groups = computed(() => {
    const term = this.search().trim().toLowerCase();
    const level = this.level();
    const status = this.status();
    const matches = (q: SdQuestionSummary) => {
      if (term) {
        const haystack = [q.title, q.summary, q.description, ...(q.topics ?? [])]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(term)) return false;
      }
      if (level && q.level !== level) return false;
      if (status === 'todo' && this.progress.isPracticed(q.id)) return false;
      if (status === 'practiced' && !this.progress.isPracticed(q.id)) return false;
      if (status === 'revisit' && !this.progress.isRevisit(q.id)) return false;
      return true;
    };

    const groups: { name: string | null; questions: SdQuestionSummary[] }[] = [];
    for (const q of this.entry()?.questions ?? []) {
      if (!matches(q)) continue;
      let group = groups.find((g) => g.name === q.category);
      if (!group) groups.push((group = { name: q.category, questions: [] }));
      group.questions.push(q);
    }
    return groups;
  });

  protected readonly visibleCount = computed(() =>
    this.groups().reduce((n, g) => n + g.questions.length, 0),
  );

  protected readonly hasFilters = computed(
    () => !!(this.search() || this.level() || this.status() !== 'all'),
  );

  constructor() {
    this.data.loadIndex();
  }

  protected clearFilters(): void {
    this.search.set('');
    this.level.set('');
    this.status.set('all');
  }
}
