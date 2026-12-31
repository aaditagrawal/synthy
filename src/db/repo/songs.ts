// Song queries. All reads are async and use indexed sort columns.
import type { BindValue } from '../core';
import type { ArtistRef } from '@/api/types';
import { db } from '../core';
import { parseJson, rowToSong, rowToSongInfo, SONG_SELECT, type SongDbRow } from '../mappers';
import { lookupBeatsScan, orderBy, paging, type SortSpec } from '../sql';
import type { SongInfoRow, SongRow } from '../types';

export type { SongInfoRow, SongRow } from '../types';

export type SongSort =
  | 'title'
  | 'artist'
  | 'album'
  | 'year'
  | 'added'
  | 'recent'
  | 'playCount'
  | 'starred'
  | 'rating'
  | 'duration'
  | 'random';

export interface SongFilter {
  starredOnly?: boolean;
  /** Only songs with a READY download. */
  downloadedOnly?: boolean;
  genre?: string;
  /** Track artist or album artist. */
  artistId?: string;
  albumId?: string;
  fromYear?: number;
  toYear?: number;
}

export interface ListSongsOptions extends SongFilter {
  sort?: SongSort;
  dir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

export function songsByGenre(genre: string, opts: Omit<ListSongsOptions, 'genre'> = {}): Promise<SongRow[]> {
  return listSongs({ ...opts, genre });
}

const DISC_TRACK = 'COALESCE(s.disc, 1) ASC, COALESCE(s.track, 1000000) ASC';

export const SONG_SORTS: Record<SongSort, SortSpec> = {
  title: { sql: 's.sort_title $DIR, s.id ASC', dir: 'asc' },
  artist: { sql: `s.sort_artist $DIR, s.sort_album ASC, ${DISC_TRACK}, s.id ASC`, dir: 'asc' },
  album: { sql: `s.sort_album $DIR, ${DISC_TRACK}, s.id ASC`, dir: 'asc' },
  year: { sql: `COALESCE(s.year, 0) $DIR, s.sort_album ASC, ${DISC_TRACK}, s.id ASC`, dir: 'desc' },
  added: { sql: `s.created_at $DIR, s.sort_album ASC, ${DISC_TRACK}, s.id ASC`, dir: 'desc' },
  recent: { sql: 's.played_at $DIR, s.sort_title ASC, s.id ASC', dir: 'desc' },
  playCount: { sql: 's.play_count $DIR, s.sort_title ASC, s.id ASC', dir: 'desc' },
  starred: { sql: 's.starred_at $DIR, s.sort_title ASC, s.id ASC', dir: 'desc' },
  rating: { sql: 's.user_rating $DIR, s.sort_title ASC, s.id ASC', dir: 'desc' },
  duration: { sql: 's.duration $DIR, s.sort_title ASC, s.id ASC', dir: 'asc' },
  random: { sql: 'random()', dir: 'asc' },
};

/**
 * How the artist and genre filters are written. By default the matching ids are looked up through
 * the link-table indexes, which is fastest for counts and for small artists or genres. `scan*`
 * instead probes each row while walking the sort index, which is faster when the filter matches a
 * large part of the library and only one page is wanted (see `songFilterPlan`).
 */
export interface SongFilterPlan {
  scanArtist?: boolean;
  scanGenre?: boolean;
}

/** Builds the WHERE clause for a song filter (alias `s`). Pure. */
export function songWhere(f: SongFilter, plan: SongFilterPlan = {}): { sql: string; params: BindValue[] } {
  const parts: string[] = [];
  const params: BindValue[] = [];
  if (f.starredOnly) parts.push('s.starred_at IS NOT NULL');
  if (f.downloadedOnly) parts.push("EXISTS (SELECT 1 FROM downloads d WHERE d.song_id = s.id AND d.status = 'ready')");
  if (f.genre) {
    parts.push(plan.scanGenre
      ? 'EXISTS (SELECT 1 FROM song_genres g WHERE g.song_id = s.id AND g.genre = ?)'
      : 's.id IN (SELECT g.song_id FROM song_genres g WHERE g.genre = ?)');
    params.push(f.genre);
  }
  if (f.artistId) {
    // An OR across two tables cannot use either index, so the lookup form unions the two id sets.
    parts.push(plan.scanArtist
      ? '(s.artist_id = ? OR EXISTS (SELECT 1 FROM song_artists sa WHERE sa.song_id = s.id AND sa.artist_id = ?))'
      : 's.id IN (SELECT ss.id FROM songs ss WHERE ss.artist_id = ? UNION SELECT sa.song_id FROM song_artists sa WHERE sa.artist_id = ?)');
    params.push(f.artistId, f.artistId);
  }
  if (f.albumId) {
    parts.push('s.album_id = ?');
    params.push(f.albumId);
  }
  if (typeof f.fromYear === 'number') {
    parts.push('s.year >= ?');
    params.push(f.fromYear);
  }
  if (typeof f.toYear === 'number') {
    parts.push('s.year <= ?');
    params.push(f.toYear);
  }
  return { sql: parts.length ? `WHERE ${parts.join(' AND ')}` : '', params };
}

export async function getSong(id: string): Promise<SongRow | null> {
  const r = await db().getFirstAsync<SongDbRow>(`SELECT ${SONG_SELECT} FROM songs s WHERE s.id = ?`, [id]);
  return r ? rowToSong(r) : null;
}

/** Song plus "Song info" extras (composer, contributors, ISRC, …). */
export async function getSongInfo(id: string): Promise<SongInfoRow | null> {
  const r = await db().getFirstAsync<SongDbRow & { extra_json: string | null }>(
    `SELECT ${SONG_SELECT}, s.extra_json FROM songs s WHERE s.id = ?`,
    [id],
  );
  return r ? rowToSongInfo(r) : null;
}

/** Songs for `ids` in the given order (duplicates repeated, unknown ids skipped). */
export async function getSongs(ids: readonly string[]): Promise<SongRow[]> {
  if (ids.length === 0) return [];
  const rows = await db().getAllAsync<SongDbRow>(
    `SELECT ${SONG_SELECT} FROM json_each(?) j JOIN songs s ON s.id = j.value ORDER BY j.key`,
    [JSON.stringify(ids)],
  );
  return rows.map(rowToSong);
}

/** Map lookup for `ids` (unknown ids absent). */
export async function getSongsMap(ids: readonly string[]): Promise<Map<string, SongRow>> {
  const unique = [...new Set(ids)];
  const rows = await getSongs(unique);
  return new Map(rows.map((r) => [r.id, r]));
}

/** Picks the faster form of the artist and genre filters for a page ending at row `window`. */
export async function songFilterPlan(f: SongFilter, window: number, sort?: SongSort): Promise<SongFilterPlan> {
  // A random order sorts every match anyway, so walking an index order never helps.
  if ((!f.artistId && !f.genre) || sort === 'random') return {};
  const r = await db().getFirstAsync<{ total: number | null; artist: number; genre: number }>(
    `SELECT (SELECT max(rowid) FROM songs) AS total,
       (SELECT count(*) FROM songs WHERE artist_id = ?) + (SELECT count(*) FROM song_artists WHERE artist_id = ?) AS artist,
       COALESCE((SELECT song_count FROM genres WHERE name = ?), (SELECT count(*) FROM song_genres WHERE genre = ?)) AS genre`,
    [f.artistId ?? '', f.artistId ?? '', f.genre ?? '', f.genre ?? ''],
  );
  const total = r?.total ?? 0;
  return {
    scanArtist: !!f.artistId && !lookupBeatsScan(r?.artist ?? 0, total, window),
    scanGenre: !!f.genre && !lookupBeatsScan(r?.genre ?? 0, total, window),
  };
}

export async function listSongs(opts: ListSongsOptions = {}): Promise<SongRow[]> {
  const { limit, offset } = paging(opts.limit, opts.offset, 100_000);
  const where = songWhere(opts, await songFilterPlan(opts, offset + limit, opts.sort));
  const rows = await db().getAllAsync<SongDbRow>(
    `SELECT ${SONG_SELECT} FROM songs s ${where.sql} ORDER BY ${orderBy(opts.sort, SONG_SORTS, 'title', opts.dir)} LIMIT ? OFFSET ?`,
    [...where.params, limit, offset],
  );
  return rows.map(rowToSong);
}

/** Ids only, same ordering as `listSongs` (cheap input for player.playSongs). */
export async function listSongIds(opts: ListSongsOptions = {}): Promise<string[]> {
  const { limit, offset } = paging(opts.limit, opts.offset, 100_000);
  const where = songWhere(opts, await songFilterPlan(opts, offset + limit, opts.sort));
  const rows = await db().getAllAsync<{ id: string }>(
    `SELECT s.id FROM songs s ${where.sql} ORDER BY ${orderBy(opts.sort, SONG_SORTS, 'title', opts.dir)} LIMIT ? OFFSET ?`,
    [...where.params, limit, offset],
  );
  return rows.map((r) => r.id);
}

export async function countSongs(filter: SongFilter = {}): Promise<number> {
  const where = songWhere(filter);
  const r = await db().getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM songs s ${where.sql}`, where.params);
  return r?.n ?? 0;
}

export interface SongTotals {
  count: number;
  /** Seconds. */
  duration: number;
  /** Bytes as reported by the server. */
  size: number;
}

export async function songTotals(filter: SongFilter = {}): Promise<SongTotals> {
  const where = songWhere(filter);
  const r = await db().getFirstAsync<{ n: number; d: number | null; b: number | null }>(
    `SELECT COUNT(*) AS n, SUM(s.duration) AS d, SUM(s.size) AS b FROM songs s ${where.sql}`,
    where.params,
  );
  return { count: r?.n ?? 0, duration: r?.d ?? 0, size: r?.b ?? 0 };
}

/** Album tracklist in disc/track order. */
export async function albumSongs(albumId: string): Promise<SongRow[]> {
  const rows = await db().getAllAsync<SongDbRow>(
    `SELECT ${SONG_SELECT} FROM songs s WHERE s.album_id = ? ORDER BY ${DISC_TRACK}, s.sort_title ASC, s.id ASC`,
    [albumId],
  );
  return rows.map(rowToSong);
}

export type ArtistSongSort = 'album' | 'playCount' | 'title' | 'added';

export const ARTIST_SONG_SORTS: Record<ArtistSongSort, SortSpec> = {
  album: { sql: `COALESCE(s.year, 0) DESC, s.sort_album ASC, ${DISC_TRACK}, s.id ASC`, dir: 'desc' },
  playCount: { sql: 's.play_count $DIR, s.played_at DESC, s.sort_title ASC, s.id ASC', dir: 'desc' },
  title: { sql: 's.sort_title $DIR, s.id ASC', dir: 'asc' },
  added: { sql: `s.created_at $DIR, s.sort_album ASC, ${DISC_TRACK}, s.id ASC`, dir: 'desc' },
};

/** Songs where the artist is a track artist or album artist. */
export async function artistSongs(artistId: string, opts: { sort?: ArtistSongSort; limit?: number } = {}): Promise<SongRow[]> {
  const { limit } = paging(opts.limit, 0, 100_000);
  const where = songWhere({ artistId }, await songFilterPlan({ artistId }, limit));
  const rows = await db().getAllAsync<SongDbRow>(
    `SELECT ${SONG_SELECT} FROM songs s ${where.sql}
     ORDER BY ${orderBy(opts.sort, ARTIST_SONG_SORTS, 'album')} LIMIT ?`,
    [...where.params, limit],
  );
  return rows.map(rowToSong);
}

/** Light projection for the mix engine (`MixTrack` shape in src/mixes). */
export interface MixSongRow {
  /** Authoritative full-catalog scope, never inferred from cached detail imports. */
  musicFolderId: string | null;
  id: string;
  title: string;
  artist: string;
  artistNames: string[];
  sources: string[];
  albumArtist: string;
  album: string;
  albumId: string;
  artistId: string;
  year: number;
  genres: string[];
  /** Seconds. */
  duration: number;
  starred: boolean;
  playCount: number;
  /** Epoch ms of the server's last play, or null. */
  playedAt: number | null;
  rating: number;
  explicit: boolean;
}

export async function mixCatalogSize(): Promise<number> {
  return (await db().getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM mix_catalog'))?.n ?? 0;
}

export async function allSongsForMix(ids?: readonly string[]): Promise<MixSongRow[]> {
  if (ids?.length === 0) return [];
  const rows = await db().getAllAsync<{
    id: string;
    title: string;
    display_artist: string;
    artists_json: string;
    downloaded: number;
    music_folder_id: string | null;
    album_artist: string;
    album: string;
    album_id: string;
    artist_id: string;
    year: number | null;
    genres_json: string;
    duration: number;
    starred: number;
    play_count: number;
    played_at: string | null;
    user_rating: number;
    explicit: number;
  }>(
    `SELECT id, title, display_artist, artists_json, album_artist, album, album_id, artist_id, year, genres_json, duration,
       starred_at IS NOT NULL AS starred, play_count, played_at, user_rating, explicit,
       EXISTS (SELECT 1 FROM downloads d WHERE d.song_id = songs.id AND d.status = 'ready') AS downloaded,
       m.music_folder_id
       FROM songs JOIN mix_catalog m ON m.song_id = songs.id
       ${ids ? 'WHERE id IN (SELECT value FROM json_each(?))' : ''} ORDER BY id`,
    ids ? [JSON.stringify(ids)] : [],
  );
  return rows.map((r) => {
    const played = r.played_at ? Date.parse(r.played_at) : NaN;
    return {
      id: r.id,
      musicFolderId: r.music_folder_id,
      title: r.title,
      artist: r.display_artist,
      artistNames: parseJson<ArtistRef[]>(r.artists_json, []).map((a) => a.name).filter(Boolean),
      sources: r.downloaded ? ['server', 'downloaded'] : ['server'],
      albumArtist: r.album_artist,
      album: r.album,
      albumId: r.album_id,
      artistId: r.artist_id,
      year: r.year ?? 0,
      genres: parseJson<string[]>(r.genres_json, []),
      duration: r.duration,
      starred: r.starred === 1,
      playCount: r.play_count,
      playedAt: Number.isFinite(played) ? played : null,
      rating: r.user_rating,
      explicit: r.explicit === 1,
    };
  });
}
