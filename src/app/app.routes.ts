import { Routes } from '@angular/router';
import { authGuard, loginPageGuard } from './core/auth/auth.guards';
import { CONTENT_SECTIONS, sectionRoutes } from './features/sections/sections';
import { Shell } from './layout/shell';

export const routes: Routes = [
  {
    path: 'login',
    title: 'Sign in · DevTrack',
    canActivate: [loginPageGuard],
    loadComponent: () => import('./pages/login/login').then((m) => m.Login),
  },
  {
    path: '',
    component: Shell,
    canActivate: [authGuard],
    children: [
      {
        path: '',
        pathMatch: 'full',
        title: 'DevTrack',
        loadComponent: () => import('./pages/overview/overview').then((m) => m.Overview),
      },
      {
        path: 'dsa',
        loadChildren: () => import('./features/dsa/dsa.routes').then((m) => m.DSA_ROUTES),
      },
      {
        path: 'system-design',
        loadChildren: () =>
          import('./features/system-design/system-design.routes').then(
            (m) => m.SYSTEM_DESIGN_ROUTES,
          ),
      },
      {
        path: 'database',
        loadChildren: () =>
          import('./features/database/database.routes').then((m) => m.DATABASE_ROUTES),
      },
      {
        path: 'lld',
        loadChildren: () => import('./features/lld/lld.routes').then((m) => m.LLD_ROUTES),
      },
      {
        path: 'frontend',
        loadChildren: () =>
          import('./features/frontend/frontend.routes').then((m) => m.FRONTEND_ROUTES),
      },
      // Core Java, Spring Boot, Kafka, AWS, AI Engineer, Python: content from content/sections/.
      ...CONTENT_SECTIONS.map((s) => ({ path: s.id, children: sectionRoutes(s) })),
      // Members-only sections go here with `canActivate: [memberGuard]`.
    ],
  },
  { path: '**', redirectTo: '' },
];
