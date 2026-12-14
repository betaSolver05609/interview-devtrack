import {
  Component,
  computed,
  inject,
  resource,
  signal,
  ViewEncapsulation,
  WritableSignal,
} from '@angular/core';
import { DbDataService, PLAYGROUND_URL } from '../data/db-data.service';
import { DbProgressService } from '../data/db-progress.service';
import { CompanySqlQuestion } from '../data/db.models';
import { SafeHtmlPipe } from '../../../shared/study/safe-html.pipe';

/** Progress key for a company question (kept apart from document question ids). */
export const companyProgressId = (q: Pick<CompanySqlQuestion, 'id'>) => `company:${q.id}`;

const LEVELS = ['Easy', 'Medium', 'Hard'] as const;

@Component({
  selector: 'app-db-company-sql',
  imports: [SafeHtmlPipe],
  templateUrl: './db-company-sql.html',
  styleUrl: './db-company-sql.scss',
  encapsulation: ViewEncapsulation.None,
})
export class DbCompanySql {
  private readonly data = inject(DbDataService);
  protected readonly progress = inject(DbProgressService);

  protected readonly playgroundUrl = PLAYGROUND_URL;
  protected readonly levels = LEVELS;
  protected readonly progressId = companyProgressId;

  protected readonly source = resource({ loader: () => this.data.companySql() });

  protected readonly company = signal('');
  protected readonly level = signal('');
  protected readonly search = signal('');
  protected readonly hidePracticed = signal(false);

  /** Expanded question ids, and per-question UI state. */
  protected readonly open = signal<ReadonlySet<string>>(new Set());
  protected readonly hintsShown = signal<Readonly<Record<string, number>>>({});
  protected readonly solutionShown = signal<ReadonlySet<string>>(new Set());
  protected readonly setupShown = signal<ReadonlySet<string>>(new Set());
  protected readonly copiedId = signal<string | null>(null);

  protected readonly questions = computed(() => this.source.value()?.questions ?? []);

  protected readonly companies = computed(() =>
    [...new Set(this.questions().map((q) => q.company))].sort((a, b) => a.localeCompare(b)),
  );

  protected readonly filtered = computed(() => {
    const company = this.company();
    const level = this.level();
    const term = this.search().trim().toLowerCase();
    const hide = this.hidePracticed();
    return this.questions().filter(
      (q) =>
        (!company || q.company === company) &&
        (!level || q.level === level) &&
        (!hide || !this.progress.isPracticed(companyProgressId(q))) &&
        (!term || `${q.title} ${q.company} ${q.topics.join(' ')}`.toLowerCase().includes(term)),
    );
  });

  protected readonly practicedTotal = computed(() =>
    this.progress.countOf(this.questions().map(companyProgressId)),
  );

  protected toggleIn(set: WritableSignal<ReadonlySet<string>>, id: string): void {
    set.update((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  protected showNextHint(id: string): void {
    this.hintsShown.update((h) => ({ ...h, [id]: (h[id] ?? 0) + 1 }));
  }

  protected clearFilters(): void {
    this.company.set('');
    this.level.set('');
    this.search.set('');
    this.hidePracticed.set(false);
  }

  protected async copy(id: string, text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text.trim());
      this.copiedId.set(id);
      setTimeout(() => this.copiedId.set(null), 2000);
    } catch {
      this.setupShown.update((s) => new Set(s).add(id.replace(/:.*$/, '')));
    }
  }

  protected cell(value: string | number | null): string {
    return value === null ? 'NULL' : String(value);
  }
}
