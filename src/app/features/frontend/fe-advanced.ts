import { Component, inject, resource } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { FeDataService } from './data/fe-data';

/** Advanced Frontend: the list of areas beside the selected area's documents. */
@Component({
  selector: 'app-fe-advanced',
  imports: [RouterLink, RouterLinkActive, RouterOutlet],
  template: `
    <div class="row g-4">
      <nav class="col-lg-3" aria-label="Advanced Frontend areas">
        <div class="list-group fe-areas">
          @for (a of areas.value() ?? []; track a.id) {
            <a
              class="list-group-item list-group-item-action"
              [routerLink]="['/frontend/advanced', a.id]"
              routerLinkActive="active"
              ariaCurrentWhenActive="page"
            >
              <i class="bi me-2" [class]="a.icon"></i>{{ a.title }}
            </a>
          }
        </div>
      </nav>
      <div class="col-lg-9 fe-area-content">
        <router-outlet />
      </div>
    </div>
  `,
  styles: `
    .fe-areas {
      position: sticky;
      top: 1rem;
    }
    .fe-areas .list-group-item {
      font-size: 0.9rem;
      padding: 0.45rem 0.85rem;
    }
    .fe-area-content {
      min-width: 0;
    }
  `,
})
export class FeAdvanced {
  private readonly data = inject(FeDataService);
  protected readonly areas = resource({
    loader: async () => (await this.data.index()).advanced,
  });
}
