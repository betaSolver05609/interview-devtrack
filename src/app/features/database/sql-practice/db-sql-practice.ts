import { Component, inject, resource, signal } from '@angular/core';
import { StudyDocViewer } from '../../../shared/study/study-doc-viewer';
import { DbDataService, PLAYGROUND_URL } from '../data/db-data.service';

/** SQL Practice: the playground banner and practice schema first, then the questions. */
@Component({
  selector: 'app-db-sql-practice',
  imports: [StudyDocViewer],
  template: `
    <section class="card db-playground mb-4" aria-label="SQL playground">
      <div class="card-body">
        <div class="d-flex flex-wrap align-items-start gap-3">
          <i class="bi bi-terminal fs-3 text-primary"></i>
          <div class="flex-grow-1">
            <h2 class="h6 mb-1">Practice every query in the playground</h2>
            <p class="mb-2 small">
              <a [href]="playgroundUrl" target="_blank" rel="noopener">{{ playgroundUrl }}</a>
              runs SQLite in your browser, nothing to install. Load the practice schema below once,
              then write each answer against it. Changes are in memory, so reload the schema after a
              page refresh.
            </p>
            <div class="d-flex flex-wrap gap-2">
              <a
                class="btn btn-sm btn-primary"
                [href]="playgroundUrl"
                target="_blank"
                rel="noopener"
              >
                <i class="bi bi-box-arrow-up-right me-1"></i>Open playground
              </a>
              @if (seed.value(); as s) {
                <a
                  class="btn btn-sm btn-outline-primary"
                  [href]="s.playgroundUrl"
                  target="_blank"
                  rel="noopener"
                >
                  <i class="bi bi-database-add me-1"></i>Open with practice schema
                </a>
                <button
                  type="button"
                  class="btn btn-sm btn-outline-secondary"
                  (click)="copySeed(s.seed)"
                >
                  <i class="bi me-1" [class]="copied() ? 'bi-check2' : 'bi-clipboard'"></i>
                  {{ copied() ? 'Copied' : 'Copy schema SQL' }}
                </button>
                <button
                  type="button"
                  class="btn btn-sm btn-outline-secondary"
                  (click)="showSeed.set(!showSeed())"
                >
                  <i class="bi me-1" [class]="showSeed() ? 'bi-eye-slash' : 'bi-eye'"></i>
                  {{ showSeed() ? 'Hide' : 'Show' }} schema SQL
                </button>
              }
            </div>
            @if (seed.value(); as s) {
              <p class="small text-secondary mt-2 mb-0">
                Tables: {{ s.tables.join(', ') }}. The seed has deliberate edge cases (NULL email,
                case-duplicate emails, an order with no items, salary ties, duplicate logins). If
                the editor opens empty, copy the schema SQL and paste it in.
              </p>
              @if (showSeed()) {
                <pre class="st-code mt-2 mb-0">{{ s.seed }}</pre>
              }
            }
          </div>
        </div>
      </div>
    </section>

    <app-study-doc-viewer src="data/database/sql-practice.json" />
  `,
  styles: `
    .db-playground {
      border-color: var(--bs-primary-border-subtle);
      background: var(--bs-primary-bg-subtle);
    }
  `,
})
export class DbSqlPractice {
  private readonly data = inject(DbDataService);
  protected readonly playgroundUrl = PLAYGROUND_URL;
  protected readonly seed = resource({ loader: () => this.data.practiceSeed() });
  protected readonly showSeed = signal(false);
  protected readonly copied = signal(false);

  protected async copySeed(sql: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(sql);
      this.copied.set(true);
      setTimeout(() => this.copied.set(false), 2000);
    } catch {
      this.showSeed.set(true); // Clipboard blocked: show it so it can be copied by hand.
    }
  }
}
