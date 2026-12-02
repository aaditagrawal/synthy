// Lyrics cache (payload shape is owned by src/player/lyrics.ts; stored as JSON).
import { db, invalidate, withWriteLock } from '../core';
import { parseJson } from '../mappers';

export const LYRICS_CACHE_CAP = 500;

export interface LyricsCacheRow<P = unknown> {
  songId: string;
  fetchedAt: number;
  payload: P;
}

export async function getLyricsCache<P = unknown>(songId: string): Promise<LyricsCacheRow<P> | null> {
  const r = await db().getFirstAsync<{ song_id: string; fetched_at: number; payload_json: string }>(
    'SELECT song_id, fetched_at, payload_json FROM lyrics_cache WHERE song_id = ?',
    [songId],
  );
  if (!r) return null;
  return { songId: r.song_id, fetchedAt: r.fetched_at, payload: parseJson<P>(r.payload_json, null as P) };
}

/** Stores lyrics (including a confirmed "no lyrics" result) and keeps the newest 500 entries. */
export async function putLyricsCache<P>(songId: string, payload: P, fetchedAt: number = Date.now(), current: () => boolean = () => true): Promise<void> {
  const expected = db();
  await withWriteLock(async (conn) => {
    if (conn !== expected || !current()) return;
    await conn.runAsync('INSERT OR REPLACE INTO lyrics_cache (song_id, fetched_at, payload_json) VALUES (?, ?, ?)', [
      songId,
      fetchedAt,
      JSON.stringify(payload),
    ]);
    await conn.runAsync(
      'DELETE FROM lyrics_cache WHERE song_id NOT IN (SELECT song_id FROM lyrics_cache ORDER BY fetched_at DESC LIMIT ?)',
      [LYRICS_CACHE_CAP],
    );
  });
  invalidate('lyrics_cache');
}

export async function deleteLyricsCache(songId?: string): Promise<void> {
  await withWriteLock((conn) =>
    songId ? conn.runAsync('DELETE FROM lyrics_cache WHERE song_id = ?', [songId]) : conn.runAsync('DELETE FROM lyrics_cache'),
  );
  invalidate('lyrics_cache');
}
