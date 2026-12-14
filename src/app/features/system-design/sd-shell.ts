import { Component, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { SdProgressService } from './data/sd-progress.service';

@Component({
  selector: 'app-sd-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  template: `
    <div class="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3">
      <h1 class="h3 mb-0"><i class="bi bi-diagram-2 me-2"></i>System Design</h1>
      <span class="badge text-bg-success fs-6">
        <i class="bi bi-check2-circle me-1"></i>{{ progress.practicedCount() }} practiced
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
export class SdShell {
  protected readonly progress = inject(SdProgressService);
}
