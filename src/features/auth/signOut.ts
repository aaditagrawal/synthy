import { resetBootForSignOut } from '@/features/boot/boot';
import { resetNotifications } from '@/features/home/notifications';
import { player } from '@/player';
import { useSession } from '@/state/session';
import { showToast } from '@/state/ui';

import { credentialFailure } from './credentialErrors';

let running: Promise<boolean> | null = null;

/**
 * Sign out of the current account. Playback stops first so nothing keeps streaming with the old credentials; the
 * root layout's signed-out redirect then lands on Welcome. Downloaded files stay on the device and become available
 * again when the same account signs back in. If the saved credentials cannot be removed the session reports it
 * (parity W22): while still signed in nothing else changes and a sticky error offers Retry, so a failed removal
 * never looks like a successful sign-out. Resolves true when the session ended.
 */
export function signOutOfAccount(): Promise<boolean> {
  running ??= run().finally(() => {
    running = null;
  });
  return running;
}

async function run(): Promise<boolean> {
  try {
    player.pause();
  } catch {
    // The player may not have initialised; signing out must still work.
  }
  let failure: string | null = null;
  try {
    await useSession.getState().signOut();
  } catch (e) {
    failure = credentialFailure(e)?.message ?? 'Sign-out did not finish. Try again.';
  }
  if (failure) {
    showToast({ kind: 'error', message: failure, action: { label: 'Retry', onPress: () => void signOutOfAccount() } });
    if (useSession.getState().status === 'signedIn') return false;
  }
  // Per-account UI state must not leak into the next sign-in (parity W03).
  resetNotifications();
  // The session closes the account database itself when it signs out (src/state/sessionStore.ts activate).
  resetBootForSignOut();
  return true;
}
