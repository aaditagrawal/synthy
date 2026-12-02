import type { SQLiteDatabase } from '@/db/core';

export interface ArtworkRecord {
  coverArt: string;
  revision: string;
  fileName: string | null;
  digest: string | null;
  etag: string | null;
  lastModified: string | null;
  checkedAt: number;
  usedAt: number;
}

const SELECT = `SELECT cover_art AS coverArt, revision, file_name AS fileName, digest,
  etag, last_modified AS lastModified, checked_at AS checkedAt, used_at AS usedAt FROM artwork_cache`;

export function recentArtwork(conn: SQLiteDatabase, limit = 128): Promise<ArtworkRecord[]> {
  return conn.getAllAsync<ArtworkRecord>(`${SELECT} ORDER BY used_at DESC LIMIT ?`, [limit]);
}

export function getArtwork(conn: SQLiteDatabase, coverArt: string): Promise<ArtworkRecord | null> {
  return conn.getFirstAsync<ArtworkRecord>(`${SELECT} WHERE cover_art = ?`, [coverArt]);
}

/** Oldest checks first, with recently browsed covers winning ties. */
export function artworkToCheck(conn: SQLiteDatabase, limit: number): Promise<ArtworkRecord[]> {
  return conn.getAllAsync<ArtworkRecord>(`${SELECT} ORDER BY checked_at, used_at DESC LIMIT ?`, [limit]);
}

export async function touchArtwork(conn: SQLiteDatabase, ids: readonly string[], now: number): Promise<ArtworkRecord[]> {
  if (!ids.length) return [];
  // Callers submit batches of at most 100. One statement avoids a disk commit for each visible cover.
  await conn.runAsync(`INSERT INTO artwork_cache(cover_art, used_at) VALUES ${ids.map(() => '(?, ?)').join(',')}
    ON CONFLICT(cover_art) DO UPDATE SET used_at = MAX(artwork_cache.used_at, excluded.used_at)`, ids.flatMap(id => [id, now]));
  return conn.getAllAsync<ArtworkRecord>(`${SELECT} WHERE cover_art IN (${ids.map(() => '?').join(',')})`, [...ids]);
}

/** Saved covers need a registry row, but must not rewrite recency or load rows the caller discards. */
export async function registerArtwork(conn: SQLiteDatabase, ids: readonly string[]): Promise<void> {
  if (!ids.length) return;
  await conn.runAsync(`INSERT INTO artwork_cache(cover_art) VALUES ${ids.map(() => '(?)').join(',')}
    ON CONFLICT(cover_art) DO NOTHING`, [...ids]);
}

export async function saveArtwork(conn: SQLiteDatabase, record: ArtworkRecord): Promise<void> {
  await conn.runAsync(`UPDATE artwork_cache SET revision = ?, file_name = ?, digest = ?, etag = ?,
    last_modified = ?, checked_at = ? WHERE cover_art = ?`,
  [record.revision, record.fileName, record.digest, record.etag, record.lastModified, record.checkedAt, record.coverArt]);
}

export const ARTWORK_CACHE_SQL = `
CREATE TABLE artwork_cache (
  cover_art TEXT PRIMARY KEY NOT NULL,
  revision TEXT NOT NULL DEFAULT '',
  file_name TEXT,
  digest TEXT,
  etag TEXT,
  last_modified TEXT,
  checked_at INTEGER NOT NULL DEFAULT 0,
  used_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX artwork_cache_due ON artwork_cache(checked_at, used_at DESC);
CREATE INDEX artwork_cache_recent ON artwork_cache(used_at DESC);
`;
