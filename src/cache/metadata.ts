import { runInTransaction, type SQLiteDatabase } from '@/db/core';
import { writeMeta } from '@/db/repo/meta';

export interface CachedMetadata { albums: string[]; artists: string[]; lyrics: string[] }

/** Refresh only details someone has used, rather than downloading every detail in a large library. */
export async function cachedMetadata(conn: SQLiteDatabase): Promise<CachedMetadata> {
  const [albums, artists, lyrics] = await Promise.all([
    conn.getAllAsync<{ id: string }>('SELECT id FROM albums WHERE detail_synced_at IS NOT NULL UNION SELECT album_id AS id FROM album_info'),
    conn.getAllAsync<{ id: string }>('SELECT artist_id AS id FROM artist_info'),
    conn.getAllAsync<{ id: string }>('SELECT song_id AS id FROM lyrics_cache'),
  ]);
  return { albums: albums.map(row => row.id), artists: artists.map(row => row.id), lyrics: lyrics.map(row => row.id) };
}

/** Invalidate derived data; the playable catalog, personal state and offline audio remain intact. */
export async function invalidateCachedMetadata(conn: SQLiteDatabase): Promise<void> {
  await runInTransaction(conn, async c => {
    await c.runAsync('DELETE FROM lyrics_cache');
    await c.runAsync('DELETE FROM album_info');
    await c.runAsync('DELETE FROM artist_info');
    await c.runAsync('UPDATE albums SET detail_synced_at = NULL');
    await c.runAsync('UPDATE playlists SET entries_synced_at = NULL');
    await writeMeta(c, 'pendingFullSync', 1);
  });
}
