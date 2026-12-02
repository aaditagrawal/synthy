// Debounced instant search: exact SQLite search first, fuzzy fallback when nothing matches,
// server search3 while the library has not been synced yet. Previous results stay visible while
// the next query runs so the list never flashes empty between keystrokes.

import { useEffect, useState } from 'react';

import { friendlyMessage, isAbortError } from '@/api/errors';
import { subscribe } from '@/db/database';
import { normalizeText } from '@/db/text';
import { isLibrarySynced } from '@/db/repo/meta';
import { searchLocal, type SearchKind } from '@/db/repo/search';
import { useIsOffline } from '@/downloads';
import { getClientOrNull } from '@/state/session';
import { useSettings } from '@/state/settings';

import { fuzzySearch } from './fuzzyCatalog';
import { SEARCH_DEBOUNCE_MS, emptyBuckets, runSearch, searchPageSize, type ResultKind, type SearchFilter, type SearchOutcome } from './logic';
import { bucketsFromSearch3, type RowBuckets } from './serverMap';

export type RowOutcome = SearchOutcome<RowBuckets['songs'][number], RowBuckets['albums'][number], RowBuckets['artists'][number], RowBuckets['playlists'][number]>;

export interface SearchState {
  outcome: RowOutcome | null;
  loading: boolean;
  error: string | null;
}

/** Whether a full library sync has completed; re-checked when sync writes meta. */
export function useLibrarySynced(): boolean | null {
  const [synced, setSynced] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    const check = () => {
      isLibrarySynced()
        .then((v) => alive && setSynced(v))
        .catch(() => alive && setSynced(false));
    };
    check();
    const unsub = subscribe(['meta'], check);
    return () => {
      alive = false;
      unsub();
    };
  }, []);
  return synced;
}

const REPO_KIND: Record<ResultKind, SearchKind> = { song: 'songs', album: 'albums', artist: 'artists', playlist: 'playlists' };

async function localSearch(query: string, kinds: ResultKind[], limit: number): Promise<RowBuckets> {
  const r = await searchLocal(query, { kinds: kinds.map((k) => REPO_KIND[k]), limit });
  return { songs: r.songs ?? [], albums: r.albums ?? [], artists: r.artists ?? [], playlists: r.playlists ?? [] };
}

async function serverSearch(query: string, kinds: ResultKind[], limit: number, signal?: AbortSignal): Promise<RowBuckets> {
  const client = getClientOrNull();
  if (!client) return emptyBuckets();
  const musicFolderId = useSettings.getState().musicFolderId;
  const wants = (k: ResultKind) => kinds.includes(k);
  const [result, playlists] = await Promise.all([
    wants('song') || wants('album') || wants('artist')
      ? client.search3(
          query,
          {
            artistCount: wants('artist') ? limit : 0,
            albumCount: wants('album') ? limit : 0,
            songCount: wants('song') ? limit : 0,
            musicFolderId,
          },
          { signal },
        )
      : Promise.resolve({ artist: [], album: [], song: [] }),
    wants('playlist') ? client.getPlaylists({ signal }).catch(() => []) : Promise.resolve([]),
  ]);
  const q = normalizeText(query);
  const matching = playlists.filter((p) => normalizeText(p.name).includes(q)).slice(0, limit);
  return bucketsFromSearch3(result, matching);
}

export interface SearchResults extends SearchState {
  /** Re-runs the current query (persistent Retry after a failure). */
  retry(): void;
  /** Asks for the next page of the current chip when more may exist. */
  loadMore(): void;
}

interface Request {
  query: string;
  filter: SearchFilter;
  limit: number;
  attempt: number;
}

export function useSearchResults(query: string, filter: SearchFilter): SearchResults {
  const synced = useLibrarySynced();
  const offline = useIsOffline();
  const trimmed = query.trim();
  // Page size grows with loadMore for the same query + chip; a new query or chip starts over.
  const [req, setReq] = useState<Request>({ query: trimmed, filter, limit: searchPageSize(filter), attempt: 0 });
  const current = req.query === trimmed && req.filter === filter ? req : { query: trimmed, filter, limit: searchPageSize(filter), attempt: 0 };
  const { limit, attempt } = current;
  const requestKey = trimmed && synced !== null ? `${trimmed}\u0000${filter}\u0000${limit}\u0000${attempt}\u0000${synced}\u0000${offline}` : null;
  // The last settled search. Its outcome stays visible while the next query runs (no flash between
  // keystrokes); its error belongs to that exact request only.
  const [settled, setSettled] = useState<{ key: string; outcome: RowOutcome | null; error: string | null } | null>(null);

  useEffect(() => {
    if (!requestKey || synced === null) return;
    const ctrl = new AbortController();
    const timer = setTimeout(
      () => {
        runSearch(
          trimmed,
          filter,
          {
            librarySynced: synced,
            local: localSearch,
            fuzzy: fuzzySearch,
            server: offline ? undefined : serverSearch,
          },
          { signal: ctrl.signal, limit },
        )
          .then((outcome) => {
            if (ctrl.signal.aborted) return;
            setSettled({ key: requestKey, outcome, error: outcome.error !== undefined ? friendlyMessage(outcome.error) : null });
          })
          .catch((e: unknown) => {
            if (ctrl.signal.aborted || isAbortError(e)) return;
            // Keep whatever is on screen (previous results) and show the error with Retry.
            setSettled((prev) => ({ key: requestKey, outcome: prev?.outcome ?? null, error: friendlyMessage(e) }));
          });
      },
      // Paging and Retry run at once; typing is debounced.
      attempt > 0 || limit > searchPageSize(filter) ? 0 : SEARCH_DEBOUNCE_MS,
    );
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
    // requestKey already changes with each of the others; they are listed for the compiler and lint.
  }, [requestKey, trimmed, filter, synced, offline, limit, attempt]);

  const outcome = trimmed ? (settled?.outcome ?? null) : null;
  const loading = !!trimmed && settled?.key !== requestKey;
  const error = trimmed && settled?.key === requestKey ? settled.error : null;

  const retry = () => setReq({ ...current, attempt: current.attempt + 1 });
  const loadMore = () => {
    if (loading || !outcome?.hasMore || filter === 'all' || outcome.query !== trimmed || outcome.limit !== limit) return;
    setReq({ ...current, limit: limit + searchPageSize(filter) });
  };
  return { outcome, loading, error, retry, loadMore };
}
