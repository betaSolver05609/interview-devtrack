import { Routes } from '@angular/router';
import { StudyProgress } from '../../shared/study/study-progress';
import { SdTopicsProgress } from './data/sd-topics-progress';
import { SdShell } from './sd-shell';

export const SYSTEM_DESIGN_ROUTES: Routes = [
  {
    path: '',
    component: SdShell,
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'companies' },
      {
        path: 'topics',
        title: 'Topic-wise System Design · DevTrack',
        loadComponent: () =>
          import('../../shared/study/study-doc-viewer').then((m) => m.StudyDocViewer),
        data: { src: 'data/system-design/topics.json' },
        providers: [{ provide: StudyProgress, useExisting: SdTopicsProgress }],
      },
      {
        path: 'companies',
        title: 'Company-wise System Design · DevTrack',
        loadComponent: () => import('./company-wise/sd-company-list').then((m) => m.SdCompanyList),
      },
      {
        path: 'companies/:company',
        title: 'System Design questions · DevTrack',
        loadComponent: () =>
          import('./company-wise/sd-company-detail').then((m) => m.SdCompanyDetail),
      },
      {
        path: 'companies/:company/:questionId',
        title: 'System Design interview · DevTrack',
        loadComponent: () => import('./question/sd-question').then((m) => m.SdQuestion),
      },
    ],
  },
];
