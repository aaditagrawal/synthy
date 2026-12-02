// Genre queries.
import { db } from '../core';
import { rowToGenre, type GenreDbRow } from '../mappers';
import { orderBy, paging, type SortSpec } from '../sql';
import type { GenreRow, GenreWithCoverRow } from '../types';

export type { GenreRow, GenreWithCoverRow } from '../types';

export type GenreSort = 'songCount' | 'albumCount' | 'name';

export const GENRE_SORTS: Record<GenreSort, SortSpec> = {
  songCount: { sql: 'g.song_count $DIR, g.name ASC', dir: 'desc' },
  albumCount: { sql: 'g.album_count $DIR, g.name ASC', dir: 'desc' },
  name: { sql: 'g.search_name $DIR, g.name ASC', dir: 'asc' },
};

export interface ListGenresOptions { sort?: GenreSort; dir?: 'asc' | 'desc'; limit?: number; offset?: number }

export async function listGenres(opts: ListGenresOptions = {}): Promise<GenreRow[]> {
  const { limit, offset } = paging(opts.limit, opts.offset, 10_000);
  const rows = await db().getAllAsync<GenreDbRow>(
    `SELECT g.name, g.song_count, g.album_count FROM genres g WHERE g.song_count > 0
     ORDER BY ${orderBy(opts.sort, GENRE_SORTS, 'songCount', opts.dir)} LIMIT ? OFFSET ?`,
    [limit, offset],
  );
  return rows.map(rowToGenre);
}

export async function getGenre(name: string): Promise<GenreRow | null> {
  const r = await db().getFirstAsync<GenreDbRow>('SELECT name, song_count, album_count FROM genres WHERE name = ?', [name]);
  return r ? rowToGenre(r) : null;
}

export async function countGenres(): Promise<number> {
  const r = await db().getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM genres WHERE song_count > 0');
  return r?.n ?? 0;
}

/**
 * Genres by song count, each with a representative cover: the most played album of that genre
 * (ties: most recently added) that has art.
 */
export async function topGenres(limit = 12): Promise<GenreWithCoverRow[]> {
  const rows = await db().getAllAsync<GenreDbRow & { cover_art: string | null }>(
    `SELECT g.name, g.song_count, g.album_count,
       (SELECT a.cover_art FROM album_genres ag JOIN albums a ON a.id = ag.album_id
         WHERE ag.genre = g.name AND a.cover_art <> ''
         ORDER BY a.play_count DESC, a.created_at DESC, a.id ASC LIMIT 1) AS cover_art
     FROM genres g WHERE g.song_count > 0
     ORDER BY g.song_count DESC, g.name ASC LIMIT ?`,
    [Math.max(1, Math.floor(limit))],
  );
  return rows.map((r) => ({ ...rowToGenre(r), coverArt: r.cover_art ?? '' }));
}
