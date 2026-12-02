import { router, usePathname, useSegments, type Href } from 'expo-router';
import { useEffect, useRef, useState } from 'react';

import { useAddAccount } from '@/features/auth/addAccount';
import { useSession, type SessionStatus } from '@/state/session';

import { authRedirect } from './authGate';
import { useBoot } from './boot';
import { freshPending, pendingHref, type PendingLink } from './pendingLink';

/** Never keep the splash up longer than this waiting for a redirect to land. */
const SETTLE_TIMEOUT_MS = 1_500;

/** Deep link opened while signed out, opened after the next sign-in (parity W23). Memory only. */
let pending: PendingLink | null = null;

/**
 * Root-layout auth gate. Signed out (sign-out, revoked credentials, cold start, deep link) → Welcome; signed in on
 * Welcome/Login once the account's services run → tabs (this is also how a successful login leaves the auth stack).
 * A content link opened while signed out (beatly://playlist/<id>) is remembered and opened on top of Home after
 * sign-in; signing out of a session never turns the screen being left into a pending link.
 * Returns false while a redirect is pending so the caller can keep the splash screen up and avoid a flash.
 */
export function useAuthGate(enabled: boolean): boolean {
  const status = useSession((s) => s.status);
  const accountId = useSession((s) => s.account?.id ?? null);
  const servicesReady = useBoot((s) => s.phase === 'ready' && s.accountId !== null && s.accountId === accountId);
  const segments = useSegments();
  const pathname = usePathname();
  const firstSegment = segments[0] as string | undefined;
  const addingAccount = useAddAccount((s) => s.adding);
  const target = enabled ? authRedirect({ status, servicesReady, firstSegment, addingAccount }) : null;
  const [timedOut, setTimedOut] = useState(false);
  const pathRef = useRef(pathname);
  /**
   * Last settled session status before this commit (updated after the redirect effect below). Sign-in, switch and
   * sign-out pass through 'loading', so it is ignored: leaving a signed-in session must never become a pending link.
   */
  const settledStatus = useRef<SessionStatus>(status);

  useEffect(() => {
    pathRef.current = pathname;
  }, [pathname]);

  useEffect(() => {
    if (!target) return;
    if (target === '/(auth)/welcome') {
      if (settledStatus.current !== 'signedIn') {
        const href = pendingHref(pathRef.current);
        if (href) pending = { href, at: Date.now() };
      }
      // Leaving the app for Welcome: pop detail screens and modals so Back cannot return to signed-in screens.
      if (router.canDismiss()) router.dismissAll();
      router.replace(target);
      return;
    }
    // Leaving Login for the tabs: replace the whole (auth) group without popping back through Welcome first,
    // then open the remembered destination above Home so Back lands on Home.
    const destination = freshPending(pending, Date.now());
    pending = null;
    router.replace(target);
    if (destination) setTimeout(() => router.push(destination as Href), 0);
  }, [target]);

  useEffect(() => {
    if (status !== 'loading') settledStatus.current = status;
  }, [status]);

  useEffect(() => {
    if (!enabled || timedOut) return;
    const t = setTimeout(() => setTimedOut(true), SETTLE_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [enabled, timedOut]);

  return enabled && (target === null || timedOut);
}
