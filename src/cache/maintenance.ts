import { Platform } from 'react-native';
import { create } from 'zustand';

import { clearPreparedAvatars } from '@/api/avatar';
import { friendlyMessage } from '@/api/errors';
import { networkAllowed, onNetworkBlocked } from '@/api/networkPolicy';
import { cancelArtworkCheck, holdAutomaticArtwork, invalidateArtworkCache, observeArtwork, revalidateArtwork } from '@/artwork/runtime';
import { ALL_TABLES, currentAccountId, db, hasDb, invalidate, isCurrentConn, onBeforeClose, withWriteLock } from '@/db/core';
import { clearQueryCaches } from '@/db/queryCache';
import { cancelDetailRefreshes, cancelSync, refreshAlbum, refreshArtist, syncLibrary, useSyncStore } from '@/db/sync';
import { clearImageCache } from '@/downloads';
import { invalidateAvatarRecord } from '@/features/chrome/AccountAvatar';
import { clearCachedImagePaths } from '@/features/chrome/useCachedImage';
import { invalidateDisplayMetadata, refreshDisplayMetadata } from './displayMetadata';
import { clearFuzzyCache } from '@/features/search/fuzzyCatalog';
import { sleep } from '@/lib/async';
import { invalidateLyricsMemory, loadLyrics, lookupLyricsExternal } from '@/player/lyrics';
import { clearMediaImages } from '@/player/mediaCache';
import { controller as player } from '@/player/controller';
import { useSession } from '@/state/session';

import { cachedMetadata, invalidateCachedMetadata, type CachedMetadata } from './metadata';
import { maintainCache, type CacheAction } from './operation';

interface MaintenanceState {
  action: CacheAction | null;
  phase: 'idle' | 'stopping' | 'clearing' | 'syncing' | 'artwork' | 'details' | 'done' | 'error' | 'cancelled';
  accountId: string | null;
  done: number;
  total: number;
  error: string | null;
}
const INITIAL: MaintenanceState = { action: null, phase: 'idle', accountId: null, done: 0, total: 0, error: null };
export const useCacheMaintenance = create<MaintenanceState>(() => ({ ...INITIAL }));
let operation: { controller: AbortController; promise: Promise<void> } | null = null;

export function cancelCacheMaintenance(): void {
  operation?.controller.abort();
  void cancelArtworkCheck();
}

/** One explicit operation across Settings pages, tied to the account and database it started with. */
export function runCacheMaintenance(action: CacheAction): Promise<void> {
  if (operation) return operation.promise;
  const account = useSession.getState().account;
  if (!account || !hasDb() || currentAccountId() !== account.id) return Promise.resolve();
  const conn = db();
  const controller = new AbortController();
  const current = () => useSession.getState().account?.id === account.id && isCurrentConn(conn);
  const check = () => {
    if (controller.signal.aborted || !current()) throw Object.assign(new Error('Stopped'), { name: 'AbortError' });
    if (action === 'refresh' && !networkAllowed()) throw new Error('Connect to refresh. Your cached content is still available.');
  };
  const entry = { controller, promise: Promise.resolve() };
  let cached: CachedMetadata = { albums: [], artists: [], lyrics: [] };
  holdAutomaticArtwork(true);
  useCacheMaintenance.setState({ ...INITIAL, accountId: account.id, action, phase: 'stopping' });
  const offNetwork = action === 'refresh' ? onNetworkBlocked(() => controller.abort()) : () => {};
  const offSession = useSession.subscribe(() => { if (!current()) controller.abort(); });
  entry.promise = maintainCache(action, {
    check,
    phase: phase => { if (current()) useCacheMaintenance.setState({ phase }); },
    stop: async () => {
      await cancelArtworkCheck();
      await cancelDetailRefreshes();
      if (useSyncStore.getState().running) {
        const pending = syncLibrary();
        cancelSync();
        await pending;
      }
      check();
      if (action === 'refresh') cached = await cachedMetadata(conn);
    },
    invalidate: async () => {
      check();
      // Bump generations before any asynchronous deletion; old requests cannot refill cleared caches.
      invalidateLyricsMemory();
      await withWriteLock(async c => { check(); if (c !== conn) throw new Error('The account changed.'); await invalidateCachedMetadata(c); });
      invalidateLyricsMemory();
      check(); await clearFuzzyCache();
      check(); await clearMediaImages();
      check(); await player.clearPlaybackCache();
      check(); await clearPreparedAvatars(account);
      check(); await invalidateArtworkCache();
      check(); clearCachedImagePaths(); invalidateDisplayMetadata(account.id); invalidateAvatarRecord(account.id);
      const cleared = await clearImageCache();
      check(); clearQueryCaches(); invalidate(...ALL_TABLES);
      if (!cleared && Platform.OS !== 'web') throw new Error('Cached data was invalidated, but the system image cache could not be fully cleared. Try again.');
    },
    sync: async () => {
      await syncLibrary({ force: true, signal: controller.signal });
      check();
      const sync = useSyncStore.getState();
      if (sync.phase !== 'done') throw new Error(sync.error ?? 'The library refresh did not finish. Try again.');
      clearQueryCaches();
    },
    details: async () => {
      check();
      const tasks: (() => Promise<unknown>)[] = [
        () => refreshDisplayMetadata(controller.signal),
        ...cached.albums.map(id => () => refreshAlbum(id, { info: true, signal: controller.signal })),
        ...cached.artists.map(id => () => refreshArtist(id, { signal: controller.signal })),
        ...cached.lyrics.map(id => () => id.startsWith('lrclib\0')
          ? lookupLyricsExternal(id.slice(7), { force: true, signal: controller.signal, background: true })
          : loadLyrics(id, { force: true, signal: controller.signal })),
      ];
      useCacheMaintenance.setState({ done: 0, total: tasks.length });
      let next = 0;
      let failed = 0;
      const worker = async () => {
        while (next < tasks.length) {
          check(); const task = tasks[next++];
          await sleep(0, controller.signal);
          try { await task(); } catch { check(); failed++; }
          check(); useCacheMaintenance.setState(s => ({ done: s.done + 1 }));
        }
      };
      await Promise.allSettled([worker(), worker()]);
      check();
      // Register updated ids of the covers already cached (and currently displayed) without fetching the whole library.
      const covers = await conn.getAllAsync<{ id: string }>(`SELECT a.cover_art AS id FROM albums a JOIN artwork_cache c ON c.cover_art = a.cover_art
        UNION SELECT cover_art AS id FROM albums WHERE detail_synced_at IS NOT NULL
        UNION SELECT ar.cover_art AS id FROM artists ar JOIN artist_info i ON i.artist_id = ar.id`);
      check(); for (const cover of covers) if (cover.id) observeArtwork(account.id, cover.id);
      if (failed) useCacheMaintenance.setState({ error: `${failed} cached details could not be refreshed. Try again.` });
      await clearPreparedAvatars(account); check(); invalidateAvatarRecord(account.id);
    },
    artwork: async () => {
      const result = await revalidateArtwork(); check();
      if (result.stopped) throw new Error('Cover refresh was interrupted. Try again.');
      if (result.failed) throw new Error(`${result.failed} covers could not be refreshed. Try again.`);
      if (useCacheMaintenance.getState().error) throw new Error(useCacheMaintenance.getState().error!);
    },
  }).then(() => { if (current()) useCacheMaintenance.setState({ phase: 'done' }); })
    .catch((error: unknown) => {
      if (!current()) return;
      if (controller.signal.aborted) useCacheMaintenance.setState({ phase: 'cancelled', error: 'Stopped. You can run it again when ready.' });
      else useCacheMaintenance.setState({ phase: 'error', error: friendlyMessage(error) });
    }).finally(() => {
      offNetwork(); offSession();
      if (operation === entry) {
        operation = null; holdAutomaticArtwork(false);
        // Clear stays clear until the next launch or a deliberate refresh.
      }
    });
  operation = entry;
  return entry.promise;
}

onBeforeClose(async () => {
  const previous = operation;
  previous?.controller.abort();
  await previous?.promise;
  useCacheMaintenance.setState({ ...INITIAL });
});
