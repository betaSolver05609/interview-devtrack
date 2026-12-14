import { Component, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet, Routes } from '@angular/router';
import { StudyProgress } from '../../shared/study/study-progress';
import { StudySubtabs } from '../../shared/study/study-subtabs';
import { LldProgressService } from './data/lld-progress.service';

@Component({
  selector: 'app-lld-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  template: `
    <div class="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3">
      <h1 class="h3 mb-0"><i class="bi bi-boxes me-2"></i>Low Level Design</h1>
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
export class LldShell {
  protected readonly progress = inject(LldProgressService);
  protected readonly tabs = [
    { path: 'refresher', label: 'Refresher', icon: 'bi-journal-text' },
    { path: 'questions', label: 'LLD Questions', icon: 'bi-collection' },
    { path: 'practice', label: 'Practice Set', icon: 'bi-pencil-square' },
  ];
}

const viewer = () => import('../../shared/study/study-doc-viewer').then((m) => m.StudyDocViewer);

function doc(path: string, title: string, file: string) {
  return {
    path,
    title: `${title} · DevTrack`,
    loadComponent: viewer,
    data: { src: `data/lld/${file}.json` },
  };
}

export const LLD_ROUTES: Routes = [
  {
    path: '',
    component: LldShell,
    providers: [{ provide: StudyProgress, useExisting: LldProgressService }],
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'refresher' },
      doc('refresher', 'LLD refresher', 'lld-refresher'),
      {
        path: 'questions',
        component: StudySubtabs,
        data: {
          tabs: [
            { path: 'top', label: 'Top 20 (2026)', icon: 'bi-fire' },
            { path: 'all', label: 'All problems', icon: 'bi-list-ul' },
            { path: 'experiences', label: 'Interview experiences', icon: 'bi-chat-quote' },
          ],
        },
        children: [
          { path: '', pathMatch: 'full', redirectTo: 'top' },
          doc('top', 'Top LLD questions 2026', 'lld-top-2026'),
          {
            path: 'all',
            title: 'LLD problems · DevTrack',
            loadComponent: () =>
              import('./problems/lld-problem-list').then((m) => m.LldProblemList),
          },
          {
            path: 'all/:problemId',
            title: 'LLD problem · DevTrack',
            loadComponent: () => import('./problems/lld-problem').then((m) => m.LldProblem),
          },
          doc('experiences', 'LLD interview experiences', 'lld-experiences'),
        ],
      },
      doc('practice', 'LLD practice set', 'lld-practice'),
    ],
  },
];
