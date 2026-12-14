import {
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  resource,
  ViewEncapsulation,
} from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { RouterLink } from '@angular/router';
import { persistedSignal } from '../../../core/persisted-signal';
import { SdDataService } from '../data/sd-data.service';
import { SdProgressService } from '../data/sd-progress.service';
import { SdQuestionDetail } from '../data/sd.models';

/** A turn ready for display: HTML trusted once, plus a stable key for reveal state. */
interface ViewTurn {
  key: string;
  speaker: 'interviewer' | 'you' | 'coach';
  html: SafeHtml;
}

interface ViewSection {
  anchor: string;
  title: string;
  turns: ViewTurn[];
}

@Component({
  selector: 'app-sd-question',
  imports: [RouterLink],
  templateUrl: './sd-question.html',
  styleUrl: './sd-question.scss',
  // Styles must reach the pre-rendered conversation HTML; every class is `sd-` prefixed.
  encapsulation: ViewEncapsulation.None,
})
export class SdQuestion {
  private readonly data = inject(SdDataService);
  protected readonly progress = inject(SdProgressService);
  private readonly sanitizer = inject(DomSanitizer);

  /** Route params. */
  readonly company = input.required<string>();
  readonly questionId = input.required<string>();

  /** Hide "You" answers until revealed, so you can answer out loud first. */
  protected readonly practiceMode = persistedSignal('sd.practiceMode', false);
  /** Keys of turns revealed in practice mode; reset whenever the question changes. */
  protected readonly revealed = linkedSignal<string, Set<string>>({
    source: this.questionId,
    computation: () => new Set(),
  });

  protected readonly question = resource({
    params: () => this.questionId(),
    loader: ({ params }) => this.data.question(params),
  });

  protected readonly detail = computed<SdQuestionDetail | undefined>(() =>
    this.question.hasValue() ? this.question.value() : undefined,
  );

  // The HTML below is built by our own script from our own markdown, so it is trusted.
  // Bypassing sanitization keeps tables, code blocks and inline formatting intact.
  protected readonly sections = computed<ViewSection[]>(() =>
    (this.detail()?.conversation?.sections ?? []).map((s, si) => ({
      anchor: `sd-section-${si}`,
      title: s.title,
      turns: s.turns.map((t, ti) => ({
        key: `${si}.${ti}`,
        speaker: t.speaker,
        html: this.sanitizer.bypassSecurityTrustHtml(t.html),
      })),
    })),
  );

  protected readonly cheatSheet = computed(() => {
    const html = this.detail()?.conversation?.cheatSheetHtml;
    return html ? this.sanitizer.bypassSecurityTrustHtml(html) : null;
  });

  protected readonly originalHtml = computed(() => {
    const html = this.detail()?.originalHtml;
    return html ? this.sanitizer.bypassSecurityTrustHtml(html) : null;
  });

  protected readonly answerKeys = computed(() =>
    this.sections().flatMap((s) => s.turns.filter((t) => t.speaker === 'you').map((t) => t.key)),
  );

  protected readonly revealedCount = computed(
    () => this.answerKeys().filter((k) => this.revealed().has(k)).length,
  );

  /** Neighbours in the company's list, for prev/next navigation. */
  protected readonly siblings = computed(() => {
    const list = this.data.company(this.company())?.questions ?? [];
    const i = list.findIndex((q) => q.id === this.questionId());
    return {
      companyName: this.data.company(this.company())?.name ?? this.company(),
      position: i + 1,
      total: list.length,
      prev: i > 0 ? list[i - 1] : null,
      next: i >= 0 && i < list.length - 1 ? list[i + 1] : null,
    };
  });

  constructor() {
    this.data.loadIndex(); // for the company name and prev/next
  }

  protected isHidden(turn: ViewTurn): boolean {
    return this.practiceMode() && turn.speaker === 'you' && !this.revealed().has(turn.key);
  }

  protected reveal(key: string): void {
    this.revealed.update((set) => new Set(set).add(key));
  }

  protected revealAll(): void {
    this.revealed.set(new Set(this.answerKeys()));
  }

  protected hideAll(): void {
    this.revealed.set(new Set());
  }

  protected scrollTo(anchor: string): void {
    document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}
