// Pure search-screen logic: filters, recent-search bookkeeping, result grouping and the
// local -> fuzzy -> server search pipeline. No React Native imports (bun-testable).

export type SearchFilter = 'all' | 'songs' | 'artists' | 'albums' | 'playlists';
export type ResultKind = 'song' | 'artist' | 'album' | 'playlist';

export const SEARCH_FILTERS: readonly { key: SearchFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'songs', label: 'Songs' },
  { key: 'artists', label: 'Artists' },
  { key: 'albums', label: 'Albums' },
  { key: 'playlists', label: 'Playlists' },
];

export const SEARCH_DEBOUNCE_MS = 120;
/** Navidrome returns nothing for queries shorter than 2 characters (opensubsonic §3.4). */
export const SERVER_MIN_QUERY = 2;

export function kindsForFilter(filter: SearchFilter): ResultKind[] {
  switch (filter) {
    case 'songs':
      return ['song'];
    case 'artists':
      return ['artist'];
    case 'albums':
      return ['album'];
    case 'playlists':
      return ['playlist'];
    default:
      return ['artist', 'song', 'album', 'playlist'];
  }
}

// ---------------------------------------------------------------------------
// Recent searches (storage + dedupe live in src/state/settings: addRecentSearch / removeRecentSearch)

/** Subtitle text under a recent search ("Artist", "Song · The Weeknd", ...). */
export function recentSubtitle(kind: ResultKind, artist?: string | null, owner?: string | null): string {
  const who = artist?.trim();
  switch (kind) {
    case 'artist':
      return 'Artist';
    case 'song':
      return who ? `Song · ${who}` : 'Song';
    case 'album':
      return who ? `Album · ${who}` : 'Album';
    case 'playlist': {
      const by = owner?.trim();
      return by ? `Playlist · ${by}` : 'Playlist';
    }
  }
}

// ---------------------------------------------------------------------------
// Result buckets and grouping

export interface Buckets<S, Al, Ar, P> {
  songs: S[];
  albums: Al[];
  artists: Ar[];
  playlists: P[];
}

export function emptyBuckets<S, Al, Ar, P>(): Buckets<S, Al, Ar, P> {
  return { songs: [], albums: [], artists: [], playlists: [] };
}

export function bucketsEmpty(b: Buckets<unknown, unknown, unknown, unknown>, kinds?: readonly ResultKind[]): boolean {
  const ks = kinds ?? (['song', 'album', 'artist', 'playlist'] as const);
  return ks.every((k) => bucketFor(b, k).length === 0);
}

function bucketFor<S, Al, Ar, P>(b: Buckets<S, Al, Ar, P>, kind: ResultKind): unknown[] {
  switch (kind) {
    case 'song':
      return b.songs;
    case 'album':
      return b.albums;
    case 'artist':
      return b.artists;
    case 'playlist':
      return b.playlists;
  }
}

/** Keeps only the buckets for the requested kinds. */
export function restrictBuckets<S, Al, Ar, P>(b: Buckets<S, Al, Ar, P>, kinds: readonly ResultKind[]): Buckets<S, Al, Ar, P> {
  return {
    songs: kinds.includes('song') ? b.songs : [],
    albums: kinds.includes('album') ? b.albums : [],
    artists: kinds.includes('artist') ? b.artists : [],
    playlists: kinds.includes('playlist') ? b.playlists : [],
  };
}

export type ResultListItem<S, Al, Ar, P> =
  | { type: 'header'; key: string; title: string; filter: SearchFilter; count: number }
  | { type: 'song'; key: string; item: S }
  | { type: 'album'; key: string; item: Al }
  | { type: 'artist'; key: string; item: Ar }
  | { type: 'playlist'; key: string; item: P };

/** Per-kind caps for the grouped "All" view; "See all" switches to the chip. */
export const ALL_VIEW_LIMITS: Record<ResultKind, number> = { artist: 3, song: 6, album: 4, playlist: 3 };

const SECTION_ORDER: { kind: ResultKind; title: string; filter: SearchFilter }[] = [
  { kind: 'artist', title: 'Artists', filter: 'artists' },
  { kind: 'song', title: 'Songs', filter: 'songs' },
  { kind: 'album', title: 'Albums', filter: 'albums' },
  { kind: 'playlist', title: 'Playlists', filter: 'playlists' },
];

/**
 * Flattens buckets into list rows. "All" groups by kind (with headers and per-kind caps);
 * a specific chip yields a flat list of that kind only.
 */
export function toResultItems<S extends { id: string }, Al extends { id: string }, Ar extends { id: string }, P extends { id: string }>(
  b: Buckets<S, Al, Ar, P>,
  filter: SearchFilter,
): ResultListItem<S, Al, Ar, P>[] {
  const out: ResultListItem<S, Al, Ar, P>[] = [];
  const push = (kind: ResultKind, items: { id: string }[], limit: number) => {
    for (const item of items.slice(0, limit)) {
      out.push({ type: kind, key: `${kind}:${item.id}`, item } as ResultListItem<S, Al, Ar, P>);
    }
  };
  if (filter !== 'all') {
    const kind = kindsForFilter(filter)[0];
    push(kind, bucketFor(b, kind) as { id: string }[], Number.POSITIVE_INFINITY);
    return out;
  }
  for (const section of SECTION_ORDER) {
    const items = bucketFor(b, section.kind) as { id: string }[];
    if (items.length === 0) continue;
    out.push({ type: 'header', key: `h:${section.kind}`, title: section.title, filter: section.filter, count: items.length });
    push(section.kind, items, ALL_VIEW_LIMITS[section.kind]);
  }
  return out;
}

/** Appends `extra` items whose id is not already present in `base`. */
export function mergeById<T extends { id: string }>(base: readonly T[], extra: readonly T[]): T[] {
  const seen = new Set(base.map((x) => x.id));
  const out = base.slice();
  for (const x of extra) {
    if (!seen.has(x.id)) {
      seen.add(x.id);
      out.push(x);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Pipeline

export type SearchSource = 'local' | 'fuzzy' | 'server' | 'none';

export interface SearchDeps<S, Al, Ar, P> {
  /** Exact indexed search over SQLite (search_text LIKE). */
  local(query: string, kinds: ResultKind[], limit: number): Promise<Buckets<S, Al, Ar, P>>;
  /** Typo/abbreviation fallback; only consulted when exact search finds nothing. */
  fuzzy?(query: string, kinds: ResultKind[], limit: number, signal?: AbortSignal): Promise<Buckets<S, Al, Ar, P> | null>;
  /** Server search3; used when the local library has not been synced yet. */
  server?(query: string, kinds: ResultKind[], limit: number, signal?: AbortSignal): Promise<Buckets<S, Al, Ar, P>>;
  librarySynced: boolean;
}

export interface SearchOutcome<S, Al, Ar, P> {
  query: string;
  buckets: Buckets<S, Al, Ar, P>;
  source: SearchSource;
  /** Results requested per kind; a full kind means more may exist (see hasMore). */
  limit: number;
  /** Some requested kind filled its limit, so a bigger page can show more. */
  hasMore: boolean;
  /**
   * A server or database failure that did not stop the search: the buckets hold whatever local
   * content was still found. Shown beside the results with a persistent Retry.
   */
  error?: unknown;
}

/** Default page per kind: grouped "All" shows a few per kind, a chip shows a long flat list. */
export function searchPageSize(filter: SearchFilter): number {
  return filter === 'all' ? 25 : 100;
}

function filled(b: Buckets<unknown, unknown, unknown, unknown>, kinds: readonly ResultKind[], limit: number): boolean {
  return kinds.some((k) => bucketFor(b, k).length >= limit);
}

/** Server rows first (authoritative while unsynced), then locally known rows the server did not return. */
export function mergeBuckets<S extends { id: string }, Al extends { id: string }, Ar extends { id: string }, P extends { id: string }>(
  first: Buckets<S, Al, Ar, P>,
  second: Buckets<S, Al, Ar, P>,
): Buckets<S, Al, Ar, P> {
  return {
    songs: mergeById(first.songs, second.songs),
    albums: mergeById(first.albums, second.albums),
    artists: mergeById(first.artists, second.artists),
    playlists: mergeById(first.playlists, second.playlists),
  };
}

/**
 * local -> fuzzy -> server, keeping local content through failures (parity W12):
 * - Synced library: exact SQLite search, then the fuzzy fallback when exact finds nothing.
 * - Unsynced library: the server is asked and its rows lead, followed by whatever the partially
 *   synced local index knows. When the server fails, local (and fuzzy) results are returned with the
 *   error attached instead of throwing, so the screen keeps them and offers Retry.
 * Only an abort (newer keystroke) rejects.
 */
export async function runSearch<S extends { id: string }, Al extends { id: string }, Ar extends { id: string }, P extends { id: string }>(
  rawQuery: string,
  filter: SearchFilter,
  deps: SearchDeps<S, Al, Ar, P>,
  opts: { limit?: number; signal?: AbortSignal } = {},
): Promise<SearchOutcome<S, Al, Ar, P>> {
  const query = rawQuery.trim();
  const kinds = kindsForFilter(filter);
  const limit = opts.limit ?? searchPageSize(filter);
  const none = (): SearchOutcome<S, Al, Ar, P> => ({ query, buckets: emptyBuckets(), source: 'none', limit, hasMore: false });
  if (!query) return none();
  const abortIfNeeded = () => {
    if (opts.signal?.aborted) throw opts.signal.reason ?? new Error('aborted');
  };

  let error: unknown;
  let local: Buckets<S, Al, Ar, P> = emptyBuckets();
  try {
    local = restrictBuckets(await deps.local(query, kinds, limit), kinds);
  } catch (e) {
    error = e;
  }
  abortIfNeeded();

  // Unsynced library: ask the server. Without a usable server (offline, query too short), fall
  // through to whatever the partially synced local index has.
  if (!deps.librarySynced && deps.server && query.length >= SERVER_MIN_QUERY) {
    try {
      const server = restrictBuckets(await deps.server(query, kinds, limit, opts.signal), kinds);
      const buckets = mergeBuckets(server, local);
      return { query, buckets, source: 'server', limit, hasMore: filled(server, kinds, limit) || filled(local, kinds, limit) };
    } catch (e) {
      abortIfNeeded();
      error = e;
    }
  }

  if (!bucketsEmpty(local, kinds)) {
    return { query, buckets: local, source: 'local', limit, hasMore: filled(local, kinds, limit), ...(error !== undefined ? { error } : {}) };
  }

  if (deps.fuzzy) {
    try {
      const fuzzy = await deps.fuzzy(query, kinds, limit, opts.signal);
      abortIfNeeded();
      if (fuzzy && !bucketsEmpty(fuzzy, kinds)) {
        const buckets = restrictBuckets(fuzzy, kinds);
        return { query, buckets, source: 'fuzzy', limit, hasMore: filled(buckets, kinds, limit), ...(error !== undefined ? { error } : {}) };
      }
    } catch (e) {
      abortIfNeeded();
      error ??= e;
    }
  }
  return { ...none(), source: 'local', ...(error !== undefined ? { error } : {}) };
}

/** Groups fuzzy-index hits (each carrying its kind) into per-kind id lists, preserving rank order. */
export function groupHitIds(hits: readonly { id: string; kind: ResultKind }[]): Record<ResultKind, string[]> {
  const out: Record<ResultKind, string[]> = { song: [], album: [], artist: [], playlist: [] };
  for (const h of hits) out[h.kind].push(h.id);
  return out;
}
