// Sync glue: wires the pure engine (syncEngine.ts) to the session client, the settings and a zustand
// progress store. `syncLibrary` never rejects; failures land in `useSyncStore.error` and the cached
// library stays visible. The refresh* functions do reject so detail screens can offer Retry.
import { create } from 'zustand';

import { serverLabel } from '@/api/authCore';
import { friendlyMessage, isAbortError } from '@/api/errors';
import { getClient, getClientOrNull, useSession } from '@/state/session';
import { getSettings } from '@/state/settings';
import { networkAllowed, onNetworkAllowed, onNetworkBlocked } from '@/api/networkPolicy';

import { currentAccountId, db, dbEpoch, hasDb, invalidate, isCurrentConn, onBeforeClose, subscribe, withWriteLock, type SQLiteDatabase } from './core';
import { getSyncMeta, writeMeta } from './repo/meta';
import {
  refreshAlbumWith,
  refreshArtistWith,
  refreshPlaylistWith,
  runSync,
  type SyncOutcome,
  type SyncProgress,
} from './syncEngine';

export type { SyncOutcome, SyncPhase, SyncProgress } from './syncEngine';

export interface SyncState extends SyncProgress {
  running: boolean;
  /** Kind of the running or last finished sync. */
  kind: 'full' | 'light' | null;
  /** ISO time of the last successful full sync. */
  lastFullSyncAt?: string;
  /** Committed library generation (changes after every successful full sync). */
  generation: number;
  lastOutcome: SyncOutcome | null;
}

const INITIAL: SyncState = { phase: 'idle', done: 0, running: false, kind: null, generation: 0, lastOutcome: null };

export const useSyncStore = create<SyncState>()(() => ({ ...INITIAL }));

function iso(ms: number | null): string | undefined {
  return ms === null ? undefined : new Date(ms).toISOString();
}

// Hydrate "Last synced" from the database whenever it opens or meta changes.
subscribe(['meta'], () => {
  if (!hasDb()) {
    if (!useSyncStore.getState().running) useSyncStore.setState({ ...INITIAL });
    return;
  }
  const conn = db();
  getSyncMeta()
    .then((m) => {
      if (!isCurrentConn(conn)) return;
      useSyncStore.setState({ lastSyncedAt: iso(m.lastSyncAt), lastFullSyncAt: iso(m.lastFullSyncAt), generation: m.generation });
    })
    .catch(() => undefined);
});

interface Inflight {
  promise: Promise<void>;
  controller: AbortController;
  conn: SQLiteDatabase;
  force: boolean;
  signal?: AbortSignal;
}

let inflight: Inflight | null = null;
let deferredSync: { accountId: string; force: boolean; signal?: AbortSignal } | null = null;

function resumeSync(): void {
  if (!networkAllowed() || inflight) return;
  const pending = deferredSync;
  deferredSync = null;
  if (pending && !pending.signal?.aborted && getClientOrNull()?.account.id === pending.accountId && currentAccountId() === pending.accountId) {
    void syncLibrary({ force: pending.force, signal: pending.signal });
  }
}
onNetworkAllowed(() => { queueMicrotask(resumeSync); });
onNetworkBlocked(() => {
  if (!inflight) return;
  const accountId = currentAccountId();
  if (accountId) deferredSync = { accountId, force: !!deferredSync?.force || inflight.force, signal: inflight.signal };
  inflight.controller.abort();
});
useSession.subscribe((state, previous) => {
  if (state.account?.id !== previous.account?.id) deferredSync = null;
});

onBeforeClose(async () => {
  const cur = inflight;
  if (!cur) return;
  cur.controller.abort();
  await cur.promise.catch(() => undefined);
});

function serverName(): string | undefined {
  const a = useSession.getState().account;
  if (!a) return undefined;
  try {
    return serverLabel(a.baseUrl);
  } catch {
    return undefined;
  }
}

/**
 * Syncs the library for the signed-in account: a full sync when never synced, when the server
 * rescanned, when the library selection changed or when forced; otherwise a light refresh. Servers
 * without scan revisions fall back to periodic reconciliation. Concurrent calls share one sync. Never rejects.
 */
export function syncLibrary(opts: { force?: boolean; signal?: AbortSignal } = {}): Promise<void> {
  const client = getClientOrNull();
  if (!client || !hasDb() || currentAccountId() !== client.account.id) return Promise.resolve();
  if (opts.signal?.aborted) return Promise.resolve();
  if (!networkAllowed()) {
    deferredSync = { accountId: client.account.id, force: !!opts.force || !!deferredSync?.force, signal: opts.signal };
    return Promise.resolve();
  }
  if (inflight) return inflight.promise;
  deferredSync = null;
  const conn = db();
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  if (opts.signal?.aborted) controller.abort();

  const entry: Inflight = { promise: Promise.resolve(), controller, conn, force: !!opts.force, signal: opts.signal };
  entry.promise = (async () => {
    useSyncStore.setState({ running: true, phase: 'checking', done: 0, total: undefined, error: undefined });
    try {
      const outcome = await runSync(conn, client, {
        force: opts.force,
        musicFolderId: getSettings().musicFolderId,
        signal: controller.signal,
        onProgress: (p) => {
          if (isCurrentConn(conn)) useSyncStore.setState({ phase: p.phase, done: p.done, total: p.total });
        },
      });
      if (!isCurrentConn(conn)) return;
      const meta = await getSyncMeta();
      useSyncStore.setState({
        running: false,
        phase: 'done',
        kind: outcome.kind,
        lastOutcome: outcome,
        lastSyncedAt: iso(meta.lastSyncAt),
        lastFullSyncAt: iso(meta.lastFullSyncAt),
        generation: meta.generation,
        error: undefined,
      });
    } catch (e) {
      if (!isCurrentConn(conn)) return;
      if (isAbortError(e) || !networkAllowed()) {
        useSyncStore.setState({ running: false, phase: 'idle', total: undefined });
        return;
      }
      const message = friendlyMessage(e, serverName());
      useSyncStore.setState({ running: false, phase: 'error', error: message, total: undefined });
      await withWriteLock((c) => writeMeta(c, 'lastSyncError', message)).catch(() => undefined);
      invalidate('meta');
    } finally {
      opts.signal?.removeEventListener('abort', onAbort);
      if (inflight === entry) inflight = null;
      queueMicrotask(resumeSync);
    }
  })();
  inflight = entry;
  return entry.promise;
}

/** Cancels a running sync (keeps the previous snapshot). */
export function cancelSync(): void {
  deferredSync = null;
  inflight?.controller.abort();
}

// Targeted refreshes, deduplicated per id ---------------------------------------------------------

const refreshes = new Map<string, Promise<void>>();
interface RefreshTask { accountId: string; epoch: number; run: () => Promise<void> }
const deferredRefreshes = new Map<string, RefreshTask>();
const activeRefreshes = new Map<string, RefreshTask>();
const refreshControllers = new Map<string, AbortController>();

/** Cache maintenance drains detail reads before discarding their results. */
export async function cancelDetailRefreshes(): Promise<void> {
  deferredRefreshes.clear();
  for (const controller of refreshControllers.values()) controller.abort();
  await Promise.allSettled([...refreshes.values()]);
  deferredRefreshes.clear();
}
onBeforeClose(cancelDetailRefreshes);
function resumeRefreshes(): void {
  if (!networkAllowed()) return;
  for (const [key, task] of deferredRefreshes) {
    if (refreshes.has(key)) continue;
    deferredRefreshes.delete(key);
    if (task.accountId === getClientOrNull()?.account.id && task.epoch === dbEpoch()) void task.run().catch(() => undefined);
  }
}
onNetworkAllowed(() => { queueMicrotask(resumeRefreshes); });
onNetworkBlocked(() => { for (const [key, task] of activeRefreshes) deferredRefreshes.set(key, task); });
useSession.subscribe((state, previous) => {
  if (state.account?.id !== previous.account?.id) deferredRefreshes.clear();
});

function once(key: string, fn: (signal: AbortSignal) => Promise<void>, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  const rawKey = key;
  key = `${dbEpoch()}:${key}`;
  const accountId = currentAccountId();
  const task = accountId ? { accountId, epoch: dbEpoch(), run: () => once(rawKey, fn, signal) } : null;
  if (!networkAllowed()) {
    if (task && getClientOrNull()?.account.id === accountId) deferredRefreshes.set(key, task);
    return Promise.resolve();
  }
  const existing = refreshes.get(key);
  if (existing) return existing;
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  refreshControllers.set(key, controller);
  const p = fn(controller.signal).finally(() => {
    signal?.removeEventListener('abort', abort);
    if (refreshControllers.get(key) === controller) refreshControllers.delete(key);
    if (refreshes.get(key) === p) refreshes.delete(key);
    activeRefreshes.delete(key);
    queueMicrotask(resumeRefreshes);
  });
  refreshes.set(key, p);
  if (task) activeRefreshes.set(key, task);
  return p;
}

async function isFresh(conn: SQLiteDatabase, sql: string, id: string, maxAgeMs: number | undefined): Promise<boolean> {
  if (!maxAgeMs || maxAgeMs <= 0) return false;
  const r = await conn.getFirstAsync<{ t: number | null }>(sql, [id]);
  return r?.t != null && Date.now() - r.t < maxAgeMs;
}

/** Re-reads one playlist (header + entries). `maxAgeMs` skips the request when entries are fresh. */
export function refreshPlaylist(id: string, opts: { maxAgeMs?: number; signal?: AbortSignal } = {}): Promise<void> {
  return once(`playlist:${id}`, async signal => {
    const conn = db();
    const client = getClient();
    if (currentAccountId() !== client.account.id) return;
    if (await isFresh(conn, 'SELECT entries_synced_at AS t FROM playlists WHERE id = ?', id, opts.maxAgeMs)) return;
    if (!isCurrentConn(conn)) return;
    await refreshPlaylistWith(conn, client, id, signal);
  }, opts.signal);
}

/** getAlbum -> disc titles, songs etc. (`info: true` also fetches album notes). */
export function refreshAlbum(id: string, opts: { maxAgeMs?: number; info?: boolean; signal?: AbortSignal } = {}): Promise<void> {
  return once(`album:${id}:${opts.info ? 1 : 0}`, async signal => {
    const conn = db();
    const client = getClient();
    if (currentAccountId() !== client.account.id) return;
    if (await isFresh(conn, 'SELECT detail_synced_at AS t FROM albums WHERE id = ?', id, opts.maxAgeMs)) return;
    if (!isCurrentConn(conn)) return;
    await refreshAlbumWith(conn, client, id, { info: opts.info, signal });
  }, opts.signal);
}

/** getArtist + getArtistInfo2 (biography, similar artists, images). */
export function refreshArtist(id: string, opts: { maxAgeMs?: number; signal?: AbortSignal } = {}): Promise<void> {
  return once(`artist:${id}`, async signal => {
    const conn = db();
    const client = getClient();
    if (currentAccountId() !== client.account.id) return;
    if (await isFresh(conn, 'SELECT fetched_at AS t FROM artist_info WHERE artist_id = ?', id, opts.maxAgeMs)) return;
    if (!isCurrentConn(conn)) return;
    await refreshArtistWith(conn, client, id, signal);
  }, opts.signal);
}
