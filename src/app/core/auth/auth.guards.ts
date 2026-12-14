import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth.service';

/** Any session (guest or member) may enter; otherwise go to the login page. */
export const authGuard: CanActivateFn = (_route, state) => {
  const auth = inject(AuthService);
  return (
    auth.isSignedIn() ||
    inject(Router).createUrlTree(['/login'], { queryParams: { returnUrl: state.url } })
  );
};

/**
 * Member-only sections. Guests are sent to the login page with a note explaining why.
 * Use on routes: `canActivate: [memberGuard]`.
 */
export const memberGuard: CanActivateFn = (_route, state) => {
  const auth = inject(AuthService);
  return (
    auth.isMember() ||
    inject(Router).createUrlTree(['/login'], {
      queryParams: { returnUrl: state.url, reason: 'members-only' },
    })
  );
};

/** Members never need the login page; guests may come back to it to sign in. */
export const loginPageGuard: CanActivateFn = () => {
  const auth = inject(AuthService);
  return !auth.isMember() || inject(Router).createUrlTree(['/']);
};
