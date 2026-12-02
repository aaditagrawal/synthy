import { describe, expect, test } from 'bun:test';

import { authRedirect } from './authGate';

describe('authRedirect', () => {
  test('waits while the session is loading', () => {
    expect(authRedirect({ status: 'loading', servicesReady: false, firstSegment: 'album' })).toBeNull();
  });

  test('signed out: every route outside (auth) goes to Welcome, including deep links and not-found', () => {
    for (const first of ['(tabs)', 'album', 'player', '+not-found', undefined]) {
      expect(authRedirect({ status: 'signedOut', servicesReady: false, firstSegment: first })).toBe('/(auth)/welcome');
    }
    expect(authRedirect({ status: 'signedOut', servicesReady: false, firstSegment: '(auth)' })).toBeNull();
  });

  test('signed in: stays on the auth screens until services are ready, then goes to the tabs', () => {
    expect(authRedirect({ status: 'signedIn', servicesReady: false, firstSegment: '(auth)' })).toBeNull();
    expect(authRedirect({ status: 'signedIn', servicesReady: true, firstSegment: '(auth)' })).toBe('/(tabs)');
  });

  test('adding another account keeps Login open while signed in', () => {
    expect(authRedirect({ status: 'signedIn', servicesReady: true, firstSegment: '(auth)', addingAccount: true })).toBeNull();
    expect(authRedirect({ status: 'signedOut', servicesReady: false, firstSegment: 'album', addingAccount: true })).toBe(
      '/(auth)/welcome',
    );
  });

  test('signed in: app routes are left alone', () => {
    for (const first of ['(tabs)', 'album', 'player', 'notifications']) {
      expect(authRedirect({ status: 'signedIn', servicesReady: true, firstSegment: first })).toBeNull();
    }
  });
});
