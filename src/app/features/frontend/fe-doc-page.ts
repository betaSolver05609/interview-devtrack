import { Component, computed, inject, input, resource } from '@angular/core';
import { RouterLink } from '@angular/router';
import { StudyDocViewer } from '../../shared/study/study-doc-viewer';
import { FeDataService, feDocUrl, FeGroup } from './data/fe-data';

/**
 * One track (`/frontend/react/practice`) or Advanced area (`/frontend/advanced/testing/bank`):
 * pill tabs for the group's documents, then the selected document. Route params bind to the
 * inputs; without a `kind`, the group's first document shows.
 */
@Component({
  selector: 'app-fe-doc-page',
  imports: [RouterLink, StudyDocViewer],
  template: `
    @if (index.error()) {
      <div class="alert alert-warning d-flex align-items-center gap-3">
        <span>Could not load the Frontend library.</span>
        <button type="button" class="btn btn-sm btn-outline-secondary" (click)="index.reload()">
          Retry
        </button>
      </div>
    } @else if (group(); as g) {
      @if (advanced()) {
        <h2 class="h5 mb-3"><i class="bi me-2 text-primary" [class]="g.icon"></i>{{ g.title }}</h2>
      }
      <ul class="nav nav-pills fe-subtabs mb-4">
        @for (d of g.docs; track d.kind; let first = $first) {
          <li class="nav-item">
            <a
              class="nav-link"
              [class.active]="d === current()"
              [routerLink]="[base(), d.kind]"
              [attr.aria-current]="d === current() ? 'page' : null"
            >
              <i class="bi me-1" [class]="d.icon"></i>{{ d.label }}
              @if (d.questions) {
                <span class="fe-count">{{ d.questions }}</span>
              }
            </a>
          </li>
        }
      </ul>
      @if (current(); as d) {
        <app-study-doc-viewer [src]="url(d.doc)" />
      } @else {
        <p class="text-secondary">This page doesn't exist.</p>
      }
    } @else if (index.isLoading()) {
      <div class="text-secondary py-4">
        <span class="spinner-border spinner-border-sm me-2"></span>Loading…
      </div>
    } @else {
      <p class="text-secondary">This page doesn't exist.</p>
    }
  `,
  styles: `
    .fe-subtabs {
      gap: 0.4rem;
    }
    .fe-subtabs .nav-link {
      padding: 0.3rem 0.85rem;
      font-size: 0.9rem;
    }
    .fe-subtabs .nav-link:not(.active) {
      background: var(--bs-light);
      color: var(--bs-body-color);
    }
    .fe-count {
      margin-left: 0.4rem;
      font-size: 0.75rem;
      opacity: 0.75;
    }
  `,
})
export class FeDocPage {
  private readonly data = inject(FeDataService);

  /** Track id (route param `track`). */
  readonly track = input<string>();
  /** Advanced area id (route param `area`). */
  readonly area = input<string>();
  /** Document kind (route param `kind`), e.g. `refresher`. */
  readonly kind = input<string>();

  protected readonly index = resource({ loader: () => this.data.index() });
  protected readonly advanced = computed(() => !!this.area());

  protected readonly group = computed<FeGroup | undefined>(() => {
    const index = this.index.value();
    if (!index) return undefined;
    return this.advanced()
      ? index.advanced.find((g) => g.id === this.area())
      : index.tracks.find((g) => g.id === this.track());
  });

  protected readonly current = computed(() => {
    const docs = this.group()?.docs ?? [];
    const kind = this.kind();
    return kind ? docs.find((d) => d.kind === kind) : docs[0];
  });

  protected readonly base = computed(() =>
    this.advanced() ? `/frontend/advanced/${this.area()}` : `/frontend/${this.track()}`,
  );

  protected url(doc: string): string {
    return feDocUrl(doc);
  }
}
