// Local catalog search (prior-art d): exact substring hits first; the fuzzy fallback runs only
// when exact search finds nothing. No network requests. Pure TS.

import { FuzzyIndex, DEFAULT_FUZZY_LIMIT, type SearchDoc, type SearchHit, type SearchKind } from './fuzzy';

export { FuzzyIndex, SEARCH_KINDS, DEFAULT_FUZZY_LIMIT, boundedDistance, subsequenceScore } from './fuzzy';
export type { SearchDoc, SearchHit, SearchKind, FindOptions } from './fuzzy';
export { normalize, terms, codePoints, codePointLength, MAX_QUERY_UNITS, MAX_TERMS, MAX_TERM_POINTS } from './normalize';

export interface CatalogInput {
  songs?: readonly { id: string; title: string; artist?: string | null; album?: string | null }[];
  albums?: readonly { id: string; name: string; artist?: string | null }[];
  artists?: readonly { id: string; name: string }[];
  playlists?: readonly { id: string; name: string; owner?: string | null }[];
}

/** Documents in catalog order: songs [title, artist, album], albums [name, artist], artists [name], playlists [name, owner]. */
export function catalogDocs(input: CatalogInput): SearchDoc[] {
  const docs: SearchDoc[] = [];
  for (const s of input.songs ?? []) docs.push({ id: s.id, kind: 'song', fields: [s.title, s.artist ?? '', s.album ?? ''] });
  for (const a of input.albums ?? []) docs.push({ id: a.id, kind: 'album', fields: [a.name, a.artist ?? ''] });
  for (const a of input.artists ?? []) docs.push({ id: a.id, kind: 'artist', fields: [a.name] });
  for (const p of input.playlists ?? []) docs.push({ id: p.id, kind: 'playlist', fields: [p.name, p.owner ?? ''] });
  return docs;
}

export function buildCatalogIndex(input: CatalogInput): FuzzyIndex {
  return new FuzzyIndex(catalogDocs(input));
}

export interface CatalogResults {
  /** 'exact' substring hits, 'fuzzy' fallback (exact found nothing), or 'none'. */
  mode: 'exact' | 'fuzzy' | 'none';
  songs: string[];
  albums: string[];
  artists: string[];
  playlists: string[];
  /** All hits, best first. */
  hits: SearchHit[];
}

export interface CatalogSearchOptions {
  /** Per-kind cap; default 100. */
  limitPerKind?: number;
  kinds?: readonly SearchKind[];
  /** Facet: only these document ids. */
  ids?: ReadonlySet<string>;
}

function group(mode: CatalogResults['mode'], hits: SearchHit[]): CatalogResults {
  const out: CatalogResults = { mode, songs: [], albums: [], artists: [], playlists: [], hits };
  for (const h of hits) {
    if (h.kind === 'song') out.songs.push(h.id);
    else if (h.kind === 'album') out.albums.push(h.id);
    else if (h.kind === 'artist') out.artists.push(h.id);
    else out.playlists.push(h.id);
  }
  return out;
}

/**
 * Exact first; fuzzy only when exact finds nothing across all requested kinds. Each requested kind
 * gets its own limit BEFORE grouping, so matching songs cannot crowd albums/artists off a screen.
 * For tabbed screens set `kinds` here, rather than filtering the returned global hits afterward.
 */
export function searchCatalog(index: FuzzyIndex, query: string, opts: CatalogSearchOptions = {}): CatalogResults {
  const find = { limit: opts.limitPerKind ?? DEFAULT_FUZZY_LIMIT, kinds: opts.kinds, ids: opts.ids, perKind: true };
  const exact = index.exactHits(query, find);
  if (exact.length > 0) return group('exact', exact);
  const fuzzy = index.findHits(query, find);
  return group(fuzzy.length > 0 ? 'fuzzy' : 'none', fuzzy);
}
