// Artist queries.
import type { BindValue } from '../core';
import { db } from '../core';
import { ARTIST_SELECT, rowToArtist, rowToArtistInfo, type ArtistDbRow, type ArtistInfoDbRow } from '../mappers';
import { orderBy, paging, type SortSpec } from '../sql';
import type { ArtistInfoRow, ArtistRow } from '../types';

export type { ArtistInfoRow, ArtistRow, SimilarArtistRow } from '../types';

export type ArtistSort = 'name' | 'albumCount' | 'starred' | 'rating' | 'random';

export interface ArtistFilter {
  /** Only artists credited as album artist (what `getArtists` lists). */
  albumArtistsOnly?: boolean;
  starredOnly?: boolean;
  /** Only artists with at least one READY download. */
  downloadedOnly?: boolean;
}

export interface ListArtistsOptions extends ArtistFilter {
  sort?: ArtistSort;
  dir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

export const ARTIST_SORTS: Record<ArtistSort, SortSpec> = {
  name: { sql: 'ar.sort_name $DIR, ar.id ASC', dir: 'asc' },
  albumCount: { sql: 'ar.album_count $DIR, ar.sort_name ASC, ar.id ASC', dir: 'desc' },
  starred: { sql: 'ar.starred_at $DIR, ar.sort_name ASC, ar.id ASC', dir: 'desc' },
  rating: { sql: 'ar.user_rating $DIR, ar.sort_name ASC, ar.id ASC', dir: 'desc' },
  random: { sql: 'random()', dir: 'asc' },
};

export function artistWhere(f: ArtistFilter): { sql: string; params: BindValue[] } {
  const parts: string[] = [];
  if (f.albumArtistsOnly) parts.push('ar.is_album_artist = 1');
  if (f.starredOnly) parts.push('ar.starred_at IS NOT NULL');
  if (f.downloadedOnly) {
    parts.push(
      `EXISTS (SELECT 1 FROM song_artists sa JOIN downloads d ON d.song_id = sa.song_id
               WHERE sa.artist_id = ar.id AND d.status = 'ready')`,
    );
  }
  return { sql: parts.length ? `WHERE ${parts.join(' AND ')}` : '', params: [] };
}

export async function getArtist(id: string): Promise<ArtistRow | null> {
  const r = await db().getFirstAsync<ArtistDbRow>(`SELECT ${ARTIST_SELECT} FROM artists ar WHERE ar.id = ?`, [id]);
  return r ? rowToArtist(r) : null;
}

export async function getArtists(ids: readonly string[]): Promise<ArtistRow[]> {
  if (ids.length === 0) return [];
  const rows = await db().getAllAsync<ArtistDbRow>(
    `SELECT ${ARTIST_SELECT} FROM json_each(?) j JOIN artists ar ON ar.id = j.value ORDER BY j.key`,
    [JSON.stringify(ids)],
  );
  return rows.map(rowToArtist);
}

export async function listArtists(opts: ListArtistsOptions = {}): Promise<ArtistRow[]> {
  const where = artistWhere(opts);
  const { limit, offset } = paging(opts.limit, opts.offset, 50_000);
  const rows = await db().getAllAsync<ArtistDbRow>(
    `SELECT ${ARTIST_SELECT} FROM artists ar ${where.sql} ORDER BY ${orderBy(opts.sort, ARTIST_SORTS, 'name', opts.dir)} LIMIT ? OFFSET ?`,
    [...where.params, limit, offset],
  );
  return rows.map(rowToArtist);
}

export async function countArtists(filter: ArtistFilter = {}): Promise<number> {
  const where = artistWhere(filter);
  const r = await db().getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM artists ar ${where.sql}`, where.params);
  return r?.n ?? 0;
}

export function allArtists(opts: ListArtistsOptions = {}): Promise<ArtistRow[]> {
  return listArtists({ ...opts, albumArtistsOnly: false });
}

export function albumArtists(opts: ListArtistsOptions = {}): Promise<ArtistRow[]> {
  return listArtists({ ...opts, albumArtistsOnly: true });
}

/** Number of songs crediting the artist (track or album artist). */
export async function artistSongCount(artistId: string): Promise<number> {
  const r = await db().getFirstAsync<{ n: number }>(
    'SELECT COUNT(DISTINCT song_id) AS n FROM song_artists WHERE artist_id = ?',
    [artistId],
  );
  return r?.n ?? 0;
}

/** Cached biography / similar artists / images, or null when never fetched (see refreshArtist). */
export async function getArtistInfo(artistId: string): Promise<ArtistInfoRow | null> {
  const r = await db().getFirstAsync<ArtistInfoDbRow>('SELECT * FROM artist_info WHERE artist_id = ?', [artistId]);
  return r ? rowToArtistInfo(r) : null;
}
