// Lyrics loading (prior-art a.12): getLyricsBySongId (enhanced when songLyrics v2 is advertised — the client adds
// `enhanced=true` itself), falling back to legacy getLyrics. Results are cached in SQLite (lyrics_cache) and a
// small memory LRU: hits are fresh for 15 min, confirmed "no lyrics" for 30 s. Stale entries still render
// (offline-first) while a refresh runs; auth and transient errors are errors, never "no lyrics".

import { useCallback, useSyncExternalStore } from 'react';

import { friendlyMessage, isAbortError, isSubsonicError } from '../api/errors';
import { guardedFetch } from '../api/transport';
import { onNetworkBlocked } from '../api/networkPolicy';
import { currentAccountId, dbEpoch, hasDb } from '../db/core';
import { getLyricsCache, putLyricsCache } from '../db/repo/lyrics';
import { getSong } from '../db/repo/songs';
import { isOfflineNow } from '../downloads/network';
import { getAccount, getClientOrNull, useSession } from '../state/session';
import { parseLegacy, parseStructured, type LyricsDoc } from './lyricsParse';
import { usePlayerStore } from './store';
import { requestExternalLyrics, type ExternalLyricsResult } from './externalLyrics';
import { resolveLyrics } from './lyricsResolution';
export type { ExternalLyricsResult } from './externalLyrics';

export type { LyricsDoc, LyricsKind, LyricsLine } from './lyricsParse';
export { activeLineIndex, defaultDocIndex, lineTimeMs } from './lyricsParse';

const HIT_TTL_MS = 15 * 60_000;
const MISS_TTL_MS = 30_000;
const TIMEOUT_MS = 15_000;
const MEMORY_ENTRIES = 16;
const MEMORY_BYTES = 1024 * 1024;
const PAYLOAD_VERSION = 1;

interface CachePayload {
  v: number;
  docs: LyricsDoc[];
}

interface Entry {
  at: number;
  docs: LyricsDoc[];
}

const memory = new Map<string, Entry>();
const inflight = new Map<string, Promise<LyricsDoc[]>>();
let cacheGeneration = 0;
const cacheListeners = new Set<() => void>();
const subscribeCache = (fn: () => void) => { cacheListeners.add(fn); return () => { cacheListeners.delete(fn); }; };
const cacheSnapshot = () => cacheGeneration;
const cacheKey = (songId: string) => `${getAccount()?.id ?? 'signedOut'}\u0000${dbEpoch()}\u0000${cacheGeneration}\u0000${songId}`;

function remember(songId: string, entry: Entry): void {
  memory.delete(songId);
  memory.set(songId, entry);
  const size = () => [...memory.values()].reduce((total, value) => total + JSON.stringify(value.docs).length * 2, 0);
  while (memory.size > MEMORY_ENTRIES || size() > MEMORY_BYTES) memory.delete(memory.keys().next().value as string);
}

const isFresh = (e: Entry, now: number) => now - e.at < (e.docs.length > 0 ? HIT_TTL_MS : MISS_TTL_MS);

function validPayload(p: unknown): LyricsDoc[] | null {
  if (!p || typeof p !== 'object') return null;
  const c = p as Partial<CachePayload>;
  if (c.v !== PAYLOAD_VERSION || !Array.isArray(c.docs)) return null;
  return c.docs.filter((d) => d && Array.isArray(d.lines) && typeof d.synced === 'boolean');
}

/** "This server/song has no lyrics" (as opposed to auth or network trouble). */
function isNoLyrics(e: unknown, codes: readonly number[]): boolean {
  if (!isSubsonicError(e)) return false;
  if (codes.includes(e.code)) return true;
  if (e.httpStatus === 404 || e.httpStatus === 501) return true;
  if (e.kind === 'unsupported' || e.kind === 'notFound') return true;
  return /not implemented|unknown (method|endpoint)|not supported/i.test(e.message);
}

async function songMeta(songId: string): Promise<{ artist: string; title: string } | null> {
  const accountId = getAccount()?.id;
  const cur = usePlayerStore.getState().current;
  if (cur && cur.id === songId) return { artist: cur.artist || cur.displayArtist, title: cur.title };
  if (!hasDb() || currentAccountId() !== accountId) return null;
  try {
    const row = await getSong(songId);
    if (accountId !== getAccount()?.id) return null;
    return row ? { artist: row.artist || row.displayArtist, title: row.title } : null;
  } catch {
    return null;
  }
}

/** Fetches lyrics from the server. Throws on auth/transient failures. */
export async function fetchLyricsFromServer(songId: string, signal?: AbortSignal): Promise<LyricsDoc[]> {
  const client = getClientOrNull();
  const account = getAccount();
  const epoch = dbEpoch();
  if (!client) throw new Error('Sign in to load lyrics.');
  let docs: LyricsDoc[] = [];
  if (client.has('songLyrics')) {
    try {
      docs = parseStructured(await client.getLyricsBySongId(songId, { signal, timeoutMs: TIMEOUT_MS }));
    } catch (e) {
      if (!isNoLyrics(e, [20, 30, 70])) throw e;
    }
  }
  if (docs.length === 0) {
    if (account !== getAccount() || epoch !== dbEpoch()) throw Object.assign(new Error('The account changed.'), { name: 'AbortError' });
    const meta = await songMeta(songId);
    if (meta?.artist && meta.title) {
      try {
        docs = parseLegacy(await client.getLyrics(meta.artist, meta.title, { signal, timeoutMs: TIMEOUT_MS }));
      } catch (e) {
        if (!isNoLyrics(e, [70])) throw e;
      }
    }
  }
  return docs;
}

export interface LyricsResult {
  docs: LyricsDoc[];
  /** Served from an expired cache entry because the refresh failed or the device is offline. */
  stale: boolean;
}

/** Cached-or-fetched lyrics for a song. */
export async function loadLyrics(songId: string, opts: { signal?: AbortSignal; force?: boolean;
  onCached?: (result: LyricsResult) => void } = {}): Promise<LyricsResult> {
  const now = Date.now();
  const key = cacheKey(songId);
  const accountId = getAccount()?.id;
  const account = getAccount();
  const epoch = dbEpoch();
  const generation = cacheGeneration;
  const checkAccount = () => {
    if (generation !== cacheGeneration || account !== getAccount() || epoch !== dbEpoch() || opts.signal?.aborted) {
      const error = new Error('Lyrics request cancelled.');
      error.name = 'AbortError';
      throw error;
    }
  };
  checkAccount();
  let cached = memory.get(key) ?? null;
  if (cached && isFresh(cached, now) && !opts.force) return { docs: cached.docs, stale: false };
  if (!cached && hasDb() && currentAccountId() === accountId) {
    try {
      const row = await getLyricsCache<CachePayload>(songId);
      checkAccount();
      const docs = row ? validPayload(row.payload) : null;
      if (row && docs) {
        cached = { at: row.fetchedAt, docs };
        remember(key, cached);
        if (isFresh(cached, now) && !opts.force) return { docs, stale: false };
      }
    } catch {
      // Cache read failed: go to the network.
    }
  }
  checkAccount();
  if (cached) opts.onCached?.({ docs: cached.docs, stale: !isFresh(cached, now) });
  if (isOfflineNow()) {
    if (cached) return { docs: cached.docs, stale: true };
    throw new Error("You're offline. Lyrics load when you're back online.");
  }
  let p = inflight.get(key);
  if (!p) {
    // Shared by every caller, so it carries no caller's abort signal (bounded by the 15 s timeout instead).
    p = fetchLyricsFromServer(songId).finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  try {
    const docs = await p;
    checkAccount();
    const entry = { at: Date.now(), docs };
    remember(key, entry);
    if (hasDb() && currentAccountId() === accountId) {
      putLyricsCache<CachePayload>(songId, { v: PAYLOAD_VERSION, docs }, entry.at, () => generation === cacheGeneration && account === getAccount()).catch(() => undefined);
    }
    return { docs, stale: false };
  } catch (e) {
    checkAccount();
    if (cached && !isAbortError(e)) return { docs: cached.docs, stale: true };
    throw e;
  }
}

/** Synchronous memory lookup (any age) so a reopened lyrics sheet renders instantly. */
export function peekLyrics(songId: string | undefined): LyricsDoc[] | null {
  return songId ? (memory.get(cacheKey(songId))?.docs ?? null) : null;
}

const externalMemory = new Map<string, { at: number; result: ExternalLyricsResult }>();
/** Fallback for the open Lyrics view. Sends song metadata only, never server credentials. */
export async function lookupLyricsExternal(songId: string, opts: { signal?: AbortSignal; force?: boolean; background?: boolean } = {}): Promise<ExternalLyricsResult> {
  const account = getAccount();
  const epoch = dbEpoch();
  const generation = cacheGeneration;
  if (!account) throw new Error('Sign in to look up lyrics.');
  const key = cacheKey(songId);
  const controller = new AbortController();
  const abort = () => controller.abort();
  opts.signal?.addEventListener('abort', abort);
  if (opts.signal?.aborted) abort();
  const offAccount = useSession.subscribe(s => { if (s.account !== account) abort(); });
  const offTrack = opts.background ? () => {} : usePlayerStore.subscribe((s, prev) => { if (s.current?.id !== prev.current?.id) abort(); });
  const check = () => {
    if (generation !== cacheGeneration || controller.signal.aborted || account !== getAccount() || epoch !== dbEpoch()) {
      throw Object.assign(new Error('Lyrics lookup cancelled.'), { name: 'AbortError' });
    }
  };
  const diskKey = `lrclib\0${songId}`;
  let offNetwork = () => {};
  try {
    check();
    let cached = externalMemory.get(key);
    if (!cached && hasDb() && currentAccountId() === account.id) {
      const row = await getLyricsCache<{ v: number; result?: ExternalLyricsResult }>(diskKey);
      check();
      const result = row?.payload?.result;
      if (row?.payload.v === 1 && result && ['synced', 'plain', 'instrumental', 'missing'].includes(result.kind) && Array.isArray(result.docs)) {
        cached = { at: row.fetchedAt, result };
      }
    }
    if (cached && !opts.force && (isOfflineNow() || Date.now() - cached.at < (cached.result.kind === 'missing' ? MISS_TTL_MS : HIT_TTL_MS))) return cached.result;
    if (isOfflineNow()) throw new Error("You're offline. Lyrics lookup needs a connection.");
    offNetwork = onNetworkBlocked(abort);
    const current = usePlayerStore.getState().current;
    const row = current?.id === songId ? current : hasDb() && currentAccountId() === account.id ? await getSong(songId) : null;
    check();
    if (!row) throw new Error('Song details are needed for lyrics lookup.');
    const result = await requestExternalLyrics({ title: row.title, artist: row.artist || row.displayArtist,
      album: row.album, duration: row.duration }, guardedFetch, controller.signal);
    check();
    const at = Date.now();
    externalMemory.set(key, { at, result });
    const bytes = () => [...externalMemory.values()].reduce((total, entry) => total + JSON.stringify(entry.result).length * 2, 0);
    while (externalMemory.size > MEMORY_ENTRIES || bytes() > MEMORY_BYTES) externalMemory.delete(externalMemory.keys().next().value!);
    if (hasDb() && currentAccountId() === account.id) await putLyricsCache(diskKey, { v: 1, result }, at, () => generation === cacheGeneration && account === getAccount()).catch(() => undefined);
    check();
    return result;
  } finally {
    abort(); offAccount(); offTrack(); offNetwork(); opts.signal?.removeEventListener('abort', abort);
  }
}

interface HookState {
  docs: LyricsDoc[];
  loading: boolean;
  error?: string;
  stale?: boolean;
  refreshing?: boolean;
  source?: 'navidrome' | 'lrclib';
  instrumental?: boolean;
}

interface LyricsOptions {
  /** The open sheet completes fallback lookup; the inline button only preloads server lyrics. */
  fallback?: boolean;
  force?: boolean;
}

interface Query {
  state: HookState;
  listeners: Set<() => void>;
  abort: AbortController | null;
}
const queries = new Map<string, Query>();
const EMPTY_LYRICS: HookState = { docs: [], loading: false };

/** Discard old results and prevent requests started before clearing from refilling the cache. */
export function invalidateLyricsMemory(): void {
  cacheGeneration++;
  memory.clear(); externalMemory.clear(); inflight.clear();
  for (const query of queries.values()) query.abort?.abort();
  queries.clear();
  for (const listener of cacheListeners) listener();
}

function queryFor(key: string, songId: string): Query {
  let query = queries.get(key);
  if (!query) {
    query = { state: { docs: peekLyrics(songId) ?? [], loading: true }, listeners: new Set(), abort: null };
    queries.set(key, query);
  }
  return query;
}

function subscribeLyrics(key: string, songId: string, options: LyricsOptions, listener: () => void): () => void {
  const q = queryFor(key, songId);
  q.listeners.add(listener);
  if (!q.abort) {
    const abort = new AbortController();
    q.abort = abort;
    const server = () => loadLyrics(songId, { signal: abort.signal, force: options.force, onCached: r => {
      if (abort.signal.aborted) return;
      if (!r.docs.length && options.fallback) return;
      q.state = { docs: r.docs, loading: false, stale: r.stale, refreshing: !isOfflineNow(), source: 'navidrome' };
      for (const notify of q.listeners) notify();
    } });
    const work = options.fallback
      ? resolveLyrics(server, () => lookupLyricsExternal(songId, { signal: abort.signal, force: options.force }))
      : server().then(r => ({ ...r, source: 'navidrome' as const }));
    work.then(
      (r) => {
        if (abort.signal.aborted) return;
        q.state = { ...r, loading: false, stale: r.stale || (r.source === 'lrclib' && isOfflineNow()), refreshing: false };
        for (const notify of q.listeners) notify();
      },
      (e: unknown) => {
        if (abort.signal.aborted || isAbortError(e)) return;
        q.state = { docs: peekLyrics(songId) ?? [], loading: false, error: friendlyMessage(e) };
        for (const notify of q.listeners) notify();
      },
    );
  }
  return () => {
    q.listeners.delete(listener);
    if (!q.listeners.size) {
      q.abort?.abort();
      queries.delete(key);
    }
  };
}

/** Lyrics for a song; loads on mount and when the song changes, cancelling the previous request. */
export function useLyrics(songId: string | undefined, { fallback = false, force = false }: LyricsOptions = {}): HookState {
  const accountId = useSession((s) => s.account?.id);
  const generation = useSyncExternalStore(subscribeCache, cacheSnapshot, cacheSnapshot);
  const key = `${accountId ?? 'signedOut'}\u0000${songId ?? ''}\u0000${generation}\u0000${fallback}:${force}`;
  const subscribe = useCallback((listener: () => void) => songId
    ? subscribeLyrics(key, songId, { fallback, force }, listener) : () => {}, [key, songId, fallback, force]);
  const snapshot = useCallback(() => songId ? queryFor(key, songId).state : EMPTY_LYRICS, [key, songId]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
