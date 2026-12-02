// Playlist queries plus local bookkeeping after confirmed server writes.
import type { Playlist } from '@/api/types';

import { db, invalidate, transaction } from '../core';
import { PLAYLIST_SELECT, rowToPlaylist, rowToSong, SONG_SELECT, type PlaylistDbRow, type SongDbRow } from '../mappers';
import { orderBy, paging, type SortSpec } from '../sql';
import type { PlaylistRow, PlaylistSongRow } from '../types';
import { mapSongs, writePlaylistEntries, writePlaylists, writeSongs } from './library';
import { activeGen } from './meta';

export type { PlaylistRow, PlaylistSongRow } from '../types';

export type PlaylistSort = 'name' | 'changed' | 'created' | 'songCount' | 'duration';

export const PLAYLIST_SORTS: Record<PlaylistSort, SortSpec> = {
  name: { sql: 'p.sort_name $DIR, p.id ASC', dir: 'asc' },
  changed: { sql: 'p.changed_at $DIR, p.sort_name ASC, p.id ASC', dir: 'desc' },
  created: { sql: 'p.created_at $DIR, p.sort_name ASC, p.id ASC', dir: 'desc' },
  songCount: { sql: 'p.song_count $DIR, p.sort_name ASC, p.id ASC', dir: 'desc' },
  duration: { sql: 'p.duration $DIR, p.sort_name ASC, p.id ASC', dir: 'desc' },
};

export interface ListPlaylistsOptions {
  sort?: PlaylistSort;
  dir?: 'asc' | 'desc';
  /** Only playlists owned by this username. */
  owner?: string;
  /** Only playlists with at least one READY download. */
  downloadedOnly?: boolean;
  limit?: number;
  offset?: number;
}

export async function getPlaylist(id: string): Promise<PlaylistRow | null> {
  const r = await db().getFirstAsync<PlaylistDbRow>(`SELECT ${PLAYLIST_SELECT} FROM playlists p WHERE p.id = ?`, [id]);
  return r ? rowToPlaylist(r) : null;
}

export async function listPlaylists(opts: ListPlaylistsOptions = {}): Promise<PlaylistRow[]> {
  const parts: string[] = [];
  const params: (string | number)[] = [];
  if (opts.owner) {
    parts.push('p.owner = ?');
    params.push(opts.owner);
  }
  if (opts.downloadedOnly) {
    parts.push(
      "EXISTS (SELECT 1 FROM playlist_entries e JOIN downloads d ON d.song_id = e.song_id WHERE e.playlist_id = p.id AND d.status = 'ready')",
    );
  }
  const where = parts.length ? `WHERE ${parts.join(' AND ')}` : '';
  const { limit, offset } = paging(opts.limit, opts.offset, 10_000);
  const rows = await db().getAllAsync<PlaylistDbRow>(
    `SELECT ${PLAYLIST_SELECT} FROM playlists p ${where} ORDER BY ${orderBy(opts.sort, PLAYLIST_SORTS, 'name', opts.dir)} LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );
  return rows.map(rowToPlaylist);
}

export async function countPlaylists(): Promise<number> {
  const r = await db().getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM playlists');
  return r?.n ?? 0;
}

/**
 * Playlist occurrences in server order. Duplicates are separate rows; `position` is the server index
 * (use it for `songIndexToRemove`). Entries whose song is not in the local index are skipped.
 */
export async function playlistSongs(playlistId: string): Promise<PlaylistSongRow[]> {
  const rows = await db().getAllAsync<SongDbRow & { position: number }>(
    `SELECT e.position AS position, ${SONG_SELECT} FROM playlist_entries e JOIN songs s ON s.id = e.song_id
     WHERE e.playlist_id = ? ORDER BY e.position ASC`,
    [playlistId],
  );
  return rows.map((r) => ({ ...rowToSong(r), position: r.position }));
}

/** Ordered song ids of every occurrence (including songs missing from the local index). */
export async function playlistSongIds(playlistId: string): Promise<string[]> {
  const rows = await db().getAllAsync<{ song_id: string }>(
    'SELECT song_id FROM playlist_entries WHERE playlist_id = ? ORDER BY position ASC',
    [playlistId],
  );
  return rows.map((r) => r.song_id);
}

/** Playlists containing the song (for "Remove from playlist" / "In playlists"). */
export async function playlistsContaining(songId: string): Promise<PlaylistRow[]> {
  const rows = await db().getAllAsync<PlaylistDbRow>(
    `SELECT ${PLAYLIST_SELECT} FROM playlists p WHERE p.id IN (SELECT playlist_id FROM playlist_entries WHERE song_id = ?)
     ORDER BY p.sort_name ASC, p.id ASC`,
    [songId],
  );
  return rows.map(rowToPlaylist);
}

/**
 * Stores a confirmed server playlist (header + entries when `entry` is present), e.g. the result of
 * createPlaylist/getPlaylist after a write. Entry songs are upserted too.
 */
export async function savePlaylistLocal(playlist: Playlist): Promise<void> {
  await transaction(async (conn) => {
    const gen = await activeGen(conn);
    await writePlaylists(conn, [playlist], gen);
    if (Array.isArray(playlist.entry)) {
      await writeSongs(conn, mapSongs(playlist.entry, gen));
      await writePlaylistEntries(
        conn,
        playlist.id,
        playlist.entry.filter((s) => s && typeof s.id === 'string').map((s) => s.id),
        Date.now(),
      );
    }
  });
  invalidate('playlists', 'playlist_entries', 'songs');
}

/** Removes a playlist confirmed deleted on the server. */
export async function deletePlaylistLocal(id: string): Promise<void> {
  await transaction(async (conn) => {
    await conn.runAsync('DELETE FROM playlist_entries WHERE playlist_id = ?', [id]);
    await conn.runAsync('DELETE FROM playlists WHERE id = ?', [id]);
  });
  invalidate('playlists', 'playlist_entries');
}
