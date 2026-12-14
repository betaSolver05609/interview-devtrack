import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { authGuard, loginPageGuard, memberGuard } from './core/auth/auth.guards';
import { AuthService } from './core/auth/auth.service';
import { Shell } from './layout/shell';
import { Login } from './pages/login/login';

@Component({ selector: 'test-home', template: '<p>home</p>' })
class Home {}

@Component({ selector: 'test-secret', template: '<p>secret</p>' })
class Secret {}

function setup() {
  localStorage.clear();
  TestBed.configureTestingModule({
    providers: [
      provideRouter(
        [
          { path: 'login', component: Login, canActivate: [loginPageGuard] },
          {
            path: '',
            component: Shell,
            canActivate: [authGuard],
            children: [
              { path: '', component: Home },
              { path: 'members', component: Secret, canActivate: [memberGuard] },
            ],
          },
        ],
        withComponentInputBinding(),
      ),
    ],
  });
}

describe('AuthService', () => {
  beforeEach(setup);

  it('accepts only the member credentials', async () => {
    const auth = TestBed.inject(AuthService);
    expect(await auth.signIn('betaSolver05609', 'wrong')).toBe(false);
    expect(await auth.signIn('someoneElse', 'Password@123')).toBe(false);
    expect(auth.isSignedIn()).toBe(false);

    expect(await auth.signIn('betaSolver05609', 'Password@123')).toBe(true);
    expect(auth.isMember()).toBe(true);
    expect(auth.session()?.name).toBe('betaSolver05609');
  });

  it('supports guest sessions and sign out', () => {
    const auth = TestBed.inject(AuthService);
    auth.continueAsGuest();
    expect(auth.isGuest()).toBe(true);
    expect(auth.isMember()).toBe(false);
    auth.signOut();
    expect(auth.isSignedIn()).toBe(false);
  });
});

describe('Routing & login', () => {
  beforeEach(setup);

  it('sends signed-out users to the login page', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/');
    expect(TestBed.inject(Router).url).toBe('/login?returnUrl=%2F');
    expect(harness.routeNativeElement?.textContent).toContain('Welcome to DevTrack');
  });

  it('lets a guest in, but not into members-only pages', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/login');
    const el = harness.routeNativeElement!;
    [...el.querySelectorAll('button')].find((b) => b.textContent?.includes('guest'))!.click();
    await harness.fixture.whenStable();

    const router = TestBed.inject(Router);
    expect(router.url).toBe('/');
    expect(harness.fixture.nativeElement.textContent).toContain('Guest');

    await harness.navigateByUrl('/members');
    expect(router.url).toContain('/login');
    expect(router.url).toContain('reason=members-only');
  });

  it('signs a member in and returns to the requested page', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/members');
    const el = harness.routeNativeElement!;
    expect(TestBed.inject(Router).url).toBe('/login?returnUrl=%2Fmembers');

    const type = (id: string, value: string) => {
      const input = el.querySelector(`#${id}`) as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('input'));
    };
    type('username', 'betaSolver05609');
    type('password', 'Password@123');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await new Promise((r) => setTimeout(r, 50)); // let the hash finish
    await harness.fixture.whenStable();

    expect(TestBed.inject(Router).url).toBe('/members');
    expect(harness.fixture.nativeElement.textContent).toContain('secret');
    expect(harness.fixture.nativeElement.textContent).toContain('betaSolver05609');
  });

  it('shows an error for a wrong password', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/login');
    const el = harness.routeNativeElement!;
    const pw = el.querySelector('#password') as HTMLInputElement;
    (el.querySelector('#username') as HTMLInputElement).value = 'betaSolver05609';
    el.querySelector('#username')!.dispatchEvent(new Event('input'));
    pw.value = 'nope';
    pw.dispatchEvent(new Event('input'));
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await new Promise((r) => setTimeout(r, 50));
    await harness.fixture.whenStable();

    expect(el.textContent).toContain('Incorrect username or password');
    expect(TestBed.inject(AuthService).isSignedIn()).toBe(false);
  });
});
