// Pure definitions and paging rules for the "See all" browse lists (src/app/browse/[kind].tsx).
// Data access is injected (`BrowseSources`) so the paging rules run under `bun test`.

import type { TableName } from '@/db/core';
import type { AlbumRow, ArtistRow, GenreWithCoverRow, PlaylistRow } from '@/db/types';

export type BrowseKind =
  | 'trending'
  | 'recent'
  | 'newest'
  | 'frequent'
  | 'random'
  | 'starred-albums'
  | 'highest'
  | 'playlists'
  | 'artists'
  | 'all-artists'
  | 'genres'
  | 'decades'
  | 'years';

export type BrowseShape = 'albums' | 'playlists' | 'artists' | 'genres' | 'decades';

export interface BrowseDef {
  kind: BrowseKind;
  /** Same wording as the Home section that links here. */
  title: string;
  shape: BrowseShape;
  /** Albums render as the 2-column tile grid or as rows. */
  layout: 'grid' | 'rows';
  /** Tables whose invalidation re-reads the loaded window. */
  tables: readonly TableName[];
  /** Fetch everything in one page (the trending ranking is computed over the whole window). */
  singlePage?: boolean;
  empty: { title: string; body: string };
}

const ALBUM_TABLES: readonly TableName[] = ['albums', 'starred'];
// Local play bumps invalidate only 'plays' (not 'albums'), so play-ordered lists subscribe to it.
const PLAYED_ALBUM_TABLES: readonly TableName[] = ['albums', 'starred', 'plays'];
const HISTORY_TABLES: readonly TableName[] = ['history', 'songs', 'albums', 'plays'];

export const BROWSE_DEFS: Record<BrowseKind, BrowseDef> = {
  trending: {
    kind: 'trending',
    title: 'Most played recently',
    shape: 'albums',
    layout: 'grid',
    tables: HISTORY_TABLES,
    singlePage: true,
    empty: { title: 'No recent plays yet', body: 'Albums you play often in the last two weeks show up here.' },
  },
  recent: {
    kind: 'recent',
    title: 'Recently played',
    shape: 'albums',
    layout: 'grid',
    tables: HISTORY_TABLES,
    empty: { title: 'No plays yet', body: 'Albums you listen to show up here.' },
  },
  newest: {
    kind: 'newest',
    title: 'Recently added',
    shape: 'albums',
    layout: 'grid',
    tables: ALBUM_TABLES,
    empty: { title: 'No albums yet', body: 'Albums appear here after your library syncs.' },
  },
  frequent: {
    kind: 'frequent',
    title: 'Most played',
    shape: 'albums',
    layout: 'grid',
    tables: PLAYED_ALBUM_TABLES,
    empty: { title: 'No plays yet', body: 'Your most played albums show up here.' },
  },
  random: {
    kind: 'random',
    title: 'Random picks',
    shape: 'albums',
    layout: 'grid',
    tables: ALBUM_TABLES,
    empty: { title: 'No albums yet', body: 'Albums appear here after your library syncs.' },
  },
  'starred-albums': {
    kind: 'starred-albums',
    title: 'Liked albums',
    shape: 'albums',
    layout: 'grid',
    tables: ALBUM_TABLES,
    empty: { title: 'No liked albums', body: 'Tap the heart on an album to keep it here.' },
  },
  highest: {
    kind: 'highest',
    title: 'Highest rated',
    shape: 'albums',
    layout: 'grid',
    tables: ALBUM_TABLES,
    empty: { title: 'No rated albums', body: 'Albums you rate in Synthy or Navidrome show up here, best first.' },
  },
  years: {
    kind: 'years',
    // The screen titles a range ("1990s", "2004", "2001 – 1995"); this is the fallback.
    title: 'By year',
    shape: 'albums',
    layout: 'grid',
    tables: ['albums', 'songs', 'starred'],
    empty: { title: 'Nothing from these years', body: 'No albums in your library have a year in this range.' },
  },
  decades: {
    kind: 'decades',
    title: 'Decades',
    shape: 'decades',
    layout: 'rows',
    tables: ['albums'],
    singlePage: true,
    empty: { title: 'No years yet', body: 'Albums with a release year appear here after your library syncs.' },
  },
  genres: {
    kind: 'genres',
    title: 'Genres',
    shape: 'genres',
    layout: 'grid',
    tables: ['genres', 'albums'],
    empty: { title: 'No genres yet', body: 'Genres appear here after your library syncs.' },
  },
  playlists: {
    kind: 'playlists',
    title: 'Your playlists',
    shape: 'playlists',
    layout: 'rows',
    tables: ['playlists'],
    empty: { title: 'No playlists', body: 'Playlists from your Navidrome account show up here.' },
  },
  artists: {
    kind: 'artists',
    title: 'Album artists',
    shape: 'artists',
    layout: 'rows',
    tables: ['artists', 'starred'],
    empty: { title: 'No artists yet', body: 'Artists appear here after your library syncs.' },
  },
  'all-artists': {
    kind: 'all-artists',
    title: 'All artists',
    shape: 'artists',
    layout: 'rows',
    tables: ['artists', 'starred'],
    empty: { title: 'No artists yet', body: 'Artists appear here after your library syncs.' },
  },
};

export const BROWSE_KINDS = Object.keys(BROWSE_DEFS) as BrowseKind[];

export function parseBrowseKind(raw: string | string[] | undefined): BrowseKind | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  // Own keys only: `'constructor' in BROWSE_DEFS` is true for every object.
  return v && Object.prototype.hasOwnProperty.call(BROWSE_DEFS, v) ? (v as BrowseKind) : null;
}

export const BROWSE_PAGE_SIZE = 60;
/** Trending is ranked over the whole window, so it is read as one page of this size. */
export const TRENDING_LIMIT = 60;
export const TRENDING_DAYS = 14;

/** Whether another page should be requested after receiving `received` rows for a page of `pageSize`. */
export function hasMorePages(received: number, pageSize = BROWSE_PAGE_SIZE): boolean {
  return received >= pageSize;
}

/** `primary` then the items of `fill` not already present (by id), in order. */
export function mergeUnique<T extends { id: string }>(primary: readonly T[], fill: readonly T[]): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  for (const list of [primary, fill]) {
    for (const item of list) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
  }
  return out;
}

/** Drops repeated ids (pages that overlapped after a concurrent write) so list keys stay unique. */
export function uniqueById<T extends { id: string }>(rows: readonly T[]): T[] {
  const seen = new Set<string>();
  let dup = false;
  for (const r of rows) {
    if (seen.has(r.id)) {
      dup = true;
      break;
    }
    seen.add(r.id);
  }
  return dup ? mergeUnique(rows, []) : (rows as T[]);
}

export type BrowseAlbumSort = 'recent' | 'added' | 'playCount' | 'starred' | 'rating' | 'year';

export interface AlbumQuery {
  sort: BrowseAlbumSort;
  dir?: 'asc' | 'desc';
  starredOnly?: boolean;
  playedOnly?: boolean;
  fromYear?: number;
  toYear?: number;
  offset: number;
  limit: number;
}

/** Repository functions the browse lists read from (the screen passes the SQLite repos). */
export interface BrowseSources {
  /** Albums trending in local history over `days`, topped up from server play counts. */
  trendingAlbums(days: number, limit: number): Promise<AlbumRow[]>;
  /** Distinct albums by most recent local listen. */
  historyAlbums(limit: number): Promise<AlbumRow[]>;
  listAlbums(q: AlbumQuery): Promise<AlbumRow[]>;
  /** The first `limit` albums of today's stable shuffled order (same order as Home's Random picks). */
  seededAlbums(limit: number): Promise<AlbumRow[]>;
  listPlaylists(offset: number, limit: number): Promise<PlaylistRow[]>;
  /** Artists by name; `albumArtistsOnly` false includes track-only and contributing artists. */
  listArtists(offset: number, limit: number, albumArtistsOnly: boolean): Promise<ArtistRow[]>;
  /** The first `limit` genres by song count, each with a representative cover. */
  genres(limit: number): Promise<GenreWithCoverRow[]>;
  /** Album counts per release year. */
  albumYears(): Promise<{ year: number; albums: number }[]>;
}

/**
 * One page of an album list. Pages are windows over a stable order, so a page shorter than `limit`
 * means the list is complete.
 * - recent: local listening history first, then the server's last-played order (as on Home).
 * - frequent: server play count, albums with at least one play.
 * - random: today's seeded order (stable while paging).
 */
export async function albumPage(
  kind: BrowseKind,
  src: BrowseSources,
  offset: number,
  limit: number,
  range: YearRange | null = null,
): Promise<AlbumRow[]> {
  switch (kind) {
    case 'trending':
      return offset === 0 ? src.trendingAlbums(TRENDING_DAYS, TRENDING_LIMIT) : [];
    case 'recent': {
      // The merged list's first `want` items come from at most `want` of each source.
      const want = offset + limit;
      const [history, server] = await Promise.all([
        src.historyAlbums(want),
        src.listAlbums({ sort: 'recent', playedOnly: true, offset: 0, limit: want }),
      ]);
      // Sorted by played date with unknown dates last: the first undated album ends the list.
      const played = takeWhile(server, (a) => a.playedAt !== null);
      return mergeUnique(history, played).slice(offset, offset + limit);
    }
    case 'frequent': {
      const page = await src.listAlbums({ sort: 'playCount', playedOnly: true, offset, limit });
      // Sorted by play count: once a zero appears, the rest are zero too.
      return takeWhile(page, (a) => a.playCount > 0);
    }
    case 'newest':
      return src.listAlbums({ sort: 'added', offset, limit });
    case 'starred-albums':
      return src.listAlbums({ sort: 'starred', starredOnly: true, offset, limit });
    case 'random': {
      const all = await src.seededAlbums(offset + limit);
      return all.slice(offset, offset + limit);
    }
    case 'highest': {
      // Rated only (getAlbumList2 type=highest): sorted by rating, so the first unrated album ends the list.
      const page = await src.listAlbums({ sort: 'rating', offset, limit });
      return takeWhile(page, (a) => a.userRating > 0);
    }
    case 'years':
      return range ? src.listAlbums({ sort: 'year', ...yearRangeQuery(range), offset, limit }) : [];
    case 'playlists':
    case 'artists':
    case 'all-artists':
    case 'genres':
    case 'decades':
      return [];
  }
}

function takeWhile<T>(rows: readonly T[], keep: (r: T) => boolean): T[] {
  const i = rows.findIndex((r) => !keep(r));
  return i === -1 ? (rows as T[]) : rows.slice(0, i);
}

/** A genre in the directory (keyed by name). */
export type GenreEntry = GenreWithCoverRow & { id: string };

export interface DecadeEntry {
  id: string;
  /** First year of the decade (1990). */
  decade: number;
  label: string;
  albums: number;
  from: number;
  to: number;
}

export type BrowseRow = AlbumRow | PlaylistRow | ArtistRow | GenreEntry | DecadeEntry;

/**
 * One page of any browse list, with repeated ids dropped. Playlists follow Home's "Your playlists"
 * order (last changed first); artists are by name (album artists, or everyone credited); genres by
 * song count; decades newest first.
 */
export async function browsePage(
  kind: BrowseKind,
  src: BrowseSources,
  offset: number,
  limit: number,
  range: YearRange | null = null,
): Promise<BrowseRow[]> {
  const shape = BROWSE_DEFS[kind].shape;
  if (shape === 'playlists') return uniqueById(await src.listPlaylists(offset, limit));
  if (shape === 'artists') return uniqueById(await src.listArtists(offset, limit, kind !== 'all-artists'));
  if (shape === 'genres') {
    // Every genre stays reachable (no top-N cutoff): pages are windows over the song-count order.
    const all = await src.genres(offset + limit);
    return uniqueById(all.slice(offset, offset + limit).map((g) => ({ ...g, id: g.name })));
  }
  if (shape === 'decades') return offset === 0 ? decadesFrom(await src.albumYears()) : [];
  return uniqueById(await albumPage(kind, src, offset, limit, range));
}

// ---------------------------------------------------------------------------
// Year ranges (getAlbumList2 type=byYear semantics)

export interface YearRange {
  from: number;
  to: number;
}

const MIN_YEAR = 1;
const MAX_YEAR = 9999;

function yearParam(raw: string | string[] | undefined): number | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (!v || !/^\d{1,4}$/.test(v)) return null;
  const n = Number(v);
  return n >= MIN_YEAR && n <= MAX_YEAR ? n : null;
}

/** `from`/`to` route params; a single year is a range of one. Invalid input yields null. */
export function parseYearRange(from: string | string[] | undefined, to: string | string[] | undefined): YearRange | null {
  const f = yearParam(from);
  const t = yearParam(to);
  if (f === null && t === null) return null;
  return { from: f ?? (t as number), to: t ?? (f as number) };
}

/**
 * Repository query for a range. As with the server's byYear list, `from > to` is not an error: it
 * lists the same years newest first.
 */
export function yearRangeQuery(r: YearRange): { fromYear: number; toYear: number; dir: 'asc' | 'desc' } {
  return { fromYear: Math.min(r.from, r.to), toYear: Math.max(r.from, r.to), dir: r.from > r.to ? 'desc' : 'asc' };
}

/** "1990s", "2004", "1995 – 2001" (or "2001 – 1995" for a reversed range). */
export function yearRangeTitle(r: YearRange): string {
  if (r.from === r.to) return String(r.from);
  if (r.from % 10 === 0 && r.to === r.from + 9) return `${r.from}s`;
  return `${r.from} – ${r.to}`;
}

/** Decades present in the library, newest first, with album counts. */
export function decadesFrom(years: readonly { year: number; albums: number }[]): DecadeEntry[] {
  const counts = new Map<number, number>();
  for (const y of years) {
    if (!Number.isInteger(y.year) || y.year < MIN_YEAR || y.year > MAX_YEAR || y.albums <= 0) continue;
    const d = Math.floor(y.year / 10) * 10;
    counts.set(d, (counts.get(d) ?? 0) + y.albums);
  }
  return [...counts.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([decade, albums]) => ({ id: `d${decade}`, decade, label: `${decade}s`, albums, from: decade, to: decade + 9 }));
}

export interface RowChunk<T> {
  key: string;
  items: T[];
}

/** Splits rows into grid lines of `columns`, keyed by the first id (stable while pages append). */
export function chunkRows<T extends { id: string }>(rows: readonly T[], columns: number): RowChunk<T>[] {
  const n = Math.max(1, Math.floor(columns));
  const out: RowChunk<T>[] = [];
  for (let i = 0; i < rows.length; i += n) out.push({ key: `row:${rows[i].id}`, items: rows.slice(i, i + n) });
  return out;
}

/**
 * Tile subtitle override: play counts where the list is ranked by them, otherwise null (the tile
 * shows its usual artist · year line). `plays` formats a count ("12 plays").
 */
export function browseAlbumSubtitle(
  kind: BrowseKind,
  album: Pick<AlbumRow, 'displayArtist' | 'artist' | 'playCount'> & { recentPlays?: number },
  plays: (n: number) => string,
): string | null {
  const who = album.displayArtist || album.artist;
  const join = (count: string) => (who ? `${who} · ${count}` : count);
  if (kind === 'frequent' && album.playCount > 0) return join(plays(album.playCount));
  if (kind === 'trending' && (album.recentPlays ?? 0) > 0) return join(plays(album.recentPlays ?? 0));
  return null;
}

/**
 * Empty-state body for a list. Lists filled by the library sync say when a sync is still running or
 * cannot run (offline mode); lists built from local plays keep their own explanation.
 */
export function browseEmptyBody(def: Pick<BrowseDef, 'empty' | 'tables'>, state: { offline: boolean; syncing: boolean }): string {
  const fromPlays = def.tables.includes('history');
  if (fromPlays) return def.empty.body;
  if (state.syncing) return 'Your library is syncing. This list fills in when it finishes.';
  if (state.offline) return `${def.empty.body} Offline mode is on, so your library does not sync.`;
  return def.empty.body;
}
