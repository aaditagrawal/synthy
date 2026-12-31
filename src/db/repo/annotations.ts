// Local mirrors of confirmed server annotations (star, rating, plays). Call these only after the
// server answered `ok` — the UI shows confirmed state only (prior-art a.9).
import type { SubsonicClient } from '@/api/client';
import { currentAccountId, db, dbEpoch, invalidate, isCurrentConn, transaction, type SQLiteDatabase } from '../core';
import { clampRating, toIso } from '../mappers';
import type { StarKind } from '../types';

export type { StarKind } from '../types';

const TABLE = { song: 'songs', album: 'albums', artist: 'artists', playlist: 'playlists' } as const;

/** Sets (ISO / epoch ms) or clears (`null`) the starred state of an item. */
export async function setStarredLocal(kind: StarKind, ids: string | readonly string[], starredAt: string | number | null, conn: SQLiteDatabase = db()): Promise<void> {
  const list = typeof ids === 'string' ? [ids] : [...ids];
  if (list.length === 0) return;
  const table = TABLE[kind];
  const at = starredAt === null ? null : toIso(starredAt);
  // One statement per table for the whole id list (json_each), not one native round trip per id.
  const idsJson = JSON.stringify(list);
  await transaction(async (conn) => {
    await conn.runAsync(
      `UPDATE ${table} SET ${kind === 'playlist' ? 'local_starred_at' : 'starred_at'} = ? WHERE id IN (SELECT value FROM json_each(?))`,
      [at, idsJson],
    );
    if (kind === 'playlist') return;
    if (at === null) {
      await conn.runAsync('DELETE FROM starred WHERE kind = ? AND id IN (SELECT value FROM json_each(?))', [kind, idsJson]);
    } else {
      await conn.runAsync('INSERT OR REPLACE INTO starred (kind, id, starred_at) SELECT DISTINCT ?, value, ? FROM json_each(?)', [kind, at, idsJson]);
    }
  }, conn);
  invalidate(table, 'starred');
}

/** Stores a confirmed rating (clamped to 0–5; 0 clears). */
export async function setRatingLocal(kind: StarKind, id: string, rating: number, conn: SQLiteDatabase = db()): Promise<void> {
  const table = TABLE[kind];
  await transaction(c => c.runAsync(`UPDATE ${table} SET ${kind === 'playlist' ? 'local_user_rating' : 'user_rating'} = ? WHERE id = ?`, [clampRating(rating), id]), conn);
  invalidate(table);
}

/** Server-confirmed playlist annotations persist on this device; OpenSubsonic cannot read them. */
export async function setPlaylistStarred(client: SubsonicClient, id: string, starred: boolean): Promise<void> {
  const conn = db();
  const epoch = dbEpoch();
  if (currentAccountId() !== client.account.id) return;
  await (starred ? client.star({ id: [id] }) : client.unstar({ id: [id] }));
  if (isCurrentConn(conn) && dbEpoch() === epoch) await setStarredLocal('playlist', id, starred ? Date.now() : null, conn);
}

export async function setPlaylistRating(client: SubsonicClient, id: string, rating: number): Promise<void> {
  const conn = db();
  const epoch = dbEpoch();
  if (currentAccountId() !== client.account.id) return;
  await client.setRating(id, rating);
  if (isCurrentConn(conn) && dbEpoch() === epoch) await setRatingLocal('playlist', id, rating, conn);
}

export type PlayBumpListener = (songId: string, playedAtIso: string) => void;
const playBumpListeners = new Set<PlayBumpListener>();

/**
 * Called after each committed `bumpPlay` with the song and its ISO play time, so in-memory caches of
 * song rows (the player's radio catalog) can patch one entry instead of reloading the library.
 */
export function onPlayBumped(listener: PlayBumpListener): () => void {
  playBumpListeners.add(listener);
  return () => {
    playBumpListeners.delete(listener);
  };
}

/**
 * Mirrors a play the server is expected to count (after a successful `stopped` report or scrobble
 * submission): bumps the song's and its album's play count and last-played time.
 *
 * Emits only the narrow 'plays' key, not 'songs'/'albums': a play happens on nearly every track change
 * and most song/album readers do not show play counts. Readers that sort, filter or show play counts
 * or played-at subscribe to 'plays' as well.
 */
export async function bumpPlay(songId: string, at: number | string = Date.now()): Promise<void> {
  const iso = toIso(at);
  await transaction(async (conn) => {
    await conn.runAsync(
      'UPDATE songs SET play_count = play_count + 1, played_at = CASE WHEN played_at IS NULL OR played_at < ? THEN ? ELSE played_at END WHERE id = ?',
      [iso, iso, songId],
    );
    await conn.runAsync(
      `UPDATE albums SET play_count = play_count + 1,
         played_at = CASE WHEN played_at IS NULL OR played_at < ? THEN ? ELSE played_at END
       WHERE id = (SELECT album_id FROM songs WHERE id = ?)`,
      [iso, iso, songId],
    );
  });
  invalidate('plays');
  for (const l of [...playBumpListeners]) {
    try {
      l(songId, iso);
    } catch {
      // A cache patch must not fail the play report.
    }
  }
}
