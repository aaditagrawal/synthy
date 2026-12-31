// Album queries.
import type { BindValue } from '../core';
import { db } from '../core';
import { ALBUM_SELECT, rowToAlbum, rowToAlbumInfo, type AlbumDbRow, type AlbumInfoDbRow } from '../mappers';
import { lookupBeatsScan, orderBy, paging, type SortSpec } from '../sql';
import { seededOrder } from '../text';
import type { AlbumInfoRow, AlbumRow } from '../types';

export type { AlbumInfoRow, AlbumRow } from '../types';

export type AlbumSort = 'name' | 'artist' | 'year' | 'byYear' | 'recent' | 'added' | 'playCount' | 'starred' | 'rating' | 'random';

export interface AlbumFilter {
  starredOnly?: boolean;
  ratedOnly?: boolean;
  genre?: string;
  fromYear?: number;
  toYear?: number;
  /** Album artist (any of the album's artists). */
  artistId?: string;
  /** Only albums with at least one play (server play count or played date). */
  playedOnly?: boolean;
  /** Only albums with at least one READY download. */
  downloadedOnly?: boolean;
}

export interface ListAlbumsOptions extends AlbumFilter {
  sort?: AlbumSort;
  dir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

export const ALBUM_SORTS: Record<AlbumSort, SortSpec> = {
  name: { sql: 'a.sort_name $DIR, a.sort_artist ASC, a.id ASC', dir: 'asc' },
  artist: { sql: 'a.sort_artist $DIR, COALESCE(a.year, 0) ASC, a.sort_name ASC, a.id ASC', dir: 'asc' },
  year: { sql: 'COALESCE(a.year, 0) $DIR, a.sort_name ASC, a.id ASC', dir: 'desc' },
  byYear: { sql: "COALESCE(NULLIF(a.original_release_date, ''), CAST(a.max_year AS TEXT)) $DIR, COALESCE(a.release_date, '') $DIR, a.sort_name $DIR, a.id $DIR", dir: 'asc' },
  recent: { sql: 'a.played_at $DIR, a.sort_name ASC, a.id ASC', dir: 'desc' },
  added: { sql: 'a.created_at $DIR, a.sort_name ASC, a.id ASC', dir: 'desc' },
  playCount: { sql: 'a.play_count $DIR, a.played_at DESC, a.sort_name ASC, a.id ASC', dir: 'desc' },
  starred: { sql: 'a.starred_at $DIR, a.sort_name ASC, a.id ASC', dir: 'desc' },
  rating: { sql: 'a.user_rating $DIR, a.sort_name ASC, a.id ASC', dir: 'desc' },
  random: { sql: 'random()', dir: 'asc' },
};

/** How the artist and genre filters are written; see `SongFilterPlan` and `albumFilterPlan`. */
export interface AlbumFilterPlan {
  scanArtist?: boolean;
  scanGenre?: boolean;
}

/** WHERE clause for an album filter (alias `a`). Pure. */
export function albumWhere(f: AlbumFilter, plan: AlbumFilterPlan = {}): { sql: string; params: BindValue[] } {
  const parts: string[] = [];
  const params: BindValue[] = [];
  if (f.starredOnly) parts.push('a.starred_at IS NOT NULL');
  if (f.ratedOnly) parts.push('a.user_rating > 0');
  if (f.playedOnly) parts.push('(a.play_count > 0 OR a.played_at IS NOT NULL)');
  if (f.genre) {
    parts.push(plan.scanGenre
      ? 'EXISTS (SELECT 1 FROM album_genres g WHERE g.album_id = a.id AND g.genre = ?)'
      : 'a.id IN (SELECT g.album_id FROM album_genres g WHERE g.genre = ?)');
    params.push(f.genre);
  }
  if (f.artistId) {
    parts.push(plan.scanArtist
      ? '(a.artist_id = ? OR EXISTS (SELECT 1 FROM album_artists aa WHERE aa.album_id = a.id AND aa.artist_id = ?))'
      : 'a.id IN (SELECT al.id FROM albums al WHERE al.artist_id = ? UNION SELECT aa.album_id FROM album_artists aa WHERE aa.artist_id = ?)');
    params.push(f.artistId, f.artistId);
  }
  if (typeof f.fromYear === 'number' || typeof f.toYear === 'number') {
    const from = f.fromYear ?? 1;
    const to = f.toYear ?? 9999;
    // ND AlbumsByYear tests either release-year endpoint against the inclusive range.
    parts.push('((a.min_year BETWEEN ? AND ?) OR (a.max_year BETWEEN ? AND ?))');
    params.push(Math.min(from, to), Math.max(from, to), Math.min(from, to), Math.max(from, to));
  }
  if (f.downloadedOnly) {
    parts.push(
      "EXISTS (SELECT 1 FROM songs s JOIN downloads d ON d.song_id = s.id WHERE s.album_id = a.id AND d.status = 'ready')",
    );
  }
  return { sql: parts.length ? `WHERE ${parts.join(' AND ')}` : '', params };
}

export async function getAlbum(id: string): Promise<AlbumRow | null> {
  const r = await db().getFirstAsync<AlbumDbRow>(`SELECT ${ALBUM_SELECT} FROM albums a WHERE a.id = ?`, [id]);
  return r ? rowToAlbum(r) : null;
}

/** Albums for `ids` in the given order (unknown ids skipped). */
export async function getAlbums(ids: readonly string[]): Promise<AlbumRow[]> {
  if (ids.length === 0) return [];
  const rows = await db().getAllAsync<AlbumDbRow>(
    `SELECT ${ALBUM_SELECT} FROM json_each(?) j JOIN albums a ON a.id = j.value ORDER BY j.key`,
    [JSON.stringify(ids)],
  );
  return rows.map(rowToAlbum);
}

/** Picks the faster form of the artist and genre filters for a page ending at row `window`. */
export async function albumFilterPlan(f: AlbumFilter, window: number, sort?: AlbumSort): Promise<AlbumFilterPlan> {
  if ((!f.artistId && !f.genre) || sort === 'random') return {};
  const r = await db().getFirstAsync<{ total: number | null; artist: number; genre: number }>(
    `SELECT (SELECT max(rowid) FROM albums) AS total,
       (SELECT count(*) FROM albums WHERE artist_id = ?) + (SELECT count(*) FROM album_artists WHERE artist_id = ?) AS artist,
       COALESCE((SELECT album_count FROM genres WHERE name = ?), (SELECT count(*) FROM album_genres WHERE genre = ?)) AS genre`,
    [f.artistId ?? '', f.artistId ?? '', f.genre ?? '', f.genre ?? ''],
  );
  const total = r?.total ?? 0;
  return {
    scanArtist: !!f.artistId && !lookupBeatsScan(r?.artist ?? 0, total, window),
    scanGenre: !!f.genre && !lookupBeatsScan(r?.genre ?? 0, total, window),
  };
}

export async function listAlbums(opts: ListAlbumsOptions = {}): Promise<AlbumRow[]> {
  const { limit, offset } = paging(opts.limit, opts.offset, 50_000);
  const hasYear = opts.fromYear !== undefined || opts.toYear !== undefined;
  const sort = opts.sort ?? (hasYear ? 'byYear' : 'name');
  const where = albumWhere(opts, await albumFilterPlan(opts, offset + limit, sort));
  const dir = opts.dir ?? (hasYear && (opts.fromYear ?? 1) > (opts.toYear ?? 9999) ? 'desc' : undefined);
  const rows = await db().getAllAsync<AlbumDbRow>(
    `SELECT ${ALBUM_SELECT} FROM albums a ${where.sql} ORDER BY ${orderBy(sort, ALBUM_SORTS, 'name', dir)} LIMIT ? OFFSET ?`,
    [...where.params, limit, offset],
  );
  return rows.map(rowToAlbum);
}

export function highestRatedAlbums(opts: Omit<ListAlbumsOptions, 'sort' | 'ratedOnly'> = {}): Promise<AlbumRow[]> {
  return listAlbums({ ...opts, ratedOnly: true, sort: 'rating' });
}

export function albumsByYear(fromYear: number, toYear = fromYear, opts: Omit<ListAlbumsOptions, 'fromYear' | 'toYear'> = {}): Promise<AlbumRow[]> {
  return listAlbums({ ...opts, fromYear, toYear });
}

export function albumsByDecade(decade: number, opts: Omit<ListAlbumsOptions, 'fromYear' | 'toYear'> = {}): Promise<AlbumRow[]> {
  const first = Math.floor(decade / 10) * 10;
  return albumsByYear(first, first + 9, opts);
}

export async function countAlbums(filter: AlbumFilter = {}): Promise<number> {
  const where = albumWhere(filter);
  const r = await db().getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM albums a ${where.sql}`, where.params);
  return r?.n ?? 0;
}

/** Albums credited to the artist as album artist, newest first. */
export function artistAlbums(artistId: string): Promise<AlbumRow[]> {
  return listAlbums({ artistId, sort: 'year', dir: 'desc' });
}

/** Albums where the artist only appears on tracks ("Appears on"). */
export async function artistAppearsOn(artistId: string, limit = 50): Promise<AlbumRow[]> {
  const rows = await db().getAllAsync<AlbumDbRow>(
    `SELECT ${ALBUM_SELECT} FROM albums a
     WHERE a.id IN (SELECT s.album_id FROM songs s JOIN song_artists sa ON sa.song_id = s.id
                    WHERE sa.artist_id = ? AND sa.role = 'artist')
       AND a.artist_id <> ?
       AND NOT EXISTS (SELECT 1 FROM album_artists aa WHERE aa.album_id = a.id AND aa.artist_id = ?)
     ORDER BY COALESCE(a.year, 0) DESC, a.sort_name ASC, a.id ASC LIMIT ?`,
    [artistId, artistId, artistId, limit],
  );
  return rows.map(rowToAlbum);
}

/** Distinct years present in the library (for decade/year browsing), newest first. */
export async function albumYears(): Promise<{ year: number; albums: number }[]> {
  return db().getAllAsync<{ year: number; albums: number }>(
    'SELECT year, COUNT(*) AS albums FROM albums WHERE year IS NOT NULL GROUP BY year ORDER BY year DESC',
  );
}

export async function getAlbumInfo(albumId: string): Promise<AlbumInfoRow | null> {
  const r = await db().getFirstAsync<AlbumInfoDbRow>('SELECT * FROM album_info WHERE album_id = ?', [albumId]);
  return r ? rowToAlbumInfo(r) : null;
}

/** Albums in a stable pseudo-random order for `seed` (e.g. the day index): same seed, same order. */
export async function seededAlbums(seed: string, limit: number, filter: AlbumFilter = {}): Promise<AlbumRow[]> {
  const where = albumWhere(filter);
  const ids = await db().getAllAsync<{ id: string }>(`SELECT a.id FROM albums a ${where.sql}`, where.params);
  const picked = seededOrder(ids, seed, (r) => r.id)
    .slice(0, Math.max(0, limit))
    .map((r) => r.id);
  return getAlbums(picked);
}
