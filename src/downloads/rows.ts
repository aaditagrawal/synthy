// SQL for the `downloads` and `download_pins` tables (owned by the downloads module) plus the few
// library reads the engine needs (song file facts, collection membership, collection artwork).
// Every write goes through `withWriteLock`/`transaction` so it never lands inside a running sync
// transaction, and every call checks that the open database still belongs to the engine's account.
import type { SQLiteDatabase } from 'expo-sqlite';

import { currentAccountId, db, invalidate, transaction, withWriteLock } from '@/db/database';
import { changesReadyMembership } from '@/db/repo/downloads';

import {
  isFailureKind,
  parsePinnedBy,
  type DownloadStatus,
  type FailureKind,
  type PinKind,
} from './policy';

export interface DownloadRow {
  songId: string;
  status: DownloadStatus;
  /** `qualityKey()` of the rendition (e.g. `original`, `opus-160`). */
  qualityKey: string;
  /** Path relative to the account root (`music/<file>`); null until READY. */
  fileUri: string | null;
  /** Path relative to the account root (`art/<file>`), when artwork was saved. */
  artUri: string | null;
  bytes: number;
  totalBytes: number | null;
  error: FailureKind | null;
  attempts: number;
  retryAt: number | null;
  createdAt: number;
  updatedAt: number;
  pinnedBy: string[];
}

interface RawDownloadRow {
  song_id: string;
  status: string;
  quality_key: string;
  file_uri: string | null;
  art_uri: string | null;
  bytes: number | null;
  total_bytes: number | null;
  error: string | null;
  attempts: number | null;
  retry_at: number | null;
  created_at: number;
  updated_at: number;
  pinned_by_json: string | null;
}

const STATUSES: ReadonlySet<string> = new Set(['queued', 'downloading', 'ready', 'failed', 'cancelled', 'paused']);

/** Thrown when the account database changed under a running operation. */
export class StaleAccountError extends Error {
  constructor() {
    super('The library database changed while downloads were working.');
    this.name = 'StaleAccountError';
  }
}

function connFor(accountId: string): SQLiteDatabase {
  if (currentAccountId() !== accountId) throw new StaleAccountError();
  return db();
}

function assertAccount(accountId: string): void {
  if (currentAccountId() !== accountId) throw new StaleAccountError();
}

/** A cover is durable only while a READY song (or its album) still needs it. */
export async function artworkNeeded(accountId: string, coverArt: string): Promise<boolean> {
  const conn = connFor(accountId);
  const row = await conn.getFirstAsync<{ present: number }>(`SELECT 1 AS present FROM downloads d
    JOIN songs s ON s.id = d.song_id LEFT JOIN albums a ON a.id = s.album_id
    WHERE d.status = 'ready' AND (s.cover_art = ? OR a.cover_art = ?) LIMIT 1`, [coverArt, coverArt]);
  assertAccount(accountId);
  return !!row;
}

function fromRaw(r: RawDownloadRow): DownloadRow {
  return {
    songId: r.song_id,
    status: (STATUSES.has(r.status) ? r.status : 'failed') as DownloadStatus,
    qualityKey: r.quality_key ?? '',
    fileUri: r.file_uri,
    artUri: r.art_uri,
    bytes: r.bytes ?? 0,
    totalBytes: r.total_bytes,
    // Unknown statuses or error codes (older builds) surface as "download it again".
    error: !STATUSES.has(r.status) ? 'notRetryable' : isFailureKind(r.error) ? r.error : r.error ? 'interrupted' : null,
    attempts: r.attempts ?? 0,
    retryAt: r.retry_at,
    createdAt: Number(r.created_at) || 0,
    updatedAt: Number(r.updated_at) || 0,
    pinnedBy: parsePinnedBy(r.pinned_by_json),
  };
}

function params(r: DownloadRow): (string | number | null)[] {
  return [
    r.songId,
    r.status,
    r.qualityKey,
    r.fileUri,
    r.artUri,
    Math.max(0, Math.round(r.bytes)),
    r.totalBytes,
    r.error,
    r.attempts,
    r.retryAt,
    r.createdAt,
    r.updatedAt,
    JSON.stringify(r.pinnedBy),
  ];
}

const UPSERT = `INSERT INTO downloads (song_id, status, quality_key, file_uri, art_uri, bytes, total_bytes, error,
  attempts, retry_at, created_at, updated_at, pinned_by_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(song_id) DO UPDATE SET status = excluded.status, quality_key = excluded.quality_key,
  file_uri = excluded.file_uri, art_uri = excluded.art_uri, bytes = excluded.bytes, total_bytes = excluded.total_bytes,
  error = excluded.error, attempts = excluded.attempts, retry_at = excluded.retry_at, created_at = excluded.created_at,
  updated_at = excluded.updated_at, pinned_by_json = excluded.pinned_by_json`;

/** Every download row in enqueue order. */
export async function loadRows(accountId: string): Promise<DownloadRow[]> {
  const raw = await connFor(accountId).getAllAsync<RawDownloadRow>(
    'SELECT * FROM downloads ORDER BY created_at, rowid',
  );
  return raw.map(fromRaw);
}

/** Inserts or replaces rows in one transaction. */
export async function saveRows(accountId: string, rows: readonly DownloadRow[]): Promise<void> {
  if (rows.length === 0) return;
  assertAccount(accountId);
  let readyChanged = false;
  if (rows.length === 1) {
    await withWriteLock(async (conn) => {
      assertAccount(accountId);
      readyChanged = await changesReadyMembership(conn, rows);
      await conn.runAsync(UPSERT, params(rows[0]));
    });
  } else {
    await transaction(async (conn) => {
      assertAccount(accountId);
      readyChanged = await changesReadyMembership(conn, rows);
      const stmt = await conn.prepareAsync(UPSERT);
      try {
        for (const r of rows) await stmt.executeAsync(params(r));
      } finally {
        await stmt.finalizeAsync();
      }
    });
  }
  invalidate('downloads');
  if (readyChanged) invalidate('downloaded');
}

const CHUNK = 400;

function chunks<T>(items: readonly T[], size = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function placeholders(n: number): string {
  return new Array(n).fill('?').join(', ');
}

export async function deleteRows(accountId: string, songIds: readonly string[]): Promise<void> {
  if (songIds.length === 0) return;
  assertAccount(accountId);
  await transaction(async (conn) => {
    assertAccount(accountId);
    for (const part of chunks(songIds)) {
      await conn.runAsync(`DELETE FROM downloads WHERE song_id IN (${placeholders(part.length)})`, part);
    }
  });
  invalidate('downloads', 'downloaded');
}

export async function deleteAllRowsAndPins(accountId: string): Promise<void> {
  assertAccount(accountId);
  await transaction(async (conn) => {
    assertAccount(accountId);
    await conn.runAsync('DELETE FROM downloads');
    await conn.runAsync('DELETE FROM download_pins');
  });
  invalidate('downloads', 'download_pins', 'downloaded');
}

// ---------------------------------------------------------------------------------------------
// Pins

export interface PinRow {
  kind: PinKind;
  refId: string;
  createdAt: number;
}

export async function loadPins(accountId: string): Promise<PinRow[]> {
  const raw = await connFor(accountId).getAllAsync<{ kind: string; ref_id: string; created_at: number }>(
    'SELECT kind, ref_id, created_at FROM download_pins ORDER BY created_at',
  );
  const out: PinRow[] = [];
  for (const r of raw) {
    if (r.kind === 'album' || r.kind === 'playlist' || r.kind === 'liked') {
      out.push({ kind: r.kind, refId: r.ref_id, createdAt: Number(r.created_at) || 0 });
    }
  }
  return out;
}

export async function insertPin(accountId: string, kind: PinKind, refId: string, at: number): Promise<void> {
  assertAccount(accountId);
  await withWriteLock(async (conn) => {
    assertAccount(accountId);
    await conn.runAsync('INSERT OR IGNORE INTO download_pins (kind, ref_id, created_at) VALUES (?, ?, ?)', [kind, refId, at]);
  });
  invalidate('download_pins');
}

export async function deletePin(accountId: string, kind: PinKind, refId: string): Promise<void> {
  assertAccount(accountId);
  await withWriteLock(async (conn) => {
    assertAccount(accountId);
    await conn.runAsync('DELETE FROM download_pins WHERE kind = ? AND ref_id = ?', [kind, refId]);
  });
  invalidate('download_pins');
}

// ---------------------------------------------------------------------------------------------
// Engine settings persisted per account

const PAUSED_KEY = 'downloads.paused';

export async function loadPausedFlag(accountId: string): Promise<boolean> {
  const row = await connFor(accountId).getFirstAsync<{ value: string | null }>('SELECT value FROM meta WHERE key = ?', [
    PAUSED_KEY,
  ]);
  return row?.value === '1';
}

export async function savePausedFlag(accountId: string, paused: boolean): Promise<void> {
  assertAccount(accountId);
  await withWriteLock(async (conn) => {
    assertAccount(accountId);
    await conn.runAsync('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', [PAUSED_KEY, paused ? '1' : '0']);
  });
  invalidate('meta');
}

// ---------------------------------------------------------------------------------------------
// Library reads

/** What the engine needs to know about a song to save it. */
export interface SongFacts {
  id: string;
  suffix: string;
  contentType: string;
  size: number;
  coverArt: string;
  albumId: string;
  /** Seconds; used to estimate progress for transcodes sent without a length. */
  duration: number;
}

export async function songFacts(accountId: string, ids: readonly string[]): Promise<Map<string, SongFacts>> {
  const out = new Map<string, SongFacts>();
  if (ids.length === 0) return out;
  const conn = connFor(accountId);
  for (const part of chunks([...new Set(ids)])) {
    const rows = await conn.getAllAsync<{
      id: string;
      suffix: string;
      content_type: string;
      size: number;
      cover_art: string;
      album_id: string;
      duration: number;
    }>(
      `SELECT id, suffix, content_type, size, cover_art, album_id, duration FROM songs WHERE id IN (${placeholders(part.length)})`,
      part,
    );
    for (const r of rows) {
      out.set(r.id, {
        id: r.id,
        suffix: r.suffix ?? '',
        contentType: r.content_type ?? '',
        size: r.size ?? 0,
        coverArt: r.cover_art ?? '',
        albumId: r.album_id ?? '',
        duration: r.duration ?? 0,
      });
    }
  }
  return out;
}

/** albumId → album coverArt id (albums carry hashed ids distinct from per-song `mf-` ids). */
export async function albumCoverArts(accountId: string, albumIds: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const unique = [...new Set(albumIds.filter(Boolean))];
  if (unique.length === 0) return out;
  const conn = connFor(accountId);
  for (const part of chunks(unique)) {
    const rows = await conn.getAllAsync<{ id: string; cover_art: string }>(
      `SELECT id, cover_art FROM albums WHERE id IN (${placeholders(part.length)})`,
      part,
    );
    for (const r of rows) if (r.cover_art) out.set(r.id, r.cover_art);
  }
  return out;
}

/** Song ids of a collection in display order (playlists may repeat a song). */
export async function collectionSongIds(accountId: string, kind: PinKind, id: string): Promise<string[]> {
  const conn = connFor(accountId);
  if (kind === 'album') {
    const rows = await conn.getAllAsync<{ id: string }>(
      'SELECT id FROM songs WHERE album_id = ? ORDER BY disc, track, sort_title',
      [id],
    );
    return rows.map((r) => r.id);
  }
  if (kind === 'playlist') {
    const rows = await conn.getAllAsync<{ song_id: string }>(
      'SELECT song_id FROM playlist_entries WHERE playlist_id = ? ORDER BY position',
      [id],
    );
    return rows.map((r) => r.song_id);
  }
  const rows = await conn.getAllAsync<{ id: string }>(
    'SELECT id FROM songs WHERE starred_at IS NOT NULL ORDER BY starred_at DESC',
  );
  return rows.map((r) => r.id);
}

/** coverArt id of the collection itself (album or playlist artwork), if any. */
export async function collectionCoverArt(accountId: string, kind: PinKind, id: string): Promise<string | null> {
  if (kind === 'liked') return null;
  const table = kind === 'album' ? 'albums' : 'playlists';
  const row = await connFor(accountId).getFirstAsync<{ cover_art: string }>(
    `SELECT cover_art FROM ${table} WHERE id = ?`,
    [id],
  );
  return row?.cover_art || null;
}

/**
 * True when the library knows the collection well enough to reconcile it: the album row exists, the
 * playlist's entries were fetched, or (liked) the library has been synced at all. Reconciling
 * against an unsynced or half-loaded library must never delete downloads.
 */
export async function collectionExists(accountId: string, kind: PinKind, id: string): Promise<boolean> {
  const conn = connFor(accountId);
  if (kind === 'album') {
    return (await conn.getFirstAsync<{ one: number }>('SELECT 1 AS one FROM albums WHERE id = ?', [id])) !== null;
  }
  if (kind === 'playlist') return playlistEntriesSynced(accountId, id);
  return (await conn.getFirstAsync<{ one: number }>('SELECT 1 AS one FROM songs LIMIT 1')) !== null;
}

/** False when the playlist's entries were never fetched (only its header is in the library). */
export async function playlistEntriesSynced(accountId: string, id: string): Promise<boolean> {
  const row = await connFor(accountId).getFirstAsync<{ entries_synced_at: number | null }>(
    'SELECT entries_synced_at FROM playlists WHERE id = ?',
    [id],
  );
  return row?.entries_synced_at != null;
}
