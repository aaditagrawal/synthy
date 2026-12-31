// Generic persistence for the downloads module: one row per song plus collection pins. The engine
// (src/downloads) owns the state machine; this file only stores what it is told.
import { db, invalidate, transaction, withWriteLock, type SQLiteDatabase } from '../core';
import { parseJson } from '../mappers';
import { chunk, placeholders } from '../sql';

export type DownloadRowStatus = 'queued' | 'downloading' | 'ready' | 'failed' | 'cancelled' | 'paused';
export type PinKind = 'album' | 'playlist' | 'liked';

/** The mix projection depends on READY membership. Status/progress writes that do not change it
 * must not cause the catalog to be re-read. Call under the same lock as the following write. */
export async function changesReadyMembership(conn: SQLiteDatabase, patches: readonly { songId: string; status?: string }[]): Promise<boolean> {
  const explicit = patches.filter((p) => p.status !== undefined);
  if (!explicit.length) return false;
  const rows = await conn.getAllAsync<{ song_id: string }>(
    "SELECT song_id FROM downloads WHERE status = 'ready' AND song_id IN (SELECT value FROM json_each(?))",
    [JSON.stringify(explicit.map((p) => p.songId))],
  );
  const ready = new Set(rows.map((r) => r.song_id));
  return explicit.some((p) => ready.has(p.songId) !== (p.status === 'ready'));
}

export interface DownloadRow {
  songId: string;
  status: DownloadRowStatus;
  /** Rendition key (e.g. 'original', 'opus160'); a mismatch with settings means re-download. */
  qualityKey: string;
  fileUri: string | null;
  artUri: string | null;
  bytes: number;
  totalBytes: number | null;
  error: string | null;
  attempts: number;
  /** Epoch ms of the next automatic retry, or null. */
  retryAt: number | null;
  createdAt: number;
  updatedAt: number;
  /** Pin keys (`album:<id>`, `playlist:<id>`, `liked:`) that require this song. */
  pinnedBy: string[];
}

/** Fields accepted by `upsertDownload`; omitted fields keep their stored value (defaults on insert). */
export type DownloadPatch = { songId: string } & Partial<Omit<DownloadRow, 'songId' | 'createdAt' | 'updatedAt'>>;

export interface PinRow {
  kind: PinKind;
  refId: string;
  createdAt: number;
}

interface DownloadDbRow {
  song_id: string;
  status: string;
  quality_key: string;
  file_uri: string | null;
  art_uri: string | null;
  bytes: number;
  total_bytes: number | null;
  error: string | null;
  attempts: number;
  retry_at: number | null;
  created_at: number;
  updated_at: number;
  pinned_by_json: string;
}

function toRow(r: DownloadDbRow): DownloadRow {
  return {
    songId: r.song_id,
    status: r.status as DownloadRowStatus,
    qualityKey: r.quality_key,
    fileUri: r.file_uri,
    artUri: r.art_uri,
    bytes: r.bytes,
    totalBytes: r.total_bytes,
    error: r.error,
    attempts: r.attempts,
    retryAt: r.retry_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    pinnedBy: parseJson<string[]>(r.pinned_by_json, []),
  };
}

export function pinKey(kind: PinKind, refId: string): string {
  return `${kind}:${refId}`;
}

const PATCH_COLUMNS: [keyof DownloadPatch, string][] = [
  ['status', 'status'],
  ['qualityKey', 'quality_key'],
  ['fileUri', 'file_uri'],
  ['artUri', 'art_uri'],
  ['bytes', 'bytes'],
  ['totalBytes', 'total_bytes'],
  ['error', 'error'],
  ['attempts', 'attempts'],
  ['retryAt', 'retry_at'],
  ['pinnedBy', 'pinned_by_json'],
];

function patchValue(key: keyof DownloadPatch, p: DownloadPatch): string | number | null {
  const v = p[key];
  if (key === 'pinnedBy') return JSON.stringify([...new Set((v as string[] | undefined) ?? [])]);
  return (v as string | number | null | undefined) ?? null;
}

async function upsertOne(conn: ReturnType<typeof db>, p: DownloadPatch, now: number): Promise<void> {
  const present = PATCH_COLUMNS.filter(([k]) => p[k] !== undefined);
  const cols = ['song_id', 'status', 'created_at', 'updated_at', ...present.filter(([k]) => k !== 'status').map(([, c]) => c)];
  const values: (string | number | null)[] = [
    p.songId,
    p.status ?? 'queued',
    now,
    now,
    ...present.filter(([k]) => k !== 'status').map(([k]) => patchValue(k, p)),
  ];
  const updates = ['updated_at = excluded.updated_at', ...present.map(([, c]) => `${c} = excluded.${c}`)];
  await conn.runAsync(
    `INSERT INTO downloads (${cols.join(',')}) VALUES (${placeholders(cols.length)})
     ON CONFLICT(song_id) DO UPDATE SET ${updates.join(', ')}`,
    values,
  );
}

/** Inserts or patches one row. */
export async function upsertDownload(patch: DownloadPatch): Promise<void> {
  const changed = await withWriteLock(async (conn) => {
    const changed = await changesReadyMembership(conn, [patch]);
    await upsertOne(conn, patch, Date.now());
    return changed;
  });
  invalidate('downloads');
  // READY membership is the only thing song/album/playlist readers see of a download row.
  if (changed) invalidate('downloaded');
  if (patch.artUri !== undefined) invalidate('artwork_cache');
}

/** Inserts or patches many rows in one transaction. */
export async function upsertDownloads(patches: readonly DownloadPatch[]): Promise<void> {
  if (patches.length === 0) return;
  const now = Date.now();
  const changed = await transaction(async (conn) => {
    const changed = await changesReadyMembership(conn, patches);
    for (const p of patches) await upsertOne(conn, p, now);
    return changed;
  });
  invalidate('downloads');
  if (changed) invalidate('downloaded');
  if (patches.some(p => p.artUri !== undefined)) invalidate('artwork_cache');
}

export async function getDownload(songId: string): Promise<DownloadRow | null> {
  const r = await db().getFirstAsync<DownloadDbRow>('SELECT * FROM downloads WHERE song_id = ?', [songId]);
  return r ? toRow(r) : null;
}

export async function getDownloads(songIds: readonly string[]): Promise<DownloadRow[]> {
  if (songIds.length === 0) return [];
  const rows = await db().getAllAsync<DownloadDbRow>(
    'SELECT d.* FROM json_each(?) j JOIN downloads d ON d.song_id = j.value ORDER BY j.key',
    [JSON.stringify([...new Set(songIds)])],
  );
  return rows.map(toRow);
}

/** Rows filtered by status (all when omitted), oldest first (queue order). */
export async function listDownloads(
  opts: { status?: DownloadRowStatus | DownloadRowStatus[]; limit?: number; offset?: number } = {},
): Promise<DownloadRow[]> {
  const statuses = opts.status === undefined ? [] : Array.isArray(opts.status) ? opts.status : [opts.status];
  const where = statuses.length ? `WHERE status IN (${placeholders(statuses.length)})` : '';
  const rows = await db().getAllAsync<DownloadDbRow>(
    `SELECT * FROM downloads ${where} ORDER BY created_at ASC, song_id ASC LIMIT ? OFFSET ?`,
    [...statuses, opts.limit && opts.limit > 0 ? opts.limit : 1_000_000, opts.offset ?? 0],
  );
  return rows.map(toRow);
}

export async function deleteDownloads(songIds: readonly string[]): Promise<void> {
  if (songIds.length === 0) return;
  await transaction(async (conn) => {
    for (const part of chunk([...songIds], 900)) {
      await conn.runAsync(`DELETE FROM downloads WHERE song_id IN (${placeholders(part.length)})`, part);
    }
  });
  invalidate('downloads', 'downloaded');
}

export async function deleteAllDownloads(): Promise<void> {
  await transaction(async (conn) => {
    await conn.runAsync('DELETE FROM downloads');
    await conn.runAsync('DELETE FROM download_pins');
  });
  invalidate('downloads', 'download_pins', 'downloaded');
}

export interface DownloadStats {
  byStatus: Record<DownloadRowStatus, number>;
  readyBytes: number;
}

export async function downloadStats(): Promise<DownloadStats> {
  const rows = await db().getAllAsync<{ status: string; n: number; b: number | null }>(
    'SELECT status, COUNT(*) AS n, SUM(bytes) AS b FROM downloads GROUP BY status',
  );
  const byStatus: Record<DownloadRowStatus, number> = { queued: 0, downloading: 0, ready: 0, failed: 0, cancelled: 0, paused: 0 };
  let readyBytes = 0;
  for (const r of rows) {
    if (r.status in byStatus) byStatus[r.status as DownloadRowStatus] = r.n;
    if (r.status === 'ready') readyBytes = r.b ?? 0;
  }
  return { byStatus, readyBytes };
}

/** READY counts for a set of songs (collection progress). */
export async function readyCount(songIds: readonly string[]): Promise<number> {
  if (songIds.length === 0) return 0;
  const r = await db().getFirstAsync<{ n: number }>(
    "SELECT COUNT(DISTINCT d.song_id) AS n FROM json_each(?) j JOIN downloads d ON d.song_id = j.value WHERE d.status = 'ready'",
    [JSON.stringify(songIds)],
  );
  return r?.n ?? 0;
}

// Pins ---------------------------------------------------------------------------------------

export async function addPin(kind: PinKind, refId: string): Promise<void> {
  await withWriteLock((conn) =>
    conn.runAsync('INSERT OR IGNORE INTO download_pins (kind, ref_id, created_at) VALUES (?, ?, ?)', [kind, refId, Date.now()]),
  );
  invalidate('download_pins');
}

export async function removePin(kind: PinKind, refId: string): Promise<void> {
  await withWriteLock((conn) => conn.runAsync('DELETE FROM download_pins WHERE kind = ? AND ref_id = ?', [kind, refId]));
  invalidate('download_pins');
}

export async function listPins(): Promise<PinRow[]> {
  const rows = await db().getAllAsync<{ kind: string; ref_id: string; created_at: number }>(
    'SELECT kind, ref_id, created_at FROM download_pins ORDER BY created_at ASC',
  );
  return rows.map((r) => ({ kind: r.kind as PinKind, refId: r.ref_id, createdAt: r.created_at }));
}

export async function hasPin(kind: PinKind, refId: string): Promise<boolean> {
  const r = await db().getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM download_pins WHERE kind = ? AND ref_id = ?', [kind, refId]);
  return (r?.n ?? 0) > 0;
}
