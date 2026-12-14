import { Component, input } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';

export interface StudySubtab {
  path: string;
  label: string;
  icon: string;
}

/** Second-level pill tabs (e.g. SQL → Refresher / Practice). Tabs come from route data. */
@Component({
  selector: 'app-study-subtabs',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  template: `
    <ul class="nav nav-pills st-subtabs mb-4">
      @for (tab of tabs(); track tab.path) {
        <li class="nav-item">
          <a class="nav-link" [routerLink]="tab.path" routerLinkActive="active">
            <i class="bi me-1" [class]="tab.icon"></i>{{ tab.label }}
          </a>
        </li>
      }
    </ul>
    <router-outlet />
  `,
  styles: `
    .st-subtabs .nav-link {
      padding: 0.3rem 0.85rem;
      font-size: 0.9rem;
    }
    .st-subtabs .nav-link:not(.active) {
      background: var(--bs-light);
      color: var(--bs-body-color);
    }
    .st-subtabs {
      gap: 0.4rem;
    }
  `,
})
export class StudySubtabs {
  readonly tabs = input.required<StudySubtab[]>();
}
