// Library writers shared by the sync engine and the refresh functions. Every function takes an
// explicit connection and must run while the caller holds the write lock (usually inside one
// transaction), so a batch commits or rolls back as a unit.
import type { Album, Artist, Genre, Playlist, Song } from '@/api/types';

import type { BindValue, SQLiteDatabase } from '../core';
import {
  ALBUM_COLUMNS,
  ARTIST_COLUMNS,
  GENRE_COLUMNS,
  PLAYLIST_COLUMNS,
  SONG_COLUMNS,
  mapAlbum,
  mapArtist,
  mapGenre,
  mapPlaylist,
  mapSong,
  normalizeTimestamp,
  type ArtistRecord,
  type MappedAlbum,
  type MappedSong,
} from '../mappers';
import { buildInsert, chunk, deleteWhereIn, flattenRows, insertRows, rowsPerStatement, type ConflictMode } from '../sql';
import type { AlbumInfoRow, ArtistInfoRow } from '../types';

export interface WriteCounts {
  songs: number;
  albums: number;
  artists: number;
}

export function mapSongs(songs: readonly Song[] | undefined, gen: number): MappedSong[] {
  const out: MappedSong[] = [];
  const seen = new Set<string>();
  for (const s of songs ?? []) {
    const m = mapSong(s, gen);
    if (!m || seen.has(m.record.id as string)) continue;
    seen.add(m.record.id as string);
    out.push(m);
  }
  return out;
}

export function mapAlbums(albums: readonly Album[] | undefined, gen: number): MappedAlbum[] {
  const out: MappedAlbum[] = [];
  const seen = new Set<string>();
  for (const a of albums ?? []) {
    const m = mapAlbum(a, gen);
    if (!m || seen.has(m.record.id as string)) continue;
    seen.add(m.record.id as string);
    out.push(m);
  }
  return out;
}

/**
 * Upserts library rows keyed by `id` and returns the ids that were inserted or actually changed.
 *
 * A row whose stored values already equal the incoming ones (NULL-safe, `gen` aside) is skipped by
 * the upsert's WHERE, so SQLite rewrites neither the row nor its secondary index entries. Such rows
 * still get the incoming `gen` stamped by one narrow UPDATE that touches only the row and `*_gen`,
 * so `pruneOlderGenerations` (and `writeArtistsMissing`) see every row this write covered exactly
 * as if it had been rewritten.
 */
async function upsertChanged<R extends Record<string, BindValue>>(
  conn: SQLiteDatabase,
  table: 'songs' | 'albums' | 'artists',
  columns: readonly (keyof R & string)[],
  rows: readonly R[],
  update?: readonly string[],
): Promise<Set<string>> {
  const changed = new Set<string>();
  if (rows.length === 0) return changed;
  const set = update ?? columns.filter((c) => c !== 'id');
  const conflict: ConflictMode = { kind: 'upsert', target: ['id'], update, whereChanged: set.filter((c) => c !== 'gen') };
  const per = rowsPerStatement(columns.length);
  let full: string | null = null;
  for (const part of chunk(rows, per)) {
    const sql = part.length === per ? (full ??= `${buildInsert(table, columns, per, conflict)} RETURNING id`) : `${buildInsert(table, columns, part.length, conflict)} RETURNING id`;
    for (const r of await conn.getAllAsync<{ id: string }>(sql, flattenRows(part, columns))) changed.add(r.id);
  }
  if (!set.includes('gen')) return changed;
  const unchangedByGen = new Map<number, string[]>();
  for (const r of rows) {
    const id = r.id as string;
    if (changed.has(id)) continue;
    const g = Number(r.gen);
    const list = unchangedByGen.get(g);
    if (list) list.push(id);
    else unchangedByGen.set(g, [id]);
  }
  for (const [g, ids] of unchangedByGen) {
    await conn.runAsync(`UPDATE ${table} SET gen = ? WHERE gen IS NOT ? AND id IN (SELECT value FROM json_each(?))`, [g, g, JSON.stringify(ids)]);
  }
  return changed;
}

/**
 * Upserts songs and their artist/genre links. Links are a pure function of columns the upsert
 * compares (artists_json, extra_json, genres_json), so only inserted or changed songs have their
 * links rewritten. If a mapper change ever derives different links from identical columns, a
 * migration must force those rows to be rewritten. The same holds for albums (artists_json, genres_json).
 */
export async function writeSongs(conn: SQLiteDatabase, mapped: readonly MappedSong[]): Promise<number> {
  if (mapped.length === 0) return 0;
  const changed = await upsertChanged(
    conn,
    'songs',
    SONG_COLUMNS,
    mapped.map((m) => m.record),
  );
  if (changed.size === 0) return mapped.length;
  const dirty = changed.size === mapped.length ? mapped : mapped.filter((m) => changed.has(m.record.id as string));
  const ids = dirty.map((m) => m.record.id as string);
  await deleteWhereIn(conn, 'song_artists', 'song_id', ids);
  await deleteWhereIn(conn, 'song_genres', 'song_id', ids);
  await insertRows(
    conn,
    'song_artists',
    ['song_id', 'artist_id', 'role'],
    dirty.flatMap((m) => m.links.artists),
    { kind: 'ignore' },
  );
  await insertRows(
    conn,
    'song_genres',
    ['song_id', 'genre'],
    dirty.flatMap((m) => m.links.genres),
    { kind: 'ignore' },
  );
  return mapped.length;
}

export async function writeAlbums(conn: SQLiteDatabase, mapped: readonly MappedAlbum[]): Promise<number> {
  if (mapped.length === 0) return 0;
  const changed = await upsertChanged(
    conn,
    'albums',
    ALBUM_COLUMNS,
    mapped.map((m) => m.record),
  );
  if (changed.size > 0) {
    const dirty = changed.size === mapped.length ? mapped : mapped.filter((m) => changed.has(m.record.id as string));
    const dirtyIds = dirty.map((m) => m.record.id as string);
    await deleteWhereIn(conn, 'album_artists', 'album_id', dirtyIds);
    await deleteWhereIn(conn, 'album_genres', 'album_id', dirtyIds);
    await insertRows(
      conn,
      'album_artists',
      ['album_id', 'artist_id'],
      dirty.flatMap((m) => m.links.artists),
      { kind: 'ignore' },
    );
    await insertRows(
      conn,
      'album_genres',
      ['album_id', 'genre'],
      dirty.flatMap((m) => m.links.genres),
      { kind: 'ignore' },
    );
  }
  // Year bounds come from the album's songs, which may have changed even when the album did not.
  await updateAlbumYearBounds(
    conn,
    mapped.map((m) => m.record.id as string),
  );
  return mapped.length;
}

/** Navidrome filters by track release-year extrema, not AlbumID3.year (original year). */
export async function updateAlbumYearBounds(conn: SQLiteDatabase, ids?: readonly string[]): Promise<void> {
  const min = 'COALESCE((SELECT MIN(s.year) FROM songs s WHERE s.album_id = albums.id AND s.year > 0), year)';
  const max = 'COALESCE((SELECT MAX(s.year) FROM songs s WHERE s.album_id = albums.id AND s.year > 0), year)';
  // Only rows whose bounds move are written (the year indexes are not rewritten for the rest).
  await conn.runAsync(
    `UPDATE albums SET min_year = ${min}, max_year = ${max}
     WHERE (min_year, max_year) IS NOT (${min}, ${max})${ids ? ' AND id IN (SELECT value FROM json_each(?))' : ''}`,
    ids ? [JSON.stringify(ids)] : [],
  );
}

const ARTIST_UPDATE_KEEP_FLAG = ARTIST_COLUMNS.filter((c) => c !== 'id' && c !== 'is_album_artist');

/**
 * Upserts artists. With `albumArtistIds` the album-artist flag is authoritative (full sync);
 * without it existing flags are preserved and new rows get `fallbackFlag(artist)`.
 */
export async function writeArtists(
  conn: SQLiteDatabase,
  artists: readonly Artist[] | undefined,
  gen: number,
  albumArtistIds?: ReadonlySet<string>,
): Promise<number> {
  const records: ArtistRecord[] = [];
  const seen = new Set<string>();
  for (const a of artists ?? []) {
    const flag = albumArtistIds ? albumArtistIds.has(a?.id) : Array.isArray(a?.roles) && a.roles.includes('albumartist');
    const r = mapArtist(a, gen, flag);
    if (!r || seen.has(r.id as string)) continue;
    seen.add(r.id as string);
    records.push(r);
  }
  if (records.length === 0) return 0;
  await upsertChanged(conn, 'artists', ARTIST_COLUMNS, records, albumArtistIds ? undefined : ARTIST_UPDATE_KEEP_FLAG);
  return records.length;
}

/** Upserts playlist headers. Entry bookkeeping columns are preserved. */
export async function writePlaylists(conn: SQLiteDatabase, playlists: readonly Playlist[] | undefined, gen: number): Promise<string[]> {
  const records = [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const p of playlists ?? []) {
    const r = mapPlaylist(p, gen);
    if (!r || seen.has(r.id as string)) continue;
    seen.add(r.id as string);
    ids.push(r.id as string);
    records.push(r);
  }
  await insertRows(conn, 'playlists', PLAYLIST_COLUMNS, records, { kind: 'upsert', target: ['id'] });
  return ids;
}

/** Replaces a playlist's ordered entries (duplicates kept) and stamps the entries as synced. */
export async function writePlaylistEntries(conn: SQLiteDatabase, playlistId: string, songIds: readonly string[], now: number): Promise<void> {
  await conn.runAsync('DELETE FROM playlist_entries WHERE playlist_id = ?', [playlistId]);
  await insertRows(
    conn,
    'playlist_entries',
    ['playlist_id', 'position', 'song_id'],
    songIds.map((songId, position) => ({ playlist_id: playlistId, position, song_id: songId })),
    { kind: 'replace' },
  );
  await conn.runAsync('UPDATE playlists SET entries_synced_at = ?, entries_changed_at = changed_at WHERE id = ?', [now, playlistId]);
}

/** Removes playlists (and their entries) whose ids are not in `keepIds`. */
export async function prunePlaylists(conn: SQLiteDatabase, keepIds: readonly string[]): Promise<void> {
  const existing = await conn.getAllAsync<{ id: string }>('SELECT id FROM playlists');
  const keep = new Set(keepIds);
  const gone = existing.map((r) => r.id).filter((id) => !keep.has(id));
  if (gone.length === 0) return;
  await deleteWhereIn(conn, 'playlist_entries', 'playlist_id', gone);
  await deleteWhereIn(conn, 'playlists', 'id', gone);
}

export interface StarredInput {
  song?: Song[];
  album?: Album[];
  artist?: Artist[];
}

/**
 * Makes local favourites match a getStarred2 response: refreshes the starred items themselves, rewrites
 * the `starred` table and the `starred_at` columns (clearing anything no longer starred).
 */
export async function writeStarred(conn: SQLiteDatabase, starred: StarredInput, gen: number): Promise<WriteCounts> {
  const songs = mapSongs(starred.song, gen);
  const albums = mapAlbums(starred.album, gen);
  await writeSongs(conn, songs);
  await writeAlbums(conn, albums);
  const artists = await writeArtists(conn, starred.artist, gen);
  const rows: { kind: string; id: string; starred_at: string }[] = [];
  const now = new Date().toISOString();
  for (const s of starred.song ?? []) if (s?.id) rows.push({ kind: 'song', id: s.id, starred_at: normalizeTimestamp(s.starred) ?? now });
  for (const a of starred.album ?? []) if (a?.id) rows.push({ kind: 'album', id: a.id, starred_at: normalizeTimestamp(a.starred) ?? now });
  for (const a of starred.artist ?? []) if (a?.id) rows.push({ kind: 'artist', id: a.id, starred_at: normalizeTimestamp(a.starred) ?? now });
  await conn.runAsync('DELETE FROM starred');
  await insertRows(conn, 'starred', ['kind', 'id', 'starred_at'], rows, { kind: 'replace' });
  for (const [table, kind] of [
    ['songs', 'song'],
    ['albums', 'album'],
    ['artists', 'artist'],
  ] as const) {
    await conn.runAsync(
      `UPDATE ${table} SET starred_at = NULL WHERE starred_at IS NOT NULL AND id NOT IN (SELECT id FROM starred WHERE kind = ?)`,
      [kind],
    );
    const at = `(SELECT st.starred_at FROM starred st WHERE st.kind = ? AND st.id = ${table}.id)`;
    await conn.runAsync(
      `UPDATE ${table} SET starred_at = ${at} WHERE id IN (SELECT id FROM starred WHERE kind = ?) AND starred_at IS NOT ${at}`,
      [kind, kind, kind],
    );
  }
  return { songs: songs.length, albums: albums.length, artists };
}

/** Replaces the genre list atomically (caller's transaction). */
export async function writeGenres(conn: SQLiteDatabase, genres: readonly Genre[] | undefined, gen: number): Promise<number> {
  const records = [];
  const seen = new Set<string>();
  for (const g of genres ?? []) {
    const r = mapGenre(g, gen);
    if (!r) continue;
    const key = (r.name as string).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    records.push(r);
  }
  await conn.runAsync('DELETE FROM genres');
  await insertRows(conn, 'genres', GENRE_COLUMNS, records, { kind: 'replace' });
  return records.length;
}

export async function writeArtistInfo(conn: SQLiteDatabase, info: ArtistInfoRow): Promise<void> {
  await conn.runAsync(
    `INSERT OR REPLACE INTO artist_info (artist_id, biography, mbid, lastfm_url, small_image_url, medium_image_url,
       large_image_url, similar_json, fetched_at) VALUES (?,?,?,?,?,?,?,?,?)`,
    [
      info.artistId,
      info.biography,
      info.musicBrainzId,
      info.lastFmUrl,
      info.smallImageUrl,
      info.mediumImageUrl,
      info.largeImageUrl,
      JSON.stringify(info.similar),
      info.fetchedAt,
    ],
  );
}

export async function writeAlbumInfo(conn: SQLiteDatabase, info: AlbumInfoRow): Promise<void> {
  await conn.runAsync(
    `INSERT OR REPLACE INTO album_info (album_id, notes, mbid, lastfm_url, small_image_url, medium_image_url,
       large_image_url, fetched_at) VALUES (?,?,?,?,?,?,?,?)`,
    [info.albumId, info.notes, info.musicBrainzId, info.lastFmUrl, info.smallImageUrl, info.mediumImageUrl, info.largeImageUrl, info.fetchedAt],
  );
}

/** Deletes every library row not stamped with `gen` (or newer) and the rows that hung off them. */
export async function pruneOlderGenerations(conn: SQLiteDatabase, gen: number): Promise<WriteCounts & { playlists: number }> {
  const songs = (await conn.runAsync('DELETE FROM songs WHERE gen < ?', [gen])).changes;
  const albums = (await conn.runAsync('DELETE FROM albums WHERE gen < ?', [gen])).changes;
  const artists = (await conn.runAsync('DELETE FROM artists WHERE gen < ?', [gen])).changes;
  const playlists = (await conn.runAsync('DELETE FROM playlists WHERE gen < ?', [gen])).changes;
  if (songs > 0) {
    await conn.runAsync('DELETE FROM song_artists WHERE song_id NOT IN (SELECT id FROM songs)');
    await conn.runAsync('DELETE FROM song_genres WHERE song_id NOT IN (SELECT id FROM songs)');
  }
  if (albums > 0) {
    await conn.runAsync('DELETE FROM album_artists WHERE album_id NOT IN (SELECT id FROM albums)');
    await conn.runAsync('DELETE FROM album_genres WHERE album_id NOT IN (SELECT id FROM albums)');
    await conn.runAsync('DELETE FROM album_info WHERE album_id NOT IN (SELECT id FROM albums)');
  }
  if (artists > 0) await conn.runAsync('DELETE FROM artist_info WHERE artist_id NOT IN (SELECT id FROM artists)');
  if (playlists > 0) await conn.runAsync('DELETE FROM playlist_entries WHERE playlist_id NOT IN (SELECT id FROM playlists)');
  await conn.runAsync('DELETE FROM starred WHERE NOT EXISTS (SELECT 1 FROM songs s WHERE s.id = starred.id) AND kind = ?', ['song']);
  await conn.runAsync('DELETE FROM starred WHERE NOT EXISTS (SELECT 1 FROM albums a WHERE a.id = starred.id) AND kind = ?', ['album']);
  await conn.runAsync('DELETE FROM starred WHERE NOT EXISTS (SELECT 1 FROM artists a WHERE a.id = starred.id) AND kind = ?', ['artist']);
  return { songs, albums, artists, playlists };
}
