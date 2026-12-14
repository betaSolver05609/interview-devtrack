import { Component, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { DbProgressService } from './data/db-progress.service';

@Component({
  selector: 'app-db-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  template: `
    <div class="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3">
      <h1 class="h3 mb-0"><i class="bi bi-database me-2"></i>Database</h1>
      <span class="badge text-bg-success fs-6">
        <i class="bi bi-check2-circle me-1"></i>{{ progress.practicedCount() }} practiced
      </span>
    </div>

    <ul class="nav nav-tabs mb-3">
      @for (tab of tabs; track tab.path) {
        <li class="nav-item">
          <a class="nav-link" [routerLink]="tab.path" routerLinkActive="active">
            <i class="bi me-1" [class]="tab.icon"></i>{{ tab.label }}
          </a>
        </li>
      }
    </ul>

    <router-outlet />
  `,
})
export class DbShell {
  protected readonly progress = inject(DbProgressService);
  protected readonly tabs = [
    { path: 'sql', label: 'SQL', icon: 'bi-table' },
    { path: 'nosql', label: 'NoSQL', icon: 'bi-braces' },
    { path: 'advanced', label: 'Advanced DB', icon: 'bi-cpu' },
    { path: 'companies', label: 'Company-wise SQL', icon: 'bi-buildings' },
  ];
}
