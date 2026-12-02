/**
 * "Continue from another device": the player owns the server play-queue comparison
 * (player.fetchRemoteQueue publishes `remoteOffer` only when the server queue is newer than ours);
 * Home asks for a check when it gains focus or is refreshed and resolves the offer's current song
 * for the banner copy. Accept / dismiss go straight to the player, which persists the decision.
 */
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';

import { getSong } from '@/db/repo/songs';
import type { SongRow } from '@/db/types';
import { useIsOffline } from '@/downloads/network';
import { player, useRemoteQueueOffer, type RemoteQueueOffer } from '@/player';
import { useSession } from '@/state/session';
import { useSettings } from '@/state/settings';

const CHECK_INTERVAL_MS = 60_000;

export interface RemoteQueueBanner {
  offer: RemoteQueueOffer;
  song: SongRow | null;
}

function offerSongId(offer: RemoteQueueOffer): string | undefined {
  return offer.songIds[Math.min(Math.max(0, offer.index), offer.songIds.length - 1)];
}

export function useContinueBanner(): {
  banner: RemoteQueueBanner | null;
  accept(): void;
  dismiss(): void;
  check(force?: boolean): void;
} {
  const accountId = useSession((s) => s.account?.id ?? null);
  const enabled = useSettings((s) => s.syncPlayQueue);
  const offline = useIsOffline();
  const offer = useRemoteQueueOffer();
  const [song, setSong] = useState<{ id: string; row: SongRow | null } | null>(null);
  const lastCheck = useRef(0);
  const inflight = useRef(false);

  const check = useCallback(
    (force = false) => {
      if (!accountId || !enabled || offline || inflight.current) return;
      if (!force && Date.now() - lastCheck.current < CHECK_INTERVAL_MS) return;
      lastCheck.current = Date.now();
      inflight.current = true;
      void player
        .fetchRemoteQueue()
        .catch(() => null) // offline or unsupported: no banner, the local queue stays untouched
        .finally(() => {
          inflight.current = false;
        });
    },
    [accountId, enabled, offline],
  );

  useFocusEffect(
    useCallback(() => {
      check();
    }, [check]),
  );

  const songId = offer ? offerSongId(offer) : undefined;
  useEffect(() => {
    if (!songId) return;
    let alive = true;
    void getSong(songId)
      .catch(() => null)
      .then((row) => {
        if (alive) setSong({ id: songId, row: row ?? null });
      });
    return () => {
      alive = false;
    };
  }, [songId]);

  const dismiss = useCallback(() => player.dismissRemoteQueue(), []);
  const accept = useCallback(() => {
    if (offer) player.acceptRemoteQueue(offer);
  }, [offer]);

  const banner = offer && offer.songIds.length > 0 && enabled ? { offer, song: song && song.id === songId ? song.row : null } : null;
  return { banner, accept, dismiss, check };
}
