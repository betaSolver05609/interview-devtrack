import { Routes } from '@angular/router';
import { DsaShell } from './dsa-shell';

export const DSA_ROUTES: Routes = [
  {
    path: '',
    component: DsaShell,
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'companies' },
      {
        path: 'topics',
        title: 'Topic-wise DSA · DevTrack',
        loadComponent: () => import('./topic-wise/topic-wise').then((m) => m.TopicWise),
      },
      {
        path: 'companies',
        title: 'Company-wise DSA · DevTrack',
        loadComponent: () => import('./company-wise/company-list').then((m) => m.CompanyList),
      },
      {
        path: 'companies/:slug',
        title: 'Company questions · DevTrack',
        loadComponent: () => import('./company-wise/company-detail').then((m) => m.CompanyDetail),
      },
    ],
  },
];
