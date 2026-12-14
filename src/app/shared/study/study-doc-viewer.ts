import {
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  resource,
  signal,
  ViewEncapsulation,
} from '@angular/core';
import { Router } from '@angular/router';
import { handleProseClick } from './prose-links';
import { SafeHtmlPipe } from './safe-html.pipe';
import { StudyDocService } from './study-doc.service';
import { StudyProgress } from './study-progress';
import { StudyQuestionBlock, StudySection } from './study.models';

/**
 * Renders one study document (refresher or question bank): prose, and question cards with
 * hidden answers and a practiced checkbox. `src` comes from route data; progress comes from
 * the `StudyProgress` the section provides.
 */
@Component({
  selector: 'app-study-doc-viewer',
  imports: [SafeHtmlPipe],
  templateUrl: './study-doc-viewer.html',
  styleUrl: './study-doc-viewer.scss',
  // Styles target HTML rendered from Markdown, so they can't be encapsulated. All are `st-` prefixed.
  encapsulation: ViewEncapsulation.None,
  host: { '(click)': 'onLinkClick($event)' },
})
export class StudyDocViewer {
  private readonly docs = inject(StudyDocService);
  private readonly router = inject(Router);
  protected readonly progress = inject(StudyProgress);

  /** URL of the document JSON, e.g. `data/lld/lld-refresher.json`. */
  readonly src = input.required<string>();

  protected readonly doc = resource({
    params: () => this.src(),
    loader: ({ params }) => this.docs.doc(params),
  });

  private readonly questions = computed(() =>
    (this.doc.value()?.sections ?? []).flatMap((s) => questionsOf(s)),
  );
  protected readonly questionIds = computed(() => this.questions().map((q) => q.id));
  /** Questions that have a model answer or hint to reveal. */
  private readonly answerableIds = computed(() =>
    this.questions()
      .filter((q) => q.answerHtml)
      .map((q) => q.id),
  );

  protected readonly practicedHere = computed(() => this.progress.countOf(this.questionIds()));

  /** Question ids whose answer is showing. Resets when the document changes. */
  protected readonly revealed = linkedSignal<string, ReadonlySet<string>>({
    source: this.src,
    computation: () => new Set(),
  });
  protected readonly hidePracticed = signal(false);

  protected readonly allRevealed = computed(() => {
    const ids = this.answerableIds();
    return ids.length > 0 && ids.every((id) => this.revealed().has(id));
  });

  protected isQuestion(block: { t: string }): block is StudyQuestionBlock {
    return block.t === 'q';
  }

  protected toggleAnswer(id: string): void {
    this.revealed.update((set) => {
      const next = new Set(set);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  protected toggleAll(): void {
    this.revealed.set(this.allRevealed() ? new Set() : new Set(this.answerableIds()));
  }

  protected stars(n: number): string {
    return '★'.repeat(n);
  }

  protected onLinkClick(event: MouseEvent): void {
    handleProseClick(event, this.router);
  }
}

function questionsOf(section: StudySection): StudyQuestionBlock[] {
  return section.blocks.filter((b): b is StudyQuestionBlock => b.t === 'q');
}
