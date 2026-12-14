import {
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  resource,
  ViewEncapsulation,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { handleProseClick } from '../../../shared/study/prose-links';
import { SafeHtmlPipe } from '../../../shared/study/safe-html.pipe';
import { LldDataService } from '../data/lld-data.service';
import { LldProgressService, problemProgressId } from '../data/lld-progress.service';
import { LldSolution } from '../data/lld.models';

/** One problem with its Python / Java tutorials as tabs. */
@Component({
  selector: 'app-lld-problem',
  imports: [RouterLink, SafeHtmlPipe],
  templateUrl: './lld-problem.html',
  styleUrl: './lld-problem.scss',
  encapsulation: ViewEncapsulation.None,
  host: { '(click)': 'onLinkClick($event)' },
})
export class LldProblem {
  private readonly data = inject(LldDataService);
  private readonly router = inject(Router);
  protected readonly progress = inject(LldProgressService);

  /** Route param. */
  readonly problemId = input.required<string>();

  protected readonly problem = resource({
    params: () => this.problemId(),
    loader: ({ params }) => this.data.problem(params),
  });
  private readonly index = resource({ loader: () => this.data.index() });

  protected readonly progressId = computed(() => problemProgressId(this.problemId()));

  /** Open tutorial tab: the preferred language's first one, until another tab is picked. */
  protected readonly selected = linkedSignal<LldSolution[] | undefined, LldSolution | undefined>({
    source: () => this.problem.value()?.solutions,
    computation: (solutions) =>
      solutions?.find((s) => s.language === this.progress.language()) ?? solutions?.[0],
  });

  protected readonly neighbours = computed(() => {
    const list = this.index.value()?.problems ?? [];
    const i = list.findIndex((p) => p.id === this.problemId());
    return { prev: i > 0 ? list[i - 1] : null, next: i >= 0 ? (list[i + 1] ?? null) : null };
  });

  protected select(solution: LldSolution): void {
    this.selected.set(solution);
    this.progress.language.set(solution.language);
  }

  protected onLinkClick(event: MouseEvent): void {
    handleProseClick(event, this.router);
  }
}
