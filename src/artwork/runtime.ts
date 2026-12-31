import * as Crypto from 'expo-crypto';
import { AppState } from 'react-native';
import { create } from 'zustand';

import { fetchArtwork } from '@/api/artwork';
import { networkAllowed, onNetworkAllowed, onNetworkBlocked } from '@/api/networkPolicy';
import { currentAccountId, db, hasDb, invalidate, isCurrentConn, onBeforeClose, withWriteLock, type SQLiteDatabase } from '@/db/core';
import { readMeta, writeMeta } from '@/db/repo/meta';
import { useSyncStore } from '@/db/sync';
import { downloads } from '@/downloads/manager';
import { sleep } from '@/lib/async';
import { useSession } from '@/state/session';

import { checkArtwork, type ArtworkProgress } from './engine';
import { artworkFile, clearArtworkFiles, pruneArtworkFiles, removeArtworkFile, writeArtworkFile } from './files';
import { artworkToCheck, recentArtwork, registerArtwork, saveArtwork, touchArtwork, type ArtworkRecord } from './repository';
import { applyArtworkBatch } from './viewState';

interface ArtworkState extends ArtworkProgress {
  accountId: string | null;
  epoch: string;
  /** Mutated in place by publishBatch; see viewState.ts. Subscribe to `version`, not to the maps. */
  revisions: Map<string, string>;
  files: Map<string, string | null>;
  /** Bumped whenever a revision or local file that a cover reads changes. */
  version: number;
  running: boolean;
  background: boolean;
  error: string | null;
  completedAt: number | null;
}
const INITIAL: Omit<ArtworkState, 'revisions' | 'files'> = { accountId: null, epoch: '', version: 0, running: false,
  background: false, error: null, completedAt: null, checked: 0, changed: 0, failed: 0, bytes: 0, total: 0, stopped: false };
/** Fresh maps every time: they are mutated in place, so they must never be shared between resets. */
const initialState = (): ArtworkState => ({ ...INITIAL, revisions: new Map(), files: new Map() });
export const useArtworkStore = create<ArtworkState>(() => initialState());

let lifecycle = 0;
let initializing: { conn: SQLiteDatabase; promise: Promise<void> } | null = null;
let job: { controller: AbortController; promise: Promise<ArtworkProgress>; background: boolean } | null = null;
let observed = new Map<string, string>();
let flushing: Promise<void> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let launchTimer: ReturnType<typeof setTimeout> | null = null;
let lastBackgroundStart = 0;
let maintenance = false;
const registeredSaved = new Set<string>();
let active = AppState.currentState !== 'background' && AppState.currentState !== 'inactive';

function context() {
  const account = useSession.getState().account;
  if (!account || !hasDb() || currentAccountId() !== account.id) return null;
  const conn = db();
  const generation = lifecycle;
  return { account, conn, current: () => generation === lifecycle && isCurrentConn(conn) && useSession.getState().account?.id === account.id };
}

function publish(record: ArtworkRecord, accountId: string, observed = false): void {
  publishBatch([record], accountId, observed);
}

function publishBatch(records: readonly ArtworkRecord[], accountId: string, observed: boolean): void {
  if (applyArtworkBatch(useArtworkStore.getState(), records, accountId, observed, artworkFile)) {
    useArtworkStore.setState(state => ({ version: state.version + 1 }));
  }
}

/** Async, bounded metadata warmup. Network checks never participate in the splash/boot barrier. */
export function initializeArtwork(): Promise<void> {
  const ctx = context();
  if (!ctx) return Promise.resolve();
  if (initializing?.conn === ctx.conn) return initializing.promise;
  const promise = (async () => {
    const [epoch, recent] = await Promise.all([readMeta(ctx.conn, 'artworkEpoch'), recentArtwork(ctx.conn)]);
    if (!ctx.current()) return;
    const state = initialState();
    for (const row of recent) {
      state.revisions.set(row.coverArt, row.revision);
      state.files.set(row.coverArt, artworkFile(ctx.account.id, row.fileName));
    }
    useArtworkStore.setState({ ...state, accountId: ctx.account.id, epoch: epoch ?? '', version: useArtworkStore.getState().version + 1 });
  })().catch(error => { if (initializing?.promise === promise) initializing = null; throw error; });
  initializing = { conn: ctx.conn, promise };
  return promise;
}

/** Registers only covers actually displayed, plus durable offline covers seeded at launch. */
export function observeArtwork(accountId: string, coverArt: string): void {
  if (!coverArt || useSession.getState().account?.id !== accountId) return;
  observed.set(coverArt, accountId);
  if (!flushTimer) flushTimer = setTimeout(() => { flushTimer = null; void flushObserved().catch(() => undefined); }, 100);
}

export async function flushObserved(): Promise<void> {
  if (flushing) return flushing;
  const promise = (async () => {
    await initializeArtwork();
    const ctx = context();
    if (!ctx) return;
    while (observed.size && ctx.current()) {
      const ids: string[] = [];
      for (const [cover, owner] of observed) {
        if (owner !== ctx.account.id) continue;
        ids.push(cover);
        observed.delete(cover);
        if (ids.length === 100) break;
      }
      if (!ids.length) return;
      const records = await withWriteLock(async c => {
        if (c !== ctx.conn || !ctx.current()) return [];
        return touchArtwork(c, ids, Date.now());
      });
      if (!ctx.current()) return;
      publishBatch(records, ctx.account.id, true);
      if (observed.size) await sleep(30);
    }
  })().finally(() => { if (flushing === promise) flushing = null; });
  flushing = promise;
  return promise;
}

export function cachedArtworkUri(accountId: string, coverArt: string): string | null {
  const state = useArtworkStore.getState();
  return state.accountId === accountId ? state.files.get(coverArt) ?? null : null;
}

export function artworkCacheSuffix(accountId: string, coverArt: string): string {
  const state = useArtworkStore.getState();
  if (state.accountId !== accountId) return '';
  const revision = state.revisions.get(coverArt) ?? '';
  return state.epoch || revision ? `${state.epoch}:${revision}` : '';
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
}

/** Idle callbacks plus a short pause keep automatic checks out of frame/render work. */
async function yieldIdle(signal: AbortSignal, background: boolean): Promise<void> {
  await sleep(background ? 80 : 0, signal);
  if (typeof requestIdleCallback !== 'function') { await sleep(0, signal); return; }
  await new Promise<void>((resolve, reject) => {
    const abort = () => { cancelIdleCallback(id); signal.removeEventListener('abort', abort); reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })); };
    const id = requestIdleCallback(() => { signal.removeEventListener('abort', abort); resolve(); }, background ? undefined : { timeout: 500 });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

export async function cancelArtworkCheck(): Promise<void> {
  if (launchTimer) clearTimeout(launchTimer);
  launchTimer = null;
  const previous = job;
  previous?.controller.abort();
  await previous?.promise.catch(() => undefined);
}

/** Explicit refresh checks every known cached cover; launch checks a bounded working set. */
export function revalidateArtwork(background = false): Promise<ArtworkProgress> {
  // Publish the job before the first await, including preparation, so concurrent callers share it.
  if (job && (background || !job.background)) return job.promise;
  const previous = job;
  previous?.controller.abort();
  const controller = new AbortController();
  const entry = { controller, background, promise: Promise.resolve<ArtworkProgress>({ ...INITIAL }) };
  useArtworkStore.setState({ running: true, background, error: null });
  entry.promise = (async () => {
    await previous?.promise.catch(() => undefined);
    const check = () => { if (controller.signal.aborted) throw Object.assign(new Error('Refresh stopped'), { name: 'AbortError' }); };
    check();
    await initializeArtwork();
    await flushObserved();
    check();
    const ctx = context();
    if (!ctx || !networkAllowed() || !active) throw new Error('Connect to refresh artwork.');
    const saved = downloads.artworkIds().filter(id => !registeredSaved.has(id));
    for (let i = 0; i < saved.length; i += 100) {
      check();
      await withWriteLock(async c => {
        if (c !== ctx.conn || !ctx.current()) throw new Error('The account changed.');
        await registerArtwork(c, saved.slice(i, i + 100));
      });
      if (!ctx.current()) throw new Error('The account changed.');
      for (const id of saved.slice(i, i + 100)) registeredSaved.add(id);
      await sleep(0, controller.signal);
    }
    check();
    if (!ctx.current()) throw new Error('The account changed.');
    const due = await artworkToCheck(ctx.conn, background ? 64 : Number.MAX_SAFE_INTEGER);
    const recent = background ? (await recentArtwork(ctx.conn, 24)).filter(row => row.usedAt >= Date.now() - 300_000) : [];
    const records = background ? [...new Map([...recent, ...due].map(row => [row.coverArt, row])).values()].slice(0, 64) : due;
    check();
    const deadline = background ? setTimeout(() => controller.abort(), 16_000) : null;
    const off = onNetworkBlocked(() => controller.abort());
    try {
      useArtworkStore.setState({ running: true, background, error: null });
      const result = await checkArtwork(records, {
        current: () => ctx.current() && networkAllowed() && active,
        now: Date.now,
        revision: Crypto.randomUUID,
        hasFile: record => !!artworkFile(ctx.account.id, record.fileName),
        fetch: (record, cached, signal) => fetchArtwork(ctx.account, record.coverArt, cached ? record : null, { signal }),
        digest: sha256Hex,
        store: async (record, bytes, signal) => {
          const name = await writeArtworkFile(ctx.account.id, record.coverArt, record.revision, bytes);
          if (!ctx.current() || signal.aborted) { removeArtworkFile(ctx.account.id, name); throw new Error('Refresh stopped'); }
          try {
            await downloads.replaceSavedArtwork(ctx.account.id, record.coverArt, bytes);
            if (!ctx.current() || signal.aborted) throw new Error('Refresh stopped');
            return name;
          } catch (error) { removeArtworkFile(ctx.account.id, name); throw error; }
        },
        save: record => withWriteLock(async c => {
          if (c !== ctx.conn || !ctx.current() || controller.signal.aborted) throw new Error('Refresh stopped');
          await saveArtwork(c, record);
        }),
        publish: record => { publish(record, ctx.account.id); invalidate('artwork_cache'); },
        yield: signal => yieldIdle(signal, background),
        progress: progress => { if (ctx.current()) useArtworkStore.setState(progress); },
      }, { signal: controller.signal, background });
      if (ctx.current()) useArtworkStore.setState({ completedAt: Date.now(), error: result.failed ? `${result.failed} covers could not be checked. Try again.` : null });
      if (ctx.current() && !controller.signal.aborted) {
        const all = await ctx.conn.getAllAsync<{ fileName: string | null }>('SELECT file_name AS fileName FROM artwork_cache WHERE file_name IS NOT NULL');
        const keep = new Set(all.flatMap(row => row.fileName ? [row.fileName] : []));
        await pruneArtworkFiles(ctx.account.id, keep, () => yieldIdle(controller.signal, true)).catch(() => undefined);
      }
      return result;
    } finally {
      if (deadline) clearTimeout(deadline);
      off();
    }
  })().finally(() => {
    if (job === entry) { job = null; useArtworkStore.setState({ running: false }); }
  });
  job = entry;
  return entry.promise;
}

export function scheduleArtworkCheck(): void {
  if (maintenance || launchTimer || job || !active || !networkAllowed() || !context() || Date.now() - lastBackgroundStart < 60_000) return;
  launchTimer = setTimeout(() => {
    launchTimer = null;
    if (maintenance || !active || !networkAllowed() || !context()) return;
    if (useSyncStore.getState().running) { scheduleArtworkCheck(); return; }
    lastBackgroundStart = Date.now();
    void revalidateArtwork(true).catch(() => undefined);
  }, 2_000);
}

/** Settings maintenance owns the caches until its operation has settled. */
export function holdAutomaticArtwork(hold: boolean): void { maintenance = hold; }

/** Call after cancelling refreshes, before clearing other image layers. */
export async function invalidateArtworkCache(): Promise<void> {
  await cancelArtworkCheck();
  await initializeArtwork();
  await flushObserved();
  const ctx = context();
  if (!ctx) throw new Error('Sign in to clear cached artwork.');
  const epoch = Crypto.randomUUID();
  await withWriteLock(async c => {
    if (c !== ctx.conn || !ctx.current()) throw new Error('The account changed.');
    await c.runAsync('UPDATE artwork_cache SET file_name = NULL, digest = NULL, etag = NULL, last_modified = NULL, checked_at = 0, revision = ?', [epoch]);
    await writeMeta(c, 'artworkEpoch', epoch);
  });
  await clearArtworkFiles(ctx.account.id);
  await downloads.clearArtworkCache(ctx.account.id);
  if (!ctx.current()) return;
  useArtworkStore.setState(state => ({ epoch, revisions: new Map(), files: new Map(), version: state.version + 1, error: null, completedAt: null }));
  invalidate('artwork_cache');
}

// Android Auto shows only local files, and the phone is usually locked while driving, when
// revalidateArtwork is paused. Fetch the covers a car page lists that no phone screen has cached.
const CAR_BATCH = 8;
const CAR_RECHECK_MS = 5 * 60_000;
const CAR_RETRY_MS = 30_000;
const carQueue: string[] = [];
const carCheckedUntil = new Map<string, number>();
let carAccount = '';
let carDrain: Promise<void> | null = null;

export function fetchCarArtwork(accountId: string, coverArts: readonly string[]): void {
  if (maintenance || !networkAllowed() || useSession.getState().account?.id !== accountId) return;
  if (carAccount !== accountId) {
    carQueue.length = 0;
    carCheckedUntil.clear();
    carAccount = accountId;
  }
  const now = Date.now();
  if (carCheckedUntil.size > 20_000) {
    for (const [key, until] of carCheckedUntil) if (until <= now) carCheckedUntil.delete(key);
  }
  const fresh: string[] = [];
  for (const cover of coverArts) {
    if (!cover || (carCheckedUntil.get(cover) ?? 0) > now) continue;
    carCheckedUntil.set(cover, Infinity);
    fresh.push(cover);
  }
  if (!fresh.length) return;
  // The page the host just requested is the one on screen, so it goes first.
  carQueue.unshift(...fresh);
  for (const dropped of carQueue.splice(240)) carCheckedUntil.delete(dropped);
  carDrain ??= drainCarArtwork().finally(() => { carDrain = null; });
}

async function drainCarArtwork(): Promise<void> {
  try { await initializeArtwork(); } catch { /* context() below rejects a closed account */ }
  while (carQueue.length) {
    // A newer account's request empties the queue, so each batch belongs to carAccount.
    const accountId = carAccount;
    const ctx = context();
    const ids = carQueue.splice(0, CAR_BATCH);
    if (!ctx || ctx.account.id !== accountId || maintenance || !networkAllowed()) {
      for (const id of [...ids, ...carQueue.splice(0)]) carCheckedUntil.delete(id);
      return;
    }
    const controller = new AbortController();
    const off = onNetworkBlocked(() => controller.abort());
    let changed = false;
    const local = new Set<string>();
    try {
      const records = await withWriteLock(async c => (c === ctx.conn && ctx.current() ? touchArtwork(c, ids, Date.now()) : []));
      const missing = records.filter(record => {
        if (!artworkFile(accountId, record.fileName)) return true;
        local.add(record.coverArt);
        return false;
      });
      if (!missing.length) continue;
      await checkArtwork(missing, {
        current: () => ctx.current() && networkAllowed() && !maintenance,
        now: Date.now,
        revision: Crypto.randomUUID,
        hasFile: () => false,
        fetch: (record, _cached, signal) => fetchArtwork(ctx.account, record.coverArt, null, { signal }),
        digest: sha256Hex,
        store: async (record, bytes, signal) => {
          const name = await writeArtworkFile(accountId, record.coverArt, record.revision, bytes);
          if (!ctx.current() || signal.aborted) { removeArtworkFile(accountId, name); throw new Error('Refresh stopped'); }
          return name;
        },
        save: record => withWriteLock(async c => {
          if (c !== ctx.conn || !ctx.current() || controller.signal.aborted) throw new Error('Refresh stopped');
          await saveArtwork(c, record);
        }),
        // Touched above, so these join the working set and Now Playing can use them offline.
        publish: record => { changed = true; local.add(record.coverArt); publish(record, accountId, true); },
        yield: signal => sleep(20, signal),
        progress: () => undefined,
      }, { signal: controller.signal, background: false });
    } catch {
      // Retain the cooldown below after I/O failures.
    } finally {
      off();
      if (carAccount === accountId) {
        const checkedAt = Date.now();
        for (const id of ids) {
          if (controller.signal.aborted && !local.has(id)) carCheckedUntil.delete(id);
          else carCheckedUntil.set(id, checkedAt + (local.has(id) ? CAR_RECHECK_MS : CAR_RETRY_MS));
        }
      }
      // One invalidation per batch lets the car reload its lists without a refresh per cover.
      if (changed) invalidate('artwork_cache');
    }
  }
}

onNetworkAllowed(scheduleArtworkCheck);
AppState.addEventListener('change', state => {
  active = state === 'active';
  if (active) scheduleArtworkCheck();
  else void cancelArtworkCheck();
});
onBeforeClose(async () => {
  lifecycle++;
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  observed.clear();
  registeredSaved.clear();
  await cancelArtworkCheck();
  await flushing?.catch(() => undefined);
  await initializing?.promise.catch(() => undefined);
  initializing = null;
  lastBackgroundStart = 0;
  useArtworkStore.setState(state => ({ ...initialState(), version: state.version + 1 }));
});
