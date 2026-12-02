/**
 * Pure auth gate for the root layout: where a route must go for the current session state. Covers cold starts,
 * deep links (beatly://album/1 while signed out → Welcome) and the end of a login (services started → tabs).
 */
import type { SessionStatus } from '@/state/session';

export type AuthRedirect = '/(auth)/welcome' | '/(tabs)';

export interface AuthGateInput {
  status: SessionStatus;
  /** DB, player and downloads were started for the signed-in account (boot phase 'ready' for this account id). */
  servicesReady: boolean;
  /** First expo-router segment of the focused route ('(auth)', '(tabs)', 'album', '+not-found', …). */
  firstSegment: string | undefined;
  /** A signed-in user opened Login to add another account (stay until that sign-in finishes). */
  addingAccount?: boolean;
}

export function authRedirect({ status, servicesReady, firstSegment, addingAccount = false }: AuthGateInput): AuthRedirect | null {
  if (status === 'loading') return null;
  const inAuth = firstSegment === '(auth)';
  if (status === 'signedOut') return inAuth ? null : '/(auth)/welcome';
  // Signed in: leave Welcome/Login only once the account's services run, so Home never reads a closed database.
  return inAuth && servicesReady && !addingAccount ? '/(tabs)' : null;
}
