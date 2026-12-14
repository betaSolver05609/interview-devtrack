import { Component, computed, inject, input, resource } from '@angular/core';
import { RouterLink } from '@angular/router';
import { StudyDocViewer } from '../../shared/study/study-doc-viewer';
import { StudyProgress } from '../../shared/study/study-progress';
import { CONTENT_SECTIONS, SECTION_TABS, SectionsDataService } from './sections';

/**
 * One content section (Core Java, Kafka, ...): header, Refresher/Practice pills and the
 * selected document, or a "coming soon" note when that content hasn't been added yet.
 */
@Component({
  selector: 'app-section-page',
  imports: [RouterLink, StudyDocViewer],
  template: `
    @if (section(); as s) {
      <div class="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3">
        <h1 class="h3 mb-0"><i class="bi me-2" [class]="s.icon"></i>{{ s.title }}</h1>
        <span class="badge text-bg-success fs-6">
          <i class="bi bi-check2-circle me-1"></i>{{ progress.practicedCount() }} practiced
        </span>
      </div>

      <ul class="nav nav-tabs mb-4">
        @for (tab of tabs; track tab.kind) {
          <li class="nav-item">
            <a
              class="nav-link"
              [class.active]="tab.kind === kind()"
              [attr.aria-current]="tab.kind === kind() ? 'page' : null"
              [routerLink]="['/', s.id, tab.kind]"
            >
              <i class="bi me-1" [class]="tab.icon"></i>{{ tab.label }}
              @if (questionsOf(tab.kind); as n) {
                <span class="sec-count">{{ n }}</span>
              }
            </a>
          </li>
        }
      </ul>

      @if (index.error()) {
        <div class="alert alert-warning d-flex align-items-center gap-3">
          <span>Could not load this section.</span>
          <button type="button" class="btn btn-sm btn-outline-secondary" (click)="index.reload()">
            Retry
          </button>
        </div>
      } @else if (index.isLoading()) {
        <div class="text-secondary py-4">
          <span class="spinner-border spinner-border-sm me-2"></span>Loading…
        </div>
      } @else if (doc(); as d) {
        <app-study-doc-viewer [src]="'data/sections/' + d.doc + '.json'" />
      } @else if (tabLabel(); as label) {
        <div class="sec-empty text-center text-secondary py-5">
          <i class="bi d-block mb-3" [class]="s.icon"></i>
          <p class="mb-0">The {{ s.title }} {{ label.toLowerCase() }} is coming soon.</p>
        </div>
      } @else {
        <p class="text-secondary">This page doesn't exist.</p>
      }
    }
  `,
  styles: `
    .sec-count {
      margin-left: 0.4rem;
      font-size: 0.75rem;
      opacity: 0.75;
    }
    .sec-empty .bi {
      font-size: 2.5rem;
      color: var(--bs-primary);
      opacity: 0.6;
    }
  `,
})
export class SectionPage {
  private readonly data = inject(SectionsDataService);
  protected readonly progress = inject(StudyProgress);
  protected readonly tabs = SECTION_TABS;

  /** From route data. */
  readonly sectionId = input.required<string>();
  /** Route param: `refresher` or `practice`. */
  readonly kind = input.required<string>();

  protected readonly index = resource({ loader: () => this.data.index() });
  protected readonly section = computed(() =>
    CONTENT_SECTIONS.find((s) => s.id === this.sectionId()),
  );
  protected readonly doc = computed(() => this.index.value()?.[this.sectionId()]?.[this.kind()]);
  protected readonly tabLabel = computed(
    () => SECTION_TABS.find((t) => t.kind === this.kind())?.label,
  );

  protected questionsOf(kind: string): number {
    return this.index.value()?.[this.sectionId()]?.[kind]?.questions ?? 0;
  }
}
