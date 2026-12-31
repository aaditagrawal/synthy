// Library sync engine (prior-art a.4 + opensubsonic §0.6). Pure: takes a connection and a client, so
// it runs under bun against bun:sqlite. src/db/sync.ts wires it to the session, settings and store.
//
// Full sync pages `search3?query=""` (songs, albums, artists; 500 per page) into a new generation
// `gen`, staging each page in a connection-local temporary table. Only after every request succeeds
// are the staged rows promoted and old generations pruned in one transaction. A failed sync keeps
// the previous snapshot intact. Light refresh (server scan revision unchanged)
// only re-reads starred, playlist headers + changed playlists, and the first
// page of recent/frequent albums to refresh play counts.
import type { Album, Artist, Playlist, ScanStatus, Song } from '@/api/types';
import type { SubsonicClient } from '@/api/client';
import { SubsonicError } from '@/api/errors';
import { completePlaylist } from '@/api/playlistValidation';
import { assertNetworkAllowed } from '@/api/networkPolicy';

import { invalidate, LIBRARY_TABLES, transaction, type SQLiteDatabase } from './core';
import { mapAlbumInfo, mapArtistInfo, normalizeTimestamp } from './mappers';
import {
  mapAlbums,
  mapSongs,
  pruneOlderGenerations,
  prunePlaylists,
  writeAlbumInfo,
  writeAlbums,
  writeArtistInfo,
  writeArtists,
  writeGenres,
  writePlaylistEntries,
  writePlaylists,
  writeSongs,
  updateAlbumYearBounds,
  writeStarred,
} from './repo/library';
import { activeGen, readMeta, readMetaNumber, setStagingGen, writeMeta } from './repo/meta';
import { SyncStage } from './syncStage';

/** The SubsonicClient methods the engine uses (structural, so tests can pass a fake). */
export type SyncClient = Pick<
  SubsonicClient,
  | 'getScanStatus'
  | 'search3'
  | 'getArtists'
  | 'getPlaylists'
  | 'getPlaylist'
  | 'getStarred2'
  | 'getGenres'
  | 'getAlbumList2'
  | 'getAlbum'
  | 'getArtist'
  | 'getArtistInfo2'
  | 'getAlbumInfo2'
>;

export type SyncPhase = 'idle' | 'checking' | 'songs' | 'albums' | 'artists' | 'playlists' | 'starred' | 'genres' | 'done' | 'error';

export interface SyncProgress {
  phase: SyncPhase;
  done: number;
  total?: number;
  error?: string;
  /** ISO time of the last successful sync (full or light). */
  lastSyncedAt?: string;
}

export const PAGE_SIZE = 500;
export const MAX_PAGES = 2_000;
export const PLAYLIST_WORKERS = 4;
export const LIGHT_WINDOW_MS = 6 * 3_600_000;
export const LIGHT_ALBUM_LIST_SIZE = 50;

export interface EngineOptions {
  force?: boolean;
  musicFolderId?: number | null;
  signal?: AbortSignal;
  onProgress?: (p: SyncProgress) => void;
  now?: () => number;
  /** search3 pages kept in flight ahead of the one being written (default PAGES_AHEAD). */
  pagesAhead?: number;
}

export interface SyncOutcome {
  kind: 'full' | 'light';
  /** Why this kind was chosen. */
  reason: string;
  generation: number;
  counts: { songs: number; albums: number; artists: number; playlists: number; playlistEntriesFetched: number; starred: number; genres: number };
  pruned: { songs: number; albums: number; artists: number; playlists: number };
  /** Milliseconds per phase (network + writes). */
  timings: Record<string, number>;
  requests: number;
}

export class SyncError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncError';
  }
}

function abortError(): Error {
  const e = new Error('Sync cancelled.');
  e.name = 'AbortError';
  return e;
}

function checkAbort(signal?: AbortSignal): void {
  assertNetworkAllowed();
  if (signal?.aborted) throw abortError();
}

/** Runs `worker` over `items` with at most `n` in flight; rejects on the first failure. */
export async function pool<T>(items: readonly T[], n: number, worker: (item: T, index: number) => Promise<void>, signal?: AbortSignal): Promise<void> {
  let next = 0;
  let failed = false;
  let failure: unknown;
  const run = async () => {
    while (!failed && next < items.length) {
      try {
        checkAbort(signal);
        const i = next++;
        await worker(items[i], i);
      } catch (e) {
        if (!failed) { failed = true; failure = e; }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, run));
  if (failed) throw failure;
}

export interface PageOptions {
  /** Page size requested from the server; a shorter non-empty page disables speculation. */
  pageSize?: number;
  /** Pages kept in flight beyond the one being processed while pages come back full. */
  ahead?: number;
}

export const PAGES_AHEAD = 2;

/**
 * Pages until an empty page, handing each page to `onPage` in offset order (deduplicated by id).
 * While pages come back full, up to `ahead` further pages are fetched speculatively at
 * `offset + k·pageSize`, so the sync is not bound by one round trip per page. A short page (server
 * cap or end of data) drops speculation and continues from the true offset. A page that adds no
 * unseen id means the server ignores the offset, which fails the sync.
 */
export async function pageAll<T extends { id: string }>(
  fetchPage: (offset: number) => Promise<T[]>,
  onPage: (fresh: T[], seen: number) => Promise<void>,
  signal?: AbortSignal,
  opts: PageOptions = {},
): Promise<number> {
  const pageSize = opts.pageSize ?? PAGE_SIZE;
  const ahead = Math.max(0, opts.ahead ?? 0);
  const seen = new Set<string>();
  const inflight = new Map<number, Promise<T[]>>();
  const request = (offset: number) => {
    if (inflight.has(offset)) return;
    const p = fetchPage(offset);
    p.catch(() => undefined); // surfaced when awaited; avoid an unhandled rejection meanwhile
    inflight.set(offset, p);
  };
  let offset = 0;
  checkAbort(signal);
  request(0);
  for (let page = 0; page < MAX_PAGES; page++) {
    request(offset);
    const items = await inflight.get(offset)!;
    inflight.delete(offset);
    checkAbort(signal);
    if (!Array.isArray(items)) throw new SyncError('The server returned a malformed page while listing the library.');
    if (items.length === 0) return seen.size;
    const fresh: T[] = [];
    for (const it of items) {
      if (!it || typeof it.id !== 'string' || !it.id || seen.has(it.id)) continue;
      seen.add(it.id);
      fresh.push(it);
    }
    if (fresh.length === 0) throw new SyncError('The server repeated a page while listing the library.');
    // Always ask for the next page: servers may cap the page size below what was requested.
    offset += items.length;
    if (items.length >= pageSize) {
      for (let k = 0; k <= ahead; k++) request(offset + k * pageSize);
    } else {
      inflight.clear(); // speculative offsets assumed full pages; results are ignored
      request(offset);
    }
    await onPage(fresh, seen.size);
  }
  throw new SyncError('The library exceeded the safe pagination limit.');
}

interface Ctx {
  conn: SQLiteDatabase;
  client: SyncClient;
  signal?: AbortSignal;
  ahead: number;
  now: () => number;
  report: (p: Omit<SyncProgress, 'lastSyncedAt'>) => void;
  requests: number;
  timings: Record<string, number>;
}

function makeCtx(conn: SQLiteDatabase, client: SyncClient, opts: EngineOptions): Ctx {
  const ctx: Ctx = {
    conn,
    client,
    signal: opts.signal,
    ahead: opts.pagesAhead ?? PAGES_AHEAD,
    now: opts.now ?? Date.now,
    report: (p) => opts.onProgress?.(p),
    requests: 0,
    timings: {},
  };
  return ctx;
}

async function timed<T>(ctx: Ctx, name: string, fn: () => Promise<T>): Promise<T> {
  const t0 = performanceNow();
  try {
    return await fn();
  } finally {
    ctx.timings[name] = (ctx.timings[name] ?? 0) + Math.round(performanceNow() - t0);
  }
}

function performanceNow(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}

function call<T>(ctx: Ctx, fn: (init: { signal?: AbortSignal }) => Promise<T>): Promise<T> {
  checkAbort(ctx.signal);
  ctx.requests++;
  return fn({ signal: ctx.signal });
}

function isKind(e: unknown, ...kinds: SubsonicError['kind'][]): boolean {
  return e instanceof SubsonicError && kinds.includes(e.kind);
}

function albumArtistIdsOf(res: Awaited<ReturnType<SyncClient['getArtists']>>): { ids: Set<string>; artists: Artist[] } {
  const artists: Artist[] = [];
  for (const idx of res?.index ?? []) for (const a of idx?.artist ?? []) if (a?.id) artists.push(a);
  return { ids: new Set(artists.map((a) => a.id)), artists };
}

const validPlaylist = completePlaylist;

// ---------------------------------------------------------------------------------------------

export interface SyncDecision {
  kind: 'full' | 'light';
  reason: string;
  markPendingFull: boolean;
}

/** Pure decision between a full sync and a light refresh. */
export function decideSync(input: {
  force: boolean;
  now: number;
  lastFullSyncAt: number | null;
  prevLastScan: string | null;
  scan: Pick<ScanStatus, 'scanning' | 'lastScan'> | null;
  prevFolder: string | null;
  folder: string;
  pendingFull: boolean;
}): SyncDecision {
  const scanLast = normalizeTimestamp(input.scan?.lastScan) ?? null;
  const scanning = input.scan?.scanning === true;
  if (input.lastFullSyncAt === null) return { kind: 'full', reason: 'never synced', markPendingFull: scanning };
  if ((input.prevFolder ?? '') !== input.folder) return { kind: 'full', reason: 'library selection changed', markPendingFull: scanning };
  if (input.force) return { kind: 'full', reason: 'forced', markPendingFull: scanning };
  if (scanning) return { kind: 'light', reason: 'server is scanning', markPendingFull: true };
  if (input.pendingFull) return { kind: 'full', reason: 'scan finished since last sync', markPendingFull: false };
  if (scanLast !== input.prevLastScan) return { kind: 'full', reason: 'library rescanned', markPendingFull: false };
  // A reliable scan timestamp is the library's revision. Age alone does not invalidate it.
  // Keep a bounded fallback for servers that cannot provide a revision at all.
  if (scanLast === null && input.now - input.lastFullSyncAt > LIGHT_WINDOW_MS) return { kind: 'full', reason: 'server has no library revision; periodic reconciliation', markPendingFull: false };
  return { kind: 'light', reason: 'library unchanged', markPendingFull: false };
}

/** Full or light sync, decided from `getScanStatus` and stored metadata. */
export async function runSync(conn: SQLiteDatabase, client: SyncClient, opts: EngineOptions = {}): Promise<SyncOutcome> {
  const ctx = makeCtx(conn, client, opts);
  ctx.report({ phase: 'checking', done: 0 });
  let scan: ScanStatus | null = null;
  try {
    scan = await timed(ctx, 'checking', () => call(ctx, (init) => client.getScanStatus(init)));
  } catch (e) {
    // Servers without getScanStatus still sync; anything else (offline, auth) fails the sync.
    if (!isKind(e, 'unsupported')) throw e;
  }
  const folder = opts.musicFolderId == null ? '' : String(opts.musicFolderId);
  const decision = decideSync({
    force: opts.force === true,
    now: ctx.now(),
    lastFullSyncAt: await readMetaNumber(conn, 'lastFullSyncAt'),
    prevLastScan: await readMeta(conn, 'lastScan'),
    scan,
    prevFolder: await readMeta(conn, 'musicFolderId'),
    folder,
    pendingFull: (await readMeta(conn, 'pendingFullSync')) === '1',
  });
  return decision.kind === 'full'
    ? fullSync(ctx, scan, decision, opts.musicFolderId ?? null)
    : lightRefresh(ctx, decision, opts.musicFolderId ?? null);
}

async function fullSync(ctx: Ctx, scan: ScanStatus | null, decision: SyncDecision, musicFolderId: number | null): Promise<SyncOutcome> {
  const { conn, client, signal } = ctx;
  const counts: SyncOutcome['counts'] = { songs: 0, albums: 0, artists: 0, playlists: 0, playlistEntriesFetched: 0, starred: 0, genres: 0 };
  const gen = await transaction(async (c) => {
    const g = Math.max((await readMetaNumber(c, 'gen')) ?? 0, (await readMetaNumber(c, 'nextGen')) ?? 0) + 1;
    await writeMeta(c, 'nextGen', g);
    return g;
  }, conn);
  invalidate('meta');
  setStagingGen(conn, gen);
  const stage = new SyncStage(conn);
  try {
    await stage.open();
    // Songs
    const songTotal = scan && scan.count > 0 ? scan.count : undefined;
    ctx.report({ phase: 'songs', done: 0, total: songTotal });
    counts.songs = await timed(ctx, 'songs', () =>
      pageAll<Song>(
        (offset) =>
          call(ctx, (init) =>
            client.search3('', { songCount: PAGE_SIZE, songOffset: offset, albumCount: 0, artistCount: 0, musicFolderId }, init),
          ).then((r) => r.song),
        async (page, seen) => {
          await stage.append('songs', page);
          ctx.report({ phase: 'songs', done: seen, total: songTotal && songTotal >= seen ? songTotal : undefined });
        },
        signal,
        { ahead: ctx.ahead },
      ),
    );

    // Albums (AlbumID3 from search3 is complete enough: no per-album getAlbum during sync)
    ctx.report({ phase: 'albums', done: 0 });
    counts.albums = await timed(ctx, 'albums', () =>
      pageAll<Album>(
        (offset) =>
          call(ctx, (init) =>
            client.search3('', { albumCount: PAGE_SIZE, albumOffset: offset, songCount: 0, artistCount: 0, musicFolderId }, init),
          ).then((r) => r.album),
        async (page, seen) => {
          await stage.append('albums', page);
          ctx.report({ phase: 'albums', done: seen });
        },
        signal,
        { ahead: ctx.ahead },
      ),
    );

    // Artists: every artist (incl. track artists) from search3, album artists flagged via getArtists.
    ctx.report({ phase: 'artists', done: 0 });
    const albumArtists = albumArtistIdsOf(await call(ctx, (init) => client.getArtists(musicFolderId, init)));
    counts.artists = await timed(ctx, 'artists', async () => {
      const n = await pageAll<Artist>(
        (offset) =>
          call(ctx, (init) =>
            client.search3('', { artistCount: PAGE_SIZE, artistOffset: offset, songCount: 0, albumCount: 0, musicFolderId }, init),
          ).then((r) => r.artist),
        async (page, seen) => {
          await stage.append('artists', page);
          ctx.report({ phase: 'artists', done: seen });
        },
        signal,
        { ahead: ctx.ahead },
      );
      return n;
    });

    // Playlists
    const pl = await timed(ctx, 'playlists', () => stagePlaylists(ctx, stage));
    counts.playlists = pl.playlists;
    counts.playlistEntriesFetched = pl.fetched;

    // Starred
    ctx.report({ phase: 'starred', done: 0 });
    const starred = await timed(ctx, 'starred', () => call(ctx, (init) => client.getStarred2(musicFolderId, init)));
    counts.starred = (starred.song?.length ?? 0) + (starred.album?.length ?? 0) + (starred.artist?.length ?? 0);
    ctx.report({ phase: 'starred', done: counts.starred });

    // Genres
    ctx.report({ phase: 'genres', done: 0 });
    const genres = await timed(ctx, 'genres', () => call(ctx, (init) => client.getGenres(init)));
    checkAbort(signal);

    // Promote every page, playlist occurrence and annotation together. A failed SQL write also
    // rolls back the entire promotion. Page-sized inserts stay under SQLite's bind-variable cap.
    const now = ctx.now();
    const pruned = await timed(ctx, 'commit', () =>
      withSyncCache(conn, () => transaction(async (c) => {
        checkAbort(signal);
        await c.runAsync('DELETE FROM mix_catalog');
        for await (const page of stage.pages<Song>('songs')) {
          checkAbort(signal);
          const songs = mapSongs(page, gen);
          await writeSongs(c, songs);
          await c.runAsync(
            'INSERT INTO mix_catalog(song_id, music_folder_id) SELECT value, ? FROM json_each(?)',
            [musicFolderId == null ? null : String(musicFolderId), JSON.stringify(songs.map(song => song.record.id))],
          );
        }
        for await (const page of stage.pages<Album>('albums')) await writeAlbums(c, mapAlbums(page, gen));
        for await (const page of stage.pages<Artist>('artists')) await writeArtists(c, page, gen, albumArtists.ids);
        await writeArtistsMissing(c, albumArtists.artists, gen, albumArtists.ids);
        for await (const page of stage.pages<Playlist>('playlists')) {
          await writePlaylists(c, page, gen);
          for (const p of page) await writePlaylistEntries(c, p.id, (p.entry ?? []).map((s) => s.id), now);
        }
        await writeStarred(c, starred, gen);
        counts.genres = await writeGenres(c, genres, gen);
        const p = await pruneOlderGenerations(c, gen);
        await updateAlbumYearBounds(c);
        await writeMeta(c, 'gen', gen);
        await writeMeta(c, 'lastScan', normalizeTimestamp(scan?.lastScan));
        await writeMeta(c, 'lastFullSyncAt', now);
        await writeMeta(c, 'lastSyncAt', now);
        await writeMeta(c, 'musicFolderId', musicFolderId == null ? null : String(musicFolderId));
        await writeMeta(c, 'pendingFullSync', decision.markPendingFull ? '1' : null);
        await writeMeta(c, 'lastSyncError', null);
        checkAbort(signal);
        return p;
      }, conn)),
    );
    invalidate(...LIBRARY_TABLES);
    ctx.report({ phase: 'done', done: counts.songs });
    return { kind: 'full', reason: decision.reason, generation: gen, counts, pruned, timings: ctx.timings, requests: ctx.requests };
  } finally {
    setStagingGen(conn, null);
    await stage.close();
  }
}

/** Page cache (KiB) for the full-sync commit, which rewrites the songs table and its many indexes. */
export const SYNC_CACHE_KIB = 65_536;

/**
 * Raises the connection's page cache while `fn` runs (1.6–1.9x faster commit measured on a 50k-song
 * library) and restores the previous size afterwards, which also releases the extra pages.
 */
async function withSyncCache<T>(conn: SQLiteDatabase, fn: () => Promise<T>): Promise<T> {
  let prev: number | null = null;
  try {
    const row = await conn.getFirstAsync<{ cache_size: number }>('PRAGMA cache_size');
    if (row && Number.isInteger(row.cache_size)) {
      await conn.execAsync(`PRAGMA cache_size = -${SYNC_CACHE_KIB}`);
      prev = row.cache_size;
    }
  } catch {
    prev = null; // only an optimisation
  }
  try {
    return await fn();
  } finally {
    if (prev !== null) await conn.execAsync(`PRAGMA cache_size = ${prev}`).catch(() => undefined);
  }
}

/** Full sync fetches every playlist; none of its headers or occurrences change before promotion. */
async function stagePlaylists(ctx: Ctx, stage: SyncStage): Promise<{ playlists: number; fetched: number }> {
  ctx.report({ phase: 'playlists', done: 0 });
  const headers = await call(ctx, (init) => ctx.client.getPlaylists(init));
  const ids = new Set<string>();
  for (const p of headers) {
    if (!p?.id || ids.has(p.id)) throw new SyncError('The server listed a missing or repeated playlist id.');
    ids.add(p.id);
  }
  let done = 0;
  await pool(headers, PLAYLIST_WORKERS, async (header) => {
    let p: Playlist;
    try {
      p = await call(ctx, (init) => ctx.client.getPlaylist(header.id, init));
    } catch (e) {
      if (isKind(e, 'notFound')) return; // deleted between the listing and detail request
      throw e;
    }
    if (!validPlaylist(p, header.id) || (p.entry ?? []).some((s) => !s?.id)) {
      throw new SyncError('The server returned a malformed playlist.');
    }
    await stage.append('playlists', [p]);
    done++;
    ctx.report({ phase: 'playlists', done, total: headers.length });
  }, ctx.signal);
  return { playlists: done, fetched: done };
}

async function writeArtistsMissing(c: SQLiteDatabase, artists: Artist[], gen: number, ids: ReadonlySet<string>): Promise<void> {
  if (artists.length === 0) return;
  const existing = await c.getAllAsync<{ id: string }>('SELECT id FROM artists WHERE gen = ?', [gen]);
  const have = new Set(existing.map((r) => r.id));
  const missing = artists.filter((a) => !have.has(a.id));
  if (missing.length > 0) await writeArtists(c, missing, gen, ids);
}

/** Headers for all playlists (pruning deleted ones), entries for new/changed/expired-smart ones. */
async function syncPlaylists(ctx: Ctx, gen: number, opts: { upsertEntrySongs: boolean }): Promise<{ playlists: number; fetched: number }> {
  const { conn, client, signal } = ctx;
  ctx.report({ phase: 'playlists', done: 0 });
  const headers = await call(ctx, (init) => client.getPlaylists(init));
  const seenIds = new Set<string>();
  for (const p of headers) {
    if (!p || typeof p.id !== 'string' || !p.id) throw new SyncError('The server listed a playlist without an id.');
    if (seenIds.has(p.id)) throw new SyncError('The server listed the same playlist twice.');
    seenIds.add(p.id);
  }
  const cached = new Map((await conn.getAllAsync<{ id: string; song_count: number; entries_synced_at: number | null; entries_changed_at: string | null }>(
    "SELECT id, song_count, entries_synced_at, entries_changed_at FROM playlists",
  )).map(row => [row.id, row]));
  const nowIso = new Date(ctx.now()).toISOString();
  const stale = headers.filter(header => {
    const row = cached.get(header.id);
    return !row || row.entries_synced_at === null || row.entries_changed_at !== normalizeTimestamp(header.changed) || row.song_count !== header.songCount ||
      !!header.validUntil && header.validUntil < nowIso;
  });
  const details = new Map<string, Playlist & { entry: Song[] }>();
  const deleted = new Set<string>();
  await pool(stale, PLAYLIST_WORKERS, async header => {
    try {
      const detail = await call(ctx, init => client.getPlaylist(header.id, init));
      if (!validPlaylist(detail, header.id)) throw new SyncError("The server returned a malformed playlist.");
      details.set(header.id, detail);
    } catch (e) {
      if (isKind(e, "notFound")) deleted.add(header.id);
      else throw e;
    }
  }, signal);
  // Validate every changed detail before atomically promoting any playlist header or occurrence.
  await transaction(async c => {
    const validHeaders = headers.filter(header => !deleted.has(header.id));
    const ids = await writePlaylists(c, validHeaders, gen);
    await prunePlaylists(c, ids);
    for (const detail of details.values()) {
      await writePlaylists(c, [detail], gen);
      if (opts.upsertEntrySongs) await writeSongs(c, mapSongs(detail.entry ?? [], gen));
      await writePlaylistEntries(c, detail.id, (detail.entry ?? []).map(song => song.id), ctx.now());
    }
  }, conn);
  const done = details.size;
  ctx.report({ phase: "playlists", done, total: stale.length });
  invalidate('playlists', 'playlist_entries', ...(opts.upsertEntrySongs ? (['songs'] as const) : []));
  return { playlists: headers.length, fetched: done };
}

async function lightRefresh(ctx: Ctx, decision: SyncDecision, musicFolderId: number | null): Promise<SyncOutcome> {
  const { conn, client } = ctx;
  const gen = await activeGen(conn);
  const counts: SyncOutcome['counts'] = { songs: 0, albums: 0, artists: 0, playlists: 0, playlistEntriesFetched: 0, starred: 0, genres: 0 };

  ctx.report({ phase: 'starred', done: 0 });
  const starred = await timed(ctx, 'starred', () => call(ctx, (init) => client.getStarred2(musicFolderId, init)));
  await transaction((c) => writeStarred(c, starred, gen), conn);
  counts.starred = (starred.song?.length ?? 0) + (starred.album?.length ?? 0) + (starred.artist?.length ?? 0);
  invalidate('songs', 'albums', 'artists', 'starred');

  const pl = await timed(ctx, 'playlists', () => syncPlaylists(ctx, gen, { upsertEntrySongs: true }));
  counts.playlists = pl.playlists;
  counts.playlistEntriesFetched = pl.fetched;

  // Play counts / last played: first page of recent and frequent albums.
  ctx.report({ phase: 'albums', done: 0 });
  const [recent, frequent] = await timed(ctx, 'albums', () =>
    Promise.all([
      call(ctx, (init) => client.getAlbumList2('recent', { size: LIGHT_ALBUM_LIST_SIZE, musicFolderId }, init)),
      call(ctx, (init) => client.getAlbumList2('frequent', { size: LIGHT_ALBUM_LIST_SIZE, musicFolderId }, init)),
    ]),
  );
  const albums = mapAlbums([...recent, ...frequent], gen);
  const now = ctx.now();
  await transaction(async (c) => {
    counts.albums = await writeAlbums(c, albums);
    await writeMeta(c, 'lastSyncAt', now);
    if (decision.markPendingFull) await writeMeta(c, 'pendingFullSync', '1');
    await writeMeta(c, 'lastSyncError', null);
  }, conn);
  invalidate('albums', 'meta');
  ctx.report({ phase: 'done', done: counts.albums });
  return {
    kind: 'light',
    reason: decision.reason,
    generation: gen,
    counts,
    pruned: { songs: 0, albums: 0, artists: 0, playlists: 0 },
    timings: ctx.timings,
    requests: ctx.requests,
  };
}

// ---------------------------------------------------------------------------------------------
// Targeted refreshes (detail screens)

/** getPlaylist -> header + ordered entries (+ entry songs). A playlist gone on the server is removed. */
export async function refreshPlaylistWith(conn: SQLiteDatabase, client: SyncClient, id: string, signal?: AbortSignal): Promise<void> {
  checkAbort(signal);
  let p: Playlist & { entry: Song[] };
  try {
    p = await client.getPlaylist(id, { signal });
  } catch (e) {
    if (isKind(e, 'notFound')) {
      await transaction(async (c) => {
        await c.runAsync('DELETE FROM playlist_entries WHERE playlist_id = ?', [id]);
        await c.runAsync('DELETE FROM playlists WHERE id = ?', [id]);
      }, conn);
      invalidate('playlists', 'playlist_entries');
    }
    throw e;
  }
  if (!validPlaylist(p, id)) throw new SyncError('The server returned a different playlist than requested.');
  const entries = (p.entry ?? []).filter((s) => s && typeof s.id === 'string' && s.id);
  await transaction(async (c) => {
    const gen = await activeGen(c);
    await writePlaylists(c, [p], gen);
    await writeSongs(c, mapSongs(entries, gen));
    await writePlaylistEntries(
      c,
      id,
      entries.map((s) => s.id),
      Date.now(),
    );
  }, conn);
  invalidate('playlists', 'playlist_entries', 'songs');
}

/** getAlbum -> album (disc titles etc.) + its songs. An album gone on the server is removed. */
export async function refreshAlbumWith(
  conn: SQLiteDatabase,
  client: SyncClient,
  id: string,
  opts: { info?: boolean; signal?: AbortSignal } = {},
): Promise<void> {
  checkAbort(opts.signal);
  let album: Album & { song: Song[] };
  try {
    album = await client.getAlbum(id, { signal: opts.signal });
  } catch (e) {
    if (isKind(e, 'notFound')) {
      await transaction(async (c) => {
        await c.runAsync('DELETE FROM songs WHERE album_id = ?', [id]);
        await c.runAsync('DELETE FROM albums WHERE id = ?', [id]);
        await c.runAsync('DELETE FROM album_artists WHERE album_id = ?', [id]);
        await c.runAsync('DELETE FROM album_genres WHERE album_id = ?', [id]);
      }, conn);
      invalidate('albums', 'songs');
    }
    throw e;
  }
  if (!album || album.id !== id) throw new SyncError('The server returned a different album than requested.');
  const info = opts.info
    ? await client.getAlbumInfo2(id, { signal: opts.signal }).catch((e: unknown) => {
        if (isKind(e, 'notFound', 'unsupported', 'server')) return null;
        throw e;
      })
    : null;
  await transaction(async (c) => {
    const gen = await activeGen(c);
    await writeAlbums(c, mapAlbums([album], gen));
    const songs = mapSongs(album.song ?? [], gen);
    await writeSongs(c, songs);
    // Songs that left the album on the server.
    const keep = songs.map((s) => s.record.id as string);
    await c.runAsync(
      `DELETE FROM songs WHERE album_id = ? AND id NOT IN (SELECT value FROM json_each(?))`,
      [id, JSON.stringify(keep)],
    );
    await c.runAsync('UPDATE albums SET detail_synced_at = ? WHERE id = ?', [Date.now(), id]);
    await updateAlbumYearBounds(c, [id]);
    if (info) await writeAlbumInfo(c, mapAlbumInfo(id, info, Date.now()));
  }, conn);
  invalidate('albums', 'songs', ...(info ? (['album_info'] as const) : []));
}

/** getArtist (+ albums) and getArtistInfo2 (biography, similar artists, images). */
export async function refreshArtistWith(conn: SQLiteDatabase, client: SyncClient, id: string, signal?: AbortSignal): Promise<void> {
  checkAbort(signal);
  const [artistRes, infoRes] = await Promise.allSettled([client.getArtist(id, { signal }), client.getArtistInfo2(id, 20, { signal })]);
  if (artistRes.status === 'rejected') {
    const e = artistRes.reason;
    if (isKind(e, 'notFound')) {
      await transaction(async (c) => {
        await c.runAsync('DELETE FROM artists WHERE id = ?', [id]);
        await c.runAsync('DELETE FROM artist_info WHERE artist_id = ?', [id]);
      }, conn);
      invalidate('artists', 'artist_info');
    }
    throw e;
  }
  const artist = artistRes.value;
  if (!artist || artist.id !== id) throw new SyncError('The server returned a different artist than requested.');
  // Artist info comes from external agents and may fail independently; keep the old copy then.
  const info = infoRes.status === 'fulfilled' ? infoRes.value : null;
  if (infoRes.status === 'rejected' && !isKind(infoRes.reason, 'notFound', 'unsupported', 'server', 'network', 'invalid')) {
    throw infoRes.reason;
  }
  await transaction(async (c) => {
    const gen = await activeGen(c);
    await writeArtists(c, [artist], gen);
    if (Array.isArray(artist.album) && artist.album.length > 0) {
      await c.runAsync('UPDATE artists SET is_album_artist = 1 WHERE id = ?', [id]);
      await writeAlbums(c, mapAlbums(artist.album, gen));
    }
    if (info) await writeArtistInfo(c, mapArtistInfo(id, info, Date.now()));
  }, conn);
  invalidate('artists', 'albums', ...(info ? (['artist_info'] as const) : []));
}
