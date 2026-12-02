import { player, usePlayerStore } from '@/player';
import { useSession } from '@/state/session';

import { intentChanged, reserveIntent, type IntentReservation } from './intentGuard';

/**
 * Reserve the user's playback intent before an await (reading the library, building a mix). If the user pauses,
 * skips (in the app or from the lock screen), picks another queue, starts another reserved action or switches
 * account meanwhile, `current` turns false and the late result must not be played.
 */
export function reservePlayback(): IntentReservation {
  return reserveIntent({
    accountId: () => useSession.getState().account?.id ?? null,
    store: usePlayerStore,
    superseded: intentChanged,
    player,
  });
}
