// Library metadata (title, artist, artwork) for the songs on the Downloads screen.
//
// Download rows change status many times while a queue drains, so the songs are looked up
// incrementally: only ids that were never looked up are fetched. A library change ('songs'
// invalidation, e.g. after a sync) re-reads every id once, debounced, so renamed songs update.
import { useEffect, useRef, useState } from 'react';

import { subscribe } from '@/db/core';
import { getSongsMap, type SongRow } from '@/db/repo/songs';

import { missingIds } from './logic';

// 'songs' is also invalidated each time a download becomes saved, so wait for a quiet moment.
const REFRESH_DEBOUNCE_MS = 2500;

interface Cache {
  accountId: string | null;
  songs: ReadonlyMap<string, SongRow>;
  /** Ids looked up at least once (found or not). */
  checked: ReadonlySet<string>;
}

export interface DownloadSongs {
  songs: ReadonlyMap<string, SongRow>;
  /** Every id has been looked up at least once. */
  settled: boolean;
  error: boolean;
  retry(): void;
}

function emptyCache(accountId: string | null): Cache {
  return { accountId, songs: new Map(), checked: new Set() };
}

export function useDownloadSongs(accountId: string | null, ids: readonly string[]): DownloadSongs {
  const [cache, setCache] = useState<Cache>(() => emptyCache(accountId));
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const inflight = useRef<Set<string>>(new Set());
  const latestIds = useRef<readonly string[]>(ids);
  const latestAccount = useRef<string | null>(accountId);

  // A different account starts from an empty cache (adjusting state during render).
  if (cache.accountId !== accountId) setCache(emptyCache(accountId));

  useEffect(() => {
    latestIds.current = ids;
    latestAccount.current = accountId;
  }, [ids, accountId]);

  // Library changes: re-read everything once things settle.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribe(['songs'], () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setRefresh((v) => v + 1), REFRESH_DEBOUNCE_MS);
    });
    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (refresh === 0 || !accountId) return;
    let alive = true;
    const all = [...new Set(latestIds.current)];
    getSongsMap(all)
      .then((songs) => {
        if (!alive || latestAccount.current !== accountId) return;
        setCache({ accountId, songs, checked: new Set(all) });
        setError(false);
      })
      .catch(() => {
        if (alive) setError(true);
      });
    return () => {
      alive = false;
    };
  }, [refresh, accountId]);

  useEffect(() => {
    if (!accountId || cache.accountId !== accountId) return;
    const missing = missingIds(ids, cache.checked, inflight.current);
    if (missing.length === 0) return;
    const pending = inflight.current;
    for (const id of missing) pending.add(id);
    getSongsMap(missing)
      .then((found) => {
        if (latestAccount.current !== accountId) return;
        setCache((prev) => {
          if (prev.accountId !== accountId) return prev;
          const songs = new Map(prev.songs);
          for (const [id, song] of found) songs.set(id, song);
          const checked = new Set(prev.checked);
          for (const id of missing) checked.add(id);
          return { accountId, songs, checked };
        });
        setError(false);
      })
      .catch(() => {
        if (latestAccount.current === accountId) setError(true);
      })
      .finally(() => {
        for (const id of missing) pending.delete(id);
      });
  }, [ids, accountId, cache]);

  const settled = cache.accountId === accountId && ids.every((id) => cache.checked.has(id));
  return {
    songs: cache.songs,
    settled,
    error,
    retry: () => {
      setError(false);
      setRefresh((v) => v + 1);
    },
  };
}
