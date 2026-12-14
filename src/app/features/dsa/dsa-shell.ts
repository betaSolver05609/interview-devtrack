import { Component, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { DsaProgressService } from './data/dsa-progress.service';

@Component({
  selector: 'app-dsa-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  template: `
    <div class="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3">
      <h1 class="h3 mb-0"><i class="bi bi-code-square me-2"></i>DSA Practice</h1>
      <span class="badge text-bg-success fs-6">
        <i class="bi bi-check2-circle me-1"></i>{{ progress.solvedCount() }} solved
      </span>
    </div>

    <ul class="nav nav-tabs mb-4">
      <li class="nav-item">
        <a class="nav-link" routerLink="topics" routerLinkActive="active">
          <i class="bi bi-diagram-3 me-1"></i>Topic-wise
        </a>
      </li>
      <li class="nav-item">
        <a class="nav-link" routerLink="companies" routerLinkActive="active">
          <i class="bi bi-buildings me-1"></i>Company-wise
        </a>
      </li>
    </ul>

    <router-outlet />
  `,
})
export class DsaShell {
  protected readonly progress = inject(DsaProgressService);
}
