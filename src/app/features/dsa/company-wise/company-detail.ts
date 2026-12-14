import { DecimalPipe, PercentPipe } from '@angular/common';
import { Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { CompanyWiseDataService } from '../data/company-wise-data.service';
import { DsaProgressService } from '../data/dsa-progress.service';
import { CompanyQuestion, DIFFICULTIES, Difficulty, PeriodKey } from '../data/dsa.models';

type StatusFilter = 'all' | 'unsolved' | 'solved' | 'revisit';
type SortKey = 'frequency' | 'title' | 'difficulty' | 'acceptance';

const DIFFICULTY_RANK: Record<Difficulty, number> = { Easy: 0, Medium: 1, Hard: 2 };
const DEFAULT_PERIOD: PeriodKey = 'all';

@Component({
  selector: 'app-company-detail',
  imports: [FormsModule, RouterLink, DecimalPipe, PercentPipe],
  templateUrl: './company-detail.html',
  styleUrl: './company-detail.scss',
})
export class CompanyDetail {
  protected readonly dataService = inject(CompanyWiseDataService);
  protected readonly progress = inject(DsaProgressService);
  private readonly router = inject(Router);

  /** Route param `:slug`. */
  readonly slug = input.required<string>();
  /** Query param `?period=`; kept in the URL so back/forward and links keep the tab. */
  readonly periodParam = input<string | undefined>(undefined, { alias: 'period' });

  protected readonly difficulties = DIFFICULTIES;

  protected readonly search = signal('');
  protected readonly difficulty = signal<Difficulty | ''>('');
  protected readonly topic = signal('');
  protected readonly status = signal<StatusFilter>('all');
  protected readonly sortKey = signal<SortKey>('frequency');
  protected readonly sortDesc = signal(true);

  protected readonly company = computed(() =>
    this.dataService.data() ? this.dataService.company(this.slug()) : undefined,
  );

  protected readonly periods = computed(() => {
    const company = this.company();
    return (this.dataService.data()?.periods ?? []).map((p) => ({
      ...p,
      count: company?.periods[p.key]?.length ?? 0,
    }));
  });

  protected readonly period = computed<PeriodKey>(() => {
    const requested = this.periodParam() as PeriodKey | undefined;
    const company = this.company();
    if (requested && company?.periods[requested]) return requested;
    if (company?.periods[DEFAULT_PERIOD]) return DEFAULT_PERIOD;
    return this.periods().find((p) => p.count > 0)?.key ?? DEFAULT_PERIOD;
  });

  private readonly periodQuestions = computed<CompanyQuestion[]>(
    () => this.company()?.periods[this.period()] ?? [],
  );

  /** Topics in the current period, most common first. */
  protected readonly topicOptions = computed(() => {
    const counts = new Map<string, number>();
    for (const { question } of this.periodQuestions()) {
      for (const t of question.topics) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name, count]) => ({ name, count }));
  });

  protected readonly stats = computed(() => {
    const byDifficulty = Object.fromEntries(
      DIFFICULTIES.map((d) => [d, { total: 0, solved: 0 }]),
    ) as Record<Difficulty, { total: number; solved: number }>;
    let solved = 0;
    for (const { question } of this.periodQuestions()) {
      const isSolved = this.progress.isSolved(question.slug);
      byDifficulty[question.difficulty].total++;
      if (isSolved) {
        byDifficulty[question.difficulty].solved++;
        solved++;
      }
    }
    const total = this.periodQuestions().length;
    return { total, solved, percent: total ? Math.round((solved / total) * 100) : 0, byDifficulty };
  });

  protected readonly rows = computed(() => {
    const term = this.search().trim().toLowerCase();
    const difficulty = this.difficulty();
    const topic = this.topic();
    const status = this.status();

    const filtered = this.periodQuestions().filter(({ question: q }) => {
      if (term && !q.title.toLowerCase().includes(term)) return false;
      if (difficulty && q.difficulty !== difficulty) return false;
      if (topic && !q.topics.includes(topic)) return false;
      if (status === 'solved' && !this.progress.isSolved(q.slug)) return false;
      if (status === 'unsolved' && this.progress.isSolved(q.slug)) return false;
      if (status === 'revisit' && !this.progress.isRevisit(q.slug)) return false;
      return true;
    });

    const dir = this.sortDesc() ? -1 : 1;
    const compare: Record<SortKey, (a: CompanyQuestion, b: CompanyQuestion) => number> = {
      frequency: (a, b) => a.frequency - b.frequency,
      title: (a, b) => a.question.title.localeCompare(b.question.title),
      difficulty: (a, b) =>
        DIFFICULTY_RANK[a.question.difficulty] - DIFFICULTY_RANK[b.question.difficulty],
      acceptance: (a, b) => (a.question.acceptance ?? -1) - (b.question.acceptance ?? -1),
    };
    const key = this.sortKey();
    return [...filtered].sort((a, b) => dir * compare[key](a, b) || b.frequency - a.frequency);
  });

  protected readonly hasFilters = computed(
    () => !!(this.search() || this.difficulty() || this.topic() || this.status() !== 'all'),
  );

  constructor() {
    this.dataService.load();
  }

  protected selectPeriod(key: PeriodKey): void {
    this.topic.set('');
    void this.router.navigate([], {
      queryParams: { period: key === DEFAULT_PERIOD ? null : key },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  protected sortBy(key: SortKey): void {
    if (this.sortKey() === key) {
      this.sortDesc.update((d) => !d);
    } else {
      this.sortKey.set(key);
      // Numbers read best high→low, text A→Z.
      this.sortDesc.set(key === 'frequency' || key === 'acceptance');
    }
  }

  protected ariaSort(key: SortKey): 'ascending' | 'descending' | 'none' {
    if (this.sortKey() !== key) return 'none';
    return this.sortDesc() ? 'descending' : 'ascending';
  }

  protected clearFilters(): void {
    this.search.set('');
    this.difficulty.set('');
    this.topic.set('');
    this.status.set('all');
  }
}
