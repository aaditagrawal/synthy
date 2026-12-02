// App-wide Like/rating controller bound to the signed-in client and the local DB mirror.
// UI reads confirmed state through the hooks; writes coalesce and show "Saving…". All state is
// scoped to the account + database it was written under (see annotations.ts).

import { create, useStore } from 'zustand';

import { friendlyMessage } from '@/api/errors';
import { currentAccountId, dbEpoch, hasDb, subscribe as subscribeTables } from '@/db/core';
import { setRatingLocal, setStarredLocal } from '@/db/repo/annotations';
import { listPlaylists } from '@/db/repo/playlists';
import { useSyncStore } from '@/db/sync';
import { isOfflineNow } from '@/downloads/network';
import { getAccount, getClient, useSession } from '@/state/session';

import { createAnnotationController, keyOf, NoAccountError, ratingKeyOf, type StarKind } from './annotations';
import { notify } from './notify';

export const MSG_OFFLINE_SAVE = "You're offline. Likes and ratings save when you're back online.";

function targets(kind: StarKind, id: string) {
  if (kind === 'album') return { albumId: [id] };
  if (kind === 'artist') return { artistId: [id] };
  return { id: [id] }; // songs and playlists (ND resolves the entity type from the id)
}

function currentScope(): string | null {
  const id = getAccount()?.id;
  return id ? `${id}#${dbEpoch()}` : null;
}

// ---- Playlist marks: confirmed playlist Like/rating for the signed-in account ----
// Backed by the device-local playlist columns (playlists.local_starred_at / local_user_rating);
// this store mirrors them for list screens (Library filter, playlist header).

export interface PlaylistMarks {
  starred: Record<string, string>;
  ratings: Record<string, number>;
}

const EMPTY_MARKS: PlaylistMarks = { starred: {}, ratings: {} };

export const usePlaylistMarks = create<{ accountId: string | null; marks: PlaylistMarks }>()(() => ({
  accountId: null,
  marks: EMPTY_MARKS,
}));

let marksEpoch = -1;
let marksRun = 0;

function refreshMarks(): void {
  const accountId = currentAccountId();
  const epoch = dbEpoch();
  const run = ++marksRun;
  marksEpoch = epoch;
  if (!accountId || !hasDb()) {
    usePlaylistMarks.setState({ accountId: null, marks: EMPTY_MARKS });
    return;
  }
  listPlaylists().then(
    (rows) => {
      if (run !== marksRun || epoch !== dbEpoch()) return;
      const marks: PlaylistMarks = { starred: {}, ratings: {} };
      for (const r of rows) {
        if (r.starredAt) marks.starred[r.id] = r.starredAt;
        if (r.userRating > 0) marks.ratings[r.id] = r.userRating;
      }
      usePlaylistMarks.setState({ accountId, marks });
    },
    () => undefined,
  );
}

subscribeTables(['playlists'], refreshMarks);

/** Confirmed playlist Like/rating for the signed-in account (loads the marks on first use). */
export function playlistMarksFor(id: string): { starred: boolean; rating: number } {
  if (marksEpoch !== dbEpoch()) refreshMarks();
  const s = usePlaylistMarks.getState();
  if (s.accountId !== currentAccountId()) return { starred: false, rating: 0 };
  return { starred: !!s.marks.starred[id], rating: s.marks.ratings[id] ?? 0 };
}

function patchMarks(f: (m: PlaylistMarks) => PlaylistMarks): void {
  const accountId = currentAccountId();
  const s = usePlaylistMarks.getState();
  if (!accountId || s.accountId !== accountId) return;
  usePlaylistMarks.setState({ marks: f(s.marks) });
}

export const annotations = createAnnotationController({
  star: (kind, id) => getClient().star(targets(kind, id)),
  unstar: (kind, id) => getClient().unstar(targets(kind, id)),
  setRating: (id, rating) => getClient().setRating(id, rating),
  // Playlists included: their confirmed Like/rating is kept on this device (playlists.local_*), since
  // OpenSubsonic has no playlist annotation readback (W09). Called in the same tick as the scope check.
  persistStar: (kind, id, at) => {
    const write = setStarredLocal(kind, id, at);
    if (kind === 'playlist') {
      patchMarks((m) => {
        const starred = { ...m.starred };
        if (at) starred[id] = at;
        else delete starred[id];
        return { ...m, starred };
      });
    }
    return write;
  },
  persistRating: (kind, id, rating) => {
    const write = setRatingLocal(kind, id, rating);
    if (kind === 'playlist') {
      patchMarks((m) => {
        const ratings = { ...m.ratings };
        if (rating > 0) ratings[id] = rating;
        else delete ratings[id];
        return { ...m, ratings };
      });
    }
    return write;
  },
  now: () => new Date(),
  scope: currentScope,
});

// Account switches and DB open/close (which invalidate every table) drop the old scope's state.
let lastAccount = getAccount()?.id ?? null;
useSession.subscribe((s) => {
  const id = s.account?.id ?? null;
  if (id === lastAccount) return;
  lastAccount = id;
  annotations.ensureScope();
});
subscribeTables(['starred'], () => annotations.ensureScope());

// A finished library sync is authoritative for songs/albums/artists confirmed before it started.
let syncStartedAt = 0;
useSyncStore.subscribe((s, prev) => {
  if (s.running && !prev.running) syncStartedAt = Date.now();
  if (!s.running && prev.running && s.phase === 'done' && syncStartedAt > 0) annotations.reconcile(syncStartedAt);
});

/** Toggles Like with confirmed-state semantics; failures keep the old heart and explain why. */
export async function toggleLike(kind: StarKind, id: string, knownStarred: boolean): Promise<boolean | null> {
  if (isOfflineNow()) {
    notify(MSG_OFFLINE_SAVE);
    return null;
  }
  const wasStarred = annotations.isStarred(kind, id, knownStarred);
  try {
    const applied = await annotations.toggleStar(kind, id, knownStarred);
    if (!applied) return null; // the account changed meanwhile: nothing to report here
    const now = annotations.isStarred(kind, id, knownStarred);
    if (now !== wasStarred) {
      const what = kind === 'artist' ? (now ? 'Following' : 'Unfollowed') : now ? 'Added to Liked Songs' : 'Removed from Liked Songs';
      notify(kind === 'song' || kind === 'artist' ? what : now ? 'Liked' : 'Unliked');
    }
    return now;
  } catch (e) {
    notify(e instanceof NoAccountError ? e.message : `Could not save. ${friendlyMessage(e)}`, 'error');
    return null;
  }
}

export async function rate(kind: StarKind, id: string, rating: number): Promise<boolean> {
  if (isOfflineNow()) {
    notify(MSG_OFFLINE_SAVE);
    return false;
  }
  try {
    const applied = await annotations.setRating(kind, id, rating);
    if (!applied) return false;
    notify(rating > 0 ? `Rated ${rating} of 5` : 'Rating cleared');
    return true;
  } catch (e) {
    notify(e instanceof NoAccountError ? e.message : `Could not save the rating. ${friendlyMessage(e)}`, 'error');
    return false;
  }
}

/** Confirmed liked state: our last confirmed write wins over the (possibly stale) known value. */
export function useLiked(kind: StarKind, id: string | null | undefined, knownStarred: boolean): boolean {
  return useStore(annotations.store, (s) => {
    if (!id || s.scope !== currentScope()) return knownStarred;
    const k = keyOf(kind, id);
    return k in s.starred ? s.starred[k] !== null : knownStarred;
  });
}

export function useLikePending(kind: StarKind, id: string | null | undefined): boolean {
  return useStore(annotations.store, (s) => (id && s.scope === currentScope() ? !!s.pending[keyOf(kind, id)] : false));
}

export function useRating(kind: StarKind, id: string | null | undefined, known: number): number {
  return useStore(annotations.store, (s) => {
    if (!id || s.scope !== currentScope()) return known;
    const k = keyOf(kind, id);
    return k in s.ratings ? s.ratings[k] : known;
  });
}

export function useRatingPending(kind: StarKind, id: string | null | undefined): boolean {
  return useStore(annotations.store, (s) => (id && s.scope === currentScope() ? !!s.pending[ratingKeyOf(kind, id)] : false));
}
