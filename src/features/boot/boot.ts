/**
 * App boot glue: binds the pure sequence (sequence.ts) to the real modules and exposes
 * a small store the root layout uses to keep the splash screen up and to show boot errors.
 */
import { create } from 'zustand';

import { openAccountDb } from '@/db/database';
import { syncLibrary } from '@/db/sync';
import { downloads, isOfflineNow, readNetworkNow, useNetwork } from '@/downloads';
import { player } from '@/player';
import { credentialFailure } from '@/features/auth/credentialErrors';
import { resetNotifications } from '@/features/home/notifications';
import { hydrateSession, revalidateSession, useSession } from '@/state/session';
import { useSettings } from '@/state/settings';
import { prewarmFuzzyIndex } from '@/features/search/fuzzyCatalog';
import { initializeArtwork, scheduleArtworkCheck } from '@/artwork/runtime';

import { runWhenOnline } from './onlineGate';
import { runBoot, startAccount, type BootResult, type BootStep } from './sequence';

export type BootPhase = 'booting' | 'ready' | 'error';

interface BootState {
  phase: BootPhase;
  /** Account whose services (DB, player, downloads) are running. */
  accountId: string | null;
  /** Fatal step (database) when phase is 'error'. */
  failedStep: BootStep | null;
  /** Non-fatal service failures from the last start (shown as a quiet notice). */
  warnings: BootStep[];
}

export const useBoot = create<BootState>(() => ({
  phase: 'booting',
  accountId: null,
  failedStep: null,
  warnings: [],
}));

/** Pending "when back online" network work for the running account (cancelled on sign-out / restart). */
let cancelOnlineWork: (() => void) | null = null;

/**
 * Background network work after the account starts: verify the stored credentials (sets session.authError when
 * rejected), then sync. Offline mode or no connectivity sends no requests; the work runs once the device is back
 * online for the same account (review F01).
 */
async function startOnlineWork(): Promise<void> {
  const accountId = useSession.getState().account?.id ?? null;
  await initializeArtwork().catch(() => undefined);
  await readNetworkNow();
  cancelOnlineWork?.();
  cancelOnlineWork = runWhenOnline(
    {
      isOffline: isOfflineNow,
      subscribe: (listener) => {
        const offSettings = useSettings.subscribe(listener);
        const offNetwork = useNetwork.subscribe(listener);
        return () => {
          offSettings();
          offNetwork();
        };
      },
    },
    () => {
      if (!accountId || useSession.getState().account?.id !== accountId) return;
      void revalidateSession().catch(() => {});
      void syncLibrary().then(() => { scheduleArtworkCheck(); return prewarmFuzzyIndex(); });
    },
  );
}

const accountServices = {
  openAccountDb: (id: string) => openAccountDb(id),
  initPlayer: () => player.init(),
  initDownloads: () => downloads.init(),
  syncLibrary: () => startOnlineWork(),
  onWarning: (step: BootStep, error: unknown) => {
    // Never log raw errors: they can carry credentialed URLs. Name the step only.
    if (__DEV__) console.warn(`[boot] ${step} failed`, error instanceof Error ? error.name : typeof error);
  },
};

let coldBoot: Promise<void> | null = null;
let accountStart: { accountId: string; promise: Promise<BootResult> } | null = null;

function apply(result: BootResult): void {
  if (result.status !== 'error') followSession();
  if (result.status === 'signedIn') {
    useBoot.setState({ phase: 'ready', accountId: result.accountId, failedStep: null, warnings: result.warnings });
  } else if (result.status === 'signedOut') {
    useBoot.setState({ phase: 'ready', accountId: null, failedStep: null, warnings: [] });
  } else {
    useBoot.setState({ phase: 'error', failedStep: result.step, warnings: [] });
  }
}

/** Cold start. Idempotent: concurrent and repeated calls share one run. */
export function bootApp(): Promise<void> {
  coldBoot ??= runBoot({
    ...accountServices,
    hydrateSession: () => hydrateSession(),
    currentAccountId: () => useSession.getState().account?.id ?? null,
    // Saved credentials that exist but cannot be read (locked keystore) must not look like a sign-out.
    isRetryableSessionError: (e) => credentialFailure(e)?.operation === 'read',
  }).then(
    (result) => {
      if (result.status === 'signedIn') {
        accountStart = { accountId: result.accountId, promise: Promise.resolve(result) };
      }
      apply(result);
    },
    () => apply({ status: 'error', step: 'session', error: null }),
  );
  return coldBoot;
}

let following = false;
/** Account whose per-account UI state (activity feed, bell dot, first-run shelves) is loaded. */
let uiAccountId: string | null = null;

/** Drop the previous account's in-memory UI state so nothing of it shows under the next one (parity W03/W22). */
function resetAccountUi(): void {
  resetNotifications();
}

/**
 * After cold boot, keep services in step with the session wherever the account changes (login, a switch to another
 * retained account, sign-out): a new signed-in account gets its DB/player/downloads started; sign-out cancels the
 * old account's pending network work. Starting is idempotent per account (login also awaits the same run).
 */
function followSession(): void {
  if (following) return;
  following = true;
  uiAccountId = useSession.getState().account?.id ?? null;
  useSession.subscribe((s, prev) => {
    const id = s.status === 'signedIn' ? (s.account?.id ?? null) : null;
    // A switch passes through 'loading'; compare settled accounts only.
    if (s.status !== 'loading' && id !== uiAccountId) {
      if (uiAccountId !== null) resetAccountUi();
      uiAccountId = id;
    }
    if (id && id !== prev.account?.id && useBoot.getState().accountId !== id) void startSignedInAccount(id);
    else if (s.status === 'signedOut' && prev.status !== 'signedOut') resetBootForSignOut();
  });
}

/**
 * Start (or restart) services for the signed-in account. Called after login and from the
 * boot error screen's Retry. Concurrent calls for the same account share one run.
 */
export function startSignedInAccount(accountId: string): Promise<BootResult> {
  if (accountStart?.accountId === accountId) return accountStart.promise;
  const promise = startAccount(accountId, accountServices).then((result) => {
    apply(result);
    if (result.status !== 'signedIn' && accountStart?.accountId === accountId) accountStart = null;
    return result;
  });
  accountStart = { accountId, promise };
  return promise;
}

/** Retry after a fatal boot error. The phase stays 'error' until the retry settles (no blank screen). */
export async function retryBoot(): Promise<void> {
  if (useBoot.getState().failedStep === 'session') {
    // The saved accounts could not be read: run the whole cold start again (hydrate retries the read).
    coldBoot = null;
    await bootApp();
    return;
  }
  const accountId = useSession.getState().account?.id;
  if (!accountId) {
    apply({ status: 'signedOut' });
    return;
  }
  accountStart = null;
  await startSignedInAccount(accountId);
}

/** Forget the running account so the next sign-in starts fresh services. */
export function resetBootForSignOut(): void {
  accountStart = null;
  cancelOnlineWork?.();
  cancelOnlineWork = null;
  useBoot.setState({ phase: 'ready', accountId: null, failedStep: null, warnings: [] });
}
