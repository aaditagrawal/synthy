// Local instant search over normalized `search_text` with LIKE, ranked:
// exact name > name prefix > word prefix in name > word prefix in other fields > substring.
// Every query token must match (AND). Ties break by shorter name, popularity, then sort key and id.
import type { BindValue } from '../core';
import { db } from '../core';
import {
  ALBUM_SELECT,
  ARTIST_SELECT,
  PLAYLIST_SELECT,
  rowToAlbum,
  rowToArtist,
  rowToPlaylist,
  rowToSong,
  SONG_SELECT,
  type AlbumDbRow,
  type ArtistDbRow,
  type PlaylistDbRow,
  type SongDbRow,
} from '../mappers';
import { escapeLike, normalizeText, queryTokens } from '../text';
import type { AlbumRow, ArtistRow, PlaylistRow, SongRow } from '../types';

export type SearchKind = 'songs' | 'albums' | 'artists' | 'playlists';

export interface LocalSearchResult {
  query: string;
  songs: SongRow[];
  albums: AlbumRow[];
  artists: ArtistRow[];
  playlists: PlaylistRow[];
}

export interface SearchOptions {
  kinds?: SearchKind[];
  /** Per kind. */
  limit?: number;
  offset?: number;
}

/** WHERE + rank expression for alias `x`. Pure; exported for tests. */
export function searchClause(query: string, alias: string): { where: string; rank: string; params: BindValue[]; rankParams: BindValue[] } | null {
  const q = normalizeText(query);
  const tokens = queryTokens(query);
  if (!q || tokens.length === 0) return null;
  const x = alias;
  const where = tokens.map(() => `${x}.search_text LIKE ? ESCAPE '\\'`).join(' AND ');
  const params: BindValue[] = tokens.map((t) => `%${escapeLike(t)}%`);
  const eq = escapeLike(q);
  const rank = `CASE
      WHEN ${x}.search_name = ? THEN 0
      WHEN ${x}.search_name LIKE ? ESCAPE '\\' THEN 1
      WHEN (' ' || ${x}.search_name) LIKE ? ESCAPE '\\' THEN 2
      WHEN (' ' || ${x}.search_text) LIKE ? ESCAPE '\\' THEN 3
      ELSE 4 END`;
  const rankParams: BindValue[] = [q, `${eq}%`, `% ${eq}%`, `% ${eq}%`];
  return { where, rank, params, rankParams };
}

function page(opts: SearchOptions): [number, number] {
  const limit = opts.limit && opts.limit > 0 ? Math.floor(opts.limit) : 20;
  const offset = opts.offset && opts.offset > 0 ? Math.floor(opts.offset) : 0;
  return [limit, offset];
}

export async function searchSongs(query: string, opts: SearchOptions = {}): Promise<SongRow[]> {
  const c = searchClause(query, 's');
  if (!c) return [];
  const [limit, offset] = page(opts);
  const rows = await db().getAllAsync<SongDbRow>(
    `SELECT ${SONG_SELECT} FROM songs s WHERE ${c.where}
     ORDER BY ${c.rank}, length(s.search_name) ASC, s.play_count DESC, s.sort_title ASC, s.id ASC LIMIT ? OFFSET ?`,
    [...c.params, ...c.rankParams, limit, offset],
  );
  return rows.map(rowToSong);
}

export async function searchAlbums(query: string, opts: SearchOptions = {}): Promise<AlbumRow[]> {
  const c = searchClause(query, 'a');
  if (!c) return [];
  const [limit, offset] = page(opts);
  const rows = await db().getAllAsync<AlbumDbRow>(
    `SELECT ${ALBUM_SELECT} FROM albums a WHERE ${c.where}
     ORDER BY ${c.rank}, length(a.search_name) ASC, a.play_count DESC, a.sort_name ASC, a.id ASC LIMIT ? OFFSET ?`,
    [...c.params, ...c.rankParams, limit, offset],
  );
  return rows.map(rowToAlbum);
}

export async function searchArtists(query: string, opts: SearchOptions = {}): Promise<ArtistRow[]> {
  const c = searchClause(query, 'ar');
  if (!c) return [];
  const [limit, offset] = page(opts);
  const rows = await db().getAllAsync<ArtistDbRow>(
    `SELECT ${ARTIST_SELECT} FROM artists ar WHERE ${c.where}
     ORDER BY ${c.rank}, length(ar.search_name) ASC, ar.is_album_artist DESC, ar.album_count DESC, ar.sort_name ASC, ar.id ASC
     LIMIT ? OFFSET ?`,
    [...c.params, ...c.rankParams, limit, offset],
  );
  return rows.map(rowToArtist);
}

export async function searchPlaylists(query: string, opts: SearchOptions = {}): Promise<PlaylistRow[]> {
  const c = searchClause(query, 'p');
  if (!c) return [];
  const [limit, offset] = page(opts);
  const rows = await db().getAllAsync<PlaylistDbRow>(
    `SELECT ${PLAYLIST_SELECT} FROM playlists p WHERE ${c.where}
     ORDER BY ${c.rank}, length(p.search_name) ASC, p.sort_name ASC, p.id ASC LIMIT ? OFFSET ?`,
    [...c.params, ...c.rankParams, limit, offset],
  );
  return rows.map(rowToPlaylist);
}

const ALL_KINDS: SearchKind[] = ['songs', 'albums', 'artists', 'playlists'];

/** Searches the local index. An empty or punctuation-only query returns empty lists. */
export async function searchLocal(query: string, opts: SearchOptions = {}): Promise<LocalSearchResult> {
  const kinds = new Set(opts.kinds ?? ALL_KINDS);
  const [songs, albums, artists, playlists] = await Promise.all([
    kinds.has('songs') ? searchSongs(query, opts) : Promise.resolve([]),
    kinds.has('albums') ? searchAlbums(query, opts) : Promise.resolve([]),
    kinds.has('artists') ? searchArtists(query, opts) : Promise.resolve([]),
    kinds.has('playlists') ? searchPlaylists(query, opts) : Promise.resolve([]),
  ]);
  return { query, songs, albums, artists, playlists };
}

/** Documents for the fuzzy fallback index (src/search FuzzyIndex): one entry per song. */
export async function songSearchDocs(): Promise<{ id: string; fields: string[] }[]> {
  const rows = await db().getAllAsync<{ id: string; title: string; display_artist: string; album: string }>(
    'SELECT id, title, display_artist, album FROM songs',
  );
  return rows.map((r) => ({ id: r.id, fields: [r.title, r.display_artist, r.album] }));
}
