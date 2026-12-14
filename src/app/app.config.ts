import { ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    // Route/query params bind straight to component inputs (e.g. CompanyDetail.slug).
    provideRouter(routes, withComponentInputBinding()),
  ],
};
