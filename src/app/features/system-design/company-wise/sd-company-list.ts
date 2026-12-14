import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SdDataService } from '../data/sd-data.service';
import { SdProgressService } from '../data/sd-progress.service';

@Component({
  selector: 'app-sd-company-list',
  imports: [RouterLink],
  template: `
    @if (data.loading()) {
      <div class="text-center py-5">
        <div class="spinner-border text-primary" role="status"></div>
        <p class="text-body-secondary mt-2 mb-0">Loading system design questions…</p>
      </div>
    } @else if (data.error(); as error) {
      <div class="alert alert-danger d-flex justify-content-between align-items-center">
        <span><i class="bi bi-exclamation-triangle me-2"></i>{{ error }}</span>
        <button class="btn btn-sm btn-outline-danger" (click)="data.loadIndex()">Retry</button>
      </div>
    } @else {
      <p class="text-body-secondary small mb-3">
        Each question is a mock interview: what to ask, what to answer, and why.
      </p>
      <div class="row row-cols-1 row-cols-sm-2 row-cols-lg-3 row-cols-xxl-4 g-3">
        @for (card of cards(); track card.slug) {
          <div class="col">
            <div class="card h-100 sd-company-card">
              <div class="card-body">
                <h2 class="h6 card-title mb-1">
                  <a
                    class="stretched-link text-reset text-decoration-none"
                    [routerLink]="[card.slug]"
                  >
                    {{ card.name }}
                  </a>
                </h2>
                <p class="small text-body-secondary mb-2">
                  {{ card.total }} questions · {{ card.practiced }} practiced
                </p>
                <div
                  class="progress"
                  role="progressbar"
                  style="height: 6px"
                  [attr.aria-valuenow]="card.percent"
                  aria-valuemin="0"
                  aria-valuemax="100"
                  [attr.aria-label]="card.name + ' progress'"
                >
                  <div class="progress-bar bg-success" [style.width.%]="card.percent"></div>
                </div>
              </div>
            </div>
          </div>
        }
      </div>
    }
  `,
  styles: `
    .sd-company-card {
      transition:
        transform 0.12s ease,
        box-shadow 0.12s ease;
    }
    .sd-company-card:hover {
      transform: translateY(-2px);
      box-shadow: var(--bs-box-shadow-sm);
    }
  `,
})
export class SdCompanyList {
  protected readonly data = inject(SdDataService);
  private readonly progress = inject(SdProgressService);

  protected readonly cards = computed(() =>
    (this.data.index()?.companies ?? []).map((c) => {
      const total = c.questions.length;
      const practiced = c.questions.filter((q) => this.progress.isPracticed(q.id)).length;
      return {
        slug: c.slug,
        name: c.name,
        total,
        practiced,
        percent: total ? Math.round((practiced / total) * 100) : 0,
      };
    }),
  );

  constructor() {
    this.data.loadIndex();
  }
}
