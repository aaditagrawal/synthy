// Key/value metadata stored next to the library (sync generation, last scan, timestamps).
import { db, invalidate, withWriteLock, type SQLiteDatabase } from '../core';

export type MetaKey =
  | 'gen'
  | 'nextGen'
  | 'lastScan'
  | 'lastFullSyncAt'
  | 'lastSyncAt'
  | 'lastSyncError'
  | 'musicFolderId'
  | 'serverVersion'
  | 'pendingFullSync'
  | 'artworkEpoch';

export async function readMeta(conn: SQLiteDatabase, key: MetaKey): Promise<string | null> {
  const row = await conn.getFirstAsync<{ value: string | null }>('SELECT value FROM meta WHERE key = ?', [key]);
  return row?.value ?? null;
}

export async function writeMeta(conn: SQLiteDatabase, key: MetaKey, value: string | number | null): Promise<void> {
  if (value === null) {
    await conn.runAsync('DELETE FROM meta WHERE key = ?', [key]);
  } else {
    await conn.runAsync('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [
      key,
      String(value),
    ]);
  }
}

export function getMeta(key: MetaKey): Promise<string | null> {
  return readMeta(db(), key);
}

export async function setMeta(key: MetaKey, value: string | number | null): Promise<void> {
  await withWriteLock((conn) => writeMeta(conn, key, value));
  invalidate('meta');
}

export async function readMetaNumber(conn: SQLiteDatabase, key: MetaKey): Promise<number | null> {
  const v = await readMeta(conn, key);
  if (v === null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// Generation being staged by a running full sync. Writes made meanwhile (refreshAlbum, playlist
// saves) stamp rows with it so the sync's final prune does not delete them.
let stagingGen: { conn: SQLiteDatabase; gen: number } | null = null;

export function setStagingGen(conn: SQLiteDatabase, gen: number | null): void {
  stagingGen = gen === null ? null : { conn, gen };
}

/** Generation new library rows should carry right now. */
export async function activeGen(conn: SQLiteDatabase): Promise<number> {
  if (stagingGen && stagingGen.conn === conn) return stagingGen.gen;
  return (await readMetaNumber(conn, 'gen')) ?? 0;
}

/** Snapshot of sync bookkeeping for UI ("Last synced …"). */
export interface SyncMeta {
  generation: number;
  lastFullSyncAt: number | null;
  lastSyncAt: number | null;
  lastScan: string | null;
}

export async function getSyncMeta(): Promise<SyncMeta> {
  const conn = db();
  const rows = await conn.getAllAsync<{ key: string; value: string | null }>(
    "SELECT key, value FROM meta WHERE key IN ('gen','lastFullSyncAt','lastSyncAt','lastScan')",
  );
  const m = new Map(rows.map((r) => [r.key, r.value]));
  const n = (k: string) => {
    const v = m.get(k);
    const x = v == null ? NaN : Number(v);
    return Number.isFinite(x) ? x : null;
  };
  return {
    generation: n('gen') ?? 0,
    lastFullSyncAt: n('lastFullSyncAt'),
    lastSyncAt: n('lastSyncAt'),
    lastScan: m.get('lastScan') ?? null,
  };
}

/** True once a full sync has completed for this account (the local index is authoritative). */
export async function isLibrarySynced(): Promise<boolean> {
  return (await readMeta(db(), 'lastFullSyncAt')) !== null;
}
