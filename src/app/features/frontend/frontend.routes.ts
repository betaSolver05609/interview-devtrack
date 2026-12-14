import { Component, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet, Routes } from '@angular/router';
import { StudyProgress } from '../../shared/study/study-progress';
import { FeProgressService } from './data/fe-data';
import { FeAdvanced } from './fe-advanced';
import { FeDocPage } from './fe-doc-page';

/** The tabs; each id matches a track in data/frontend/index.json (or `advanced`). */
export const FE_TABS = [
  { path: 'html', label: 'HTML', icon: 'bi-filetype-html' },
  { path: 'css', label: 'CSS', icon: 'bi-filetype-css' },
  { path: 'javascript', label: 'JavaScript', icon: 'bi-filetype-js' },
  { path: 'typescript', label: 'TypeScript', icon: 'bi-filetype-tsx' },
  { path: 'react', label: 'React', icon: 'bi-lightning-charge' },
  { path: 'nextjs', label: 'Next.js', icon: 'bi-n-square' },
  { path: 'angular', label: 'Angular', icon: 'bi-triangle' },
  { path: 'advanced', label: 'Advanced Frontend', icon: 'bi-rocket-takeoff' },
];

@Component({
  selector: 'app-fe-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  template: `
    <div class="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3">
      <h1 class="h3 mb-0"><i class="bi bi-window me-2"></i>Frontend</h1>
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
export class FeShell {
  protected readonly progress = inject(FeProgressService);
  protected readonly tabs = FE_TABS;
}

const page = (title: string) => ({ title: `${title} · DevTrack`, component: FeDocPage });

export const FRONTEND_ROUTES: Routes = [
  {
    path: '',
    component: FeShell,
    providers: [{ provide: StudyProgress, useExisting: FeProgressService }],
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'html' },
      {
        path: 'advanced',
        component: FeAdvanced,
        children: [
          { path: '', pathMatch: 'full', redirectTo: 'architecture' },
          { path: ':area', ...page('Advanced Frontend') },
          { path: ':area/:kind', ...page('Advanced Frontend') },
        ],
      },
      ...FE_TABS.filter((t) => t.path !== 'advanced').flatMap((t) => [
        { path: t.path, pathMatch: 'full' as const, redirectTo: `${t.path}/refresher` },
        { path: `${t.path}/:kind`, data: { track: t.path }, ...page(t.label) },
      ]),
    ],
  },
];
