// "Navidrome similar-song radio" (prior-art b.13): server recommendations validated against the
// local catalog, then a local queue built from similar artists, shared genres, era and listening
// history. Every source passes the same artist/album caps, so a seed whose server answer is just its
// own album (Navidrome without Last.fm returns the seed artist's songs) still gets a varied queue.
// Finite queues, not an endless AutoDJ.

import { hardFilter, MIX_REASONS, type HardFilters } from './engine';
import {
  age,
  catalogValues,
  clamp,
  clean,
  emptyListening,
  listening,
  meanAffinity,
  profiledCatalog,
  profileOf,
  sharesArtist,
  sharesLanguage,
  uniqueProfiles,
  type Listening,
  type Profile,
} from './profile';
import { defaultRng, type Rng } from './rng';
import { DEFAULT_WINDOWS } from './sampler';
import { eligibleForScope, type MixScope } from './scope';
import { HOUR, MAX_MIX_LENGTH, type ListenEvent, type MixTrack } from './types';

export interface RadioSeed {
  songId?: string;
  artistId?: string;
  albumId?: string;
}

export type RadioSource = 'server' | 'library';
export type RecommendationProvenance = 'server-similar' | 'server-top' | 'library-similar' | 'library-fill';
export type ServerProvenance = Extract<RecommendationProvenance, 'server-similar' | 'server-top'>;
export type ProvenanceCounts = Record<RecommendationProvenance, number>;

/** Describes the actual origin without claiming acoustic, mood or taste analysis. */
export function provenanceLabel(provenance: RecommendationProvenance): string {
  switch (provenance) {
    case 'server-similar': return 'Similar songs from your server';
    case 'server-top': return 'Top songs from your server';
    case 'library-similar': return 'Shared metadata from your library';
    case 'library-fill': return 'From your library';
  }
}

export interface RadioItem {
  id: string;
  source: RadioSource;
  provenance: RecommendationProvenance;
  /** Visible label: "Suggested by your server" or "From your library". */
  label: string;
  /** For library fills: why it matched ("Shared artist", …). */
  detail?: string;
}

export interface RadioResult {
  ids: string[];
  fromServer: number;
  fromLibrary: number;
  items: RadioItem[];
  provenanceCounts: ProvenanceCounts;
}

export interface RadioOptions {
  filters?: HardFilters;
  /** Local history (empty when Personalized mixes is off). */
  history?: readonly ListenEvent[];
  /** 0..100 for the library fill; default 35. */
  variety?: number;
  avoidRecent?: boolean;
  now?: number;
  /** Defaults to getSimilarSongs/getSimilarSongs2. Set to server-top for getTopSongs. */
  serverProvenance?: ServerProvenance;
  /** Optional origin for mixed endpoint results, keyed by song id. */
  serverProvenanceById?: ReadonlyMap<string, ServerProvenance>;
  /** Explicit opt-in to fill a remaining shortfall with unrelated library songs. Default false. */
  allowLibraryFill?: boolean;
  /** Applied before candidate generation; the seed may still come from an online-only song. */
  scope?: MixScope;
  /**
   * Artists similar to the seed artist, most similar first (getArtistInfo2 `similarArtist`, live or
   * cached in artist_info). Matched by artist id, then by normalized name.
   */
  similarArtists?: readonly SimilarArtistRef[];
  /** Seed metadata when the catalog does not hold the seed song (online-only or not synced yet). */
  seedTrack?: MixTrack;
}

export interface SimilarArtistRef {
  id?: string;
  name?: string;
}

export const RADIO_REASONS = Object.freeze({
  similarArtist: 'Similar artist',
  playedTogether: 'Played together in your history',
  sameEra: 'Same era',
  relatedGenre: 'Related genre',
});

export const RADIO_LABELS = Object.freeze({
  server: 'Suggested by your server',
  library: 'From your library',
});

export const DEFAULT_RADIO_LENGTH = 50;

/** Union profile of every catalog track behind the seed (song, album or artist). */
function seedProfile(seed: RadioSeed, catalog: ReadonlyMap<string, MixTrack>, seedTrack?: MixTrack): Profile | undefined {
  if (seed.songId) {
    const t = catalog.get(seed.songId) ?? (seedTrack?.id === seed.songId ? seedTrack : undefined);
    if (t) return profileOf(t);
  }
  const key = seed.albumId ? 'albumId' : seed.artistId ? 'artistId' : null;
  if (!key) return undefined;
  const want = key === 'albumId' ? seed.albumId : seed.artistId;
  const parts = uniqueProfiles([...catalog.values()].filter((t) => t[key] === want));
  if (parts.length === 0) return undefined;
  if (parts.length === 1) return parts[0];
  const union = (pick: (p: Profile) => ReadonlySet<string>) => {
    const out = new Set<string>();
    for (const p of parts) for (const v of pick(p)) out.add(v);
    return out;
  };
  const years = parts.map((p) => p.track.year).filter((y) => y > 0).sort((a, b) => a - b);
  const albums = new Set(parts.map((p) => p.album));
  return {
    track: { ...parts[0].track, id: '', year: years.length ? years[Math.floor(years.length / 2)] : 0 },
    artist: parts[0].artist,
    artists: key === 'artistId' ? new Set(parts.flatMap((p) => (p.artist ? [p.artist] : []))) : union((p) => p.artists),
    album: albums.size === 1 ? parts[0].album : '',
    genres: union((p) => p.genres),
    languages: union((p) => p.languages),
    types: union((p) => p.types),
  };
}

/** Greedy rank-preserving spacing: each slot takes the earliest remaining item in the best tier. */
export function spaceByRank<T>(items: readonly T[], artistOf: (t: T) => string, albumOf: (t: T) => string): T[] {
  const left = items.slice();
  const out: T[] = [];
  const recentArtists: string[] = [];
  const recentAlbums: string[] = [];
  while (left.length > 0) {
    let bestAt = 0;
    let bestTier = 4;
    for (let i = 0; i < left.length && bestTier > 0; i++) {
      const a = artistOf(left[i]);
      const b = albumOf(left[i]);
      const tier = (a && recentArtists.includes(a) ? 2 : 0) + (b && recentAlbums.includes(b) ? 1 : 0);
      if (tier < bestTier) {
        bestTier = tier;
        bestAt = i;
      }
    }
    const [picked] = left.splice(bestAt, 1);
    out.push(picked);
    const a = artistOf(picked);
    const b = albumOf(picked);
    if (a) {
      recentArtists.push(a);
      if (recentArtists.length > DEFAULT_WINDOWS.artist) recentArtists.shift();
    }
    if (b) {
      recentAlbums.push(b);
      if (recentAlbums.length > DEFAULT_WINDOWS.album) recentAlbums.shift();
    }
  }
  return out;
}


// ---------------------------------------------------------------------------
// Diversity

/** Per-queue caps. Seed album/artist caps exclude the seed song itself. */
export interface RadioDiversity {
  artistMax: number;
  albumMax: number;
  seedArtistMax: number;
  seedAlbumMax: number;
}

/**
 * Song radio: at most ~8% of the queue per artist (4 of 50), 2 songs per album and nothing else from
 * the seed album. Artist and album radio keep more of their own seed, but still mix in other artists.
 */
export function radioDiversity(seed: RadioSeed, cap: number): RadioDiversity {
  const artistMax = Math.max(2, Math.ceil(cap * 0.08));
  const albumMax = Math.max(1, Math.ceil(cap * 0.04));
  if (seed.songId) return { artistMax, albumMax, seedArtistMax: artistMax, seedAlbumMax: 0 };
  if (seed.albumId) {
    return { artistMax, albumMax, seedArtistMax: Math.max(artistMax, Math.ceil(cap * 0.2)), seedAlbumMax: Math.max(albumMax, Math.ceil(cap * 0.1)) };
  }
  // Artist radio has no seed album; seedAlbumMax caps each of the seed artist's own albums instead.
  return { artistMax, albumMax, seedArtistMax: Math.max(artistMax, Math.ceil(cap * 0.4)), seedAlbumMax: Math.max(albumMax, Math.ceil(cap * 0.1)) };
}

// ---------------------------------------------------------------------------
// Seed signals

const GENERIC_GENRE_WORDS: ReadonlySet<string> = new Set(['music', 'and', 'the', 'of', 'n', 'genre', 'other', 'misc']);
const genreTokenCache = new WeakMap<ReadonlySet<string>, ReadonlySet<string>>();
const genreFamilyCache = new WeakMap<ReadonlySet<string>, ReadonlySet<string>>();

/** Words of the normalized genres ("alternative rock" → alternative, rock) for partial genre matches. */
function genreTokens(genres: ReadonlySet<string>): ReadonlySet<string> {
  let out = genreTokenCache.get(genres);
  if (!out) {
    const words = new Set<string>();
    for (const g of genres) for (const w of g.split(' ')) if (w.length > 1 && !GENERIC_GENRE_WORDS.has(w)) words.add(w);
    out = words;
    genreTokenCache.set(genres, out);
  }
  return out;
}

/**
 * Broad families for common genre words, so a seed tagged "Grunge" relates to "Alternative Rock" and
 * "Hard Rock" even when no tag is shared. Only a weak signal: exact and word matches rank above it.
 */
const FAMILY_WORDS: Readonly<Record<string, readonly string[]>> = {
  rock: ['rock', 'grunge', 'punk', 'metal', 'alternative', 'alt', 'indie', 'shoegaze', 'emo', 'hardcore', 'britpop', 'psychedelic',
    'prog', 'progressive', 'stoner', 'sludge', 'thrash', 'metalcore', 'nu', 'garage', 'surf', 'rockabilly', 'heavy'],
  electronic: ['electronic', 'electronica', 'edm', 'house', 'techno', 'trance', 'dubstep', 'dnb', 'jungle', 'idm', 'ambient', 'downtempo',
    'chillout', 'synthwave', 'electro', 'breakbeat', 'trip', 'lofi', 'dance'],
  hiphop: ['hip', 'hop', 'hiphop', 'rap', 'trap', 'grime', 'drill'],
  pop: ['pop', 'synthpop', 'kpop', 'jpop', 'cpop', 'teen', 'dance'],
  jazz: ['jazz', 'bebop', 'swing', 'bop', 'bigband'],
  classical: ['classical', 'baroque', 'opera', 'orchestral', 'symphony', 'chamber', 'choral', 'concerto'],
  folk: ['folk', 'country', 'americana', 'bluegrass', 'singer', 'songwriter', 'acoustic'],
  soul: ['soul', 'rnb', 'funk', 'motown', 'disco', 'gospel'],
  reggae: ['reggae', 'ska', 'dub', 'dancehall', 'rocksteady'],
  blues: ['blues'],
  latin: ['latin', 'salsa', 'reggaeton', 'bachata', 'cumbia', 'bossa', 'samba', 'tango', 'flamenco'],
  indian: ['bollywood', 'filmi', 'carnatic', 'hindustani', 'bhangra', 'ghazal', 'qawwali', 'sufi', 'desi'],
};
const FAMILY_OF = new Map<string, string[]>();
for (const [family, words] of Object.entries(FAMILY_WORDS)) {
  for (const w of words) FAMILY_OF.set(w, [...(FAMILY_OF.get(w) ?? []), family]);
}
const WHOLE_GENRE_FAMILY: Readonly<Record<string, string>> = { 'r b': 'soul', 'r n b': 'soul', 'd n b': 'electronic', 'k pop': 'pop', 'j pop': 'pop' };

function genreFamilies(genres: ReadonlySet<string>): ReadonlySet<string> {
  let out = genreFamilyCache.get(genres);
  if (!out) {
    const families = new Set<string>();
    for (const g of genres) {
      const whole = WHOLE_GENRE_FAMILY[g];
      if (whole) families.add(whole);
      for (const w of g.split(' ')) for (const f of FAMILY_OF.get(w) ?? []) families.add(f);
    }
    out = families;
    genreFamilyCache.set(genres, out);
  }
  return out;
}

function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let common = 0;
  for (const x of a) if (b.has(x)) common++;
  return common / (a.size + b.size - common);
}

interface SeedSignals {
  profile?: Profile;
  isSeedArtist: (p: Profile) => boolean;
  isSeedAlbum: (p: Profile) => boolean;
  genres: ReadonlySet<string>;
  /** Genres of the seed artist's other songs (not on the seed itself). */
  artistGenres: ReadonlySet<string>;
  genreWords: ReadonlySet<string>;
  families: ReadonlySet<string>;
  year: number;
  languages: ReadonlySet<string>;
  similarRank: (p: Profile) => number;
  similarCount: number;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)];
}

function seedSignals(seed: RadioSeed, sp: Profile | undefined, all: readonly Profile[], similar: readonly SimilarArtistRef[]): SeedSignals {
  const seedArtistIds = new Set<string>();
  if (seed.artistId) seedArtistIds.add(seed.artistId);
  if (sp?.track.artistId && (seed.songId || seed.albumId)) seedArtistIds.add(sp.track.artistId);
  const seedAlbumId = seed.albumId ?? (seed.songId ? sp?.track.albumId : undefined);
  const seedAlbumKey = seed.songId || seed.albumId ? sp?.album ?? '' : '';
  const isSeedArtist = (p: Profile): boolean =>
    (p.track.artistId !== '' && seedArtistIds.has(p.track.artistId)) || (sp !== undefined && sp.artists.size > 0 && sharesArtist(p, sp));
  const isSeedAlbum = (p: Profile): boolean =>
    (!!seedAlbumId && p.track.albumId === seedAlbumId) || (seedAlbumKey !== '' && p.album === seedAlbumKey);

  // The seed artist's other songs add their genres (weaker), and stand in for missing seed tags or year.
  let genres: ReadonlySet<string> = sp?.genres ?? new Set<string>();
  let year = sp?.track.year ?? 0;
  const union = new Set<string>();
  const years: number[] = [];
  for (const p of all) {
    if (!isSeedArtist(p)) continue;
    for (const g of p.genres) union.add(g);
    if (p.track.year > 0) years.push(p.track.year);
  }
  if (genres.size === 0) genres = union;
  if (year <= 0) year = median(years);
  const artistGenres = new Set([...union].filter((g) => !genres.has(g)));
  const allGenres = artistGenres.size > 0 ? new Set([...genres, ...artistGenres]) : genres;

  const byId = new Map<string, number>();
  const byName = new Map<string, number>();
  let rank = 0;
  for (const a of similar) {
    const id = a.id && a.id !== '-1' ? a.id : '';
    const name = a.name ? clean(a.name) : '';
    if ((id && seedArtistIds.has(id)) || (name && sp?.artists.has(name))) continue;
    if (!id && !name) continue;
    if (id && !byId.has(id)) byId.set(id, rank);
    if (name && !byName.has(name)) byName.set(name, rank);
    rank++;
  }
  const similarRank = (p: Profile): number => {
    let best = byId.get(p.track.artistId) ?? -1;
    if (byName.size > 0) {
      for (const a of p.artists) {
        const r = byName.get(a);
        if (r !== undefined && (best < 0 || r < best)) best = r;
      }
    }
    return best;
  };
  return {
    profile: sp, isSeedArtist, isSeedAlbum, genres, artistGenres, genreWords: genreTokens(allGenres), families: genreFamilies(allGenres), year,
    languages: sp?.languages ?? new Set<string>(), similarRank, similarCount: rank,
  };
}

const COLISTEN_WINDOW = 45 * 60 * 1000;
const COLISTEN_REACH = 4;

/**
 * Artists the listener plays next to the seed artist (within a few songs and 45 minutes), from local
 * history. Skips never count. Keyed by the primary artist spacing key.
 */
function coListened(history: readonly ListenEvent[], byId: ReadonlyMap<string, Profile>, isSeedArtist: (p: Profile) => boolean): Map<string, number> {
  const out = new Map<string, number>();
  if (history.length === 0) return out;
  const events = history.filter((e) => !e.skipped && byId.has(e.trackId)).sort((a, b) => a.playedAt - b.playedAt);
  for (let i = 0; i < events.length; i++) {
    if (!isSeedArtist(byId.get(events[i].trackId)!)) continue;
    for (let j = Math.max(0, i - COLISTEN_REACH); j <= Math.min(events.length - 1, i + COLISTEN_REACH); j++) {
      if (j === i || Math.abs(events[j].playedAt - events[i].playedAt) > COLISTEN_WINDOW) continue;
      const p = byId.get(events[j].trackId)!;
      if (!p.artist || isSeedArtist(p)) continue;
      out.set(p.artist, (out.get(p.artist) ?? 0) + (events[j].completed ? 1 : 0.5));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Scoring

interface Scored {
  profile: Profile;
  weight: number;
  reason: string;
}

/** Library relationship to the seed (0 = unrelated) and the strongest reason for it. */
function relation(p: Profile, s: SeedSignals, together: ReadonlyMap<string, number>, kind: 'song' | 'album' | 'artist'): { score: number; reason: string } {
  let score = 0;
  let reason = '';
  const note = (r: string) => { if (!reason) reason = r; };
  if (s.isSeedArtist(p)) {
    // Artist radio is mostly that artist; song radio treats the artist as one source among many.
    score += kind === 'artist' ? 1.6 : kind === 'album' ? 1 : 0.6;
    note(MIX_REASONS.sharedArtist);
  }
  const rank = s.similarRank(p);
  if (rank >= 0) {
    score += 1 - 0.5 * (s.similarCount > 1 ? rank / (s.similarCount - 1) : 0);
    note(RADIO_REASONS.similarArtist);
  }
  const genre = Math.max(
    jaccard(p.genres, s.genres),
    0.6 * jaccard(p.genres, s.artistGenres),
    0.5 * jaccard(genreTokens(p.genres), s.genreWords),
  );
  if (genre > 0) {
    score += 0.9 * genre;
    note(MIX_REASONS.sharedGenre);
  } else if (s.families.size > 0) {
    const fam = jaccard(genreFamilies(p.genres), s.families);
    if (fam > 0) {
      score += 0.25 * fam;
      note(RADIO_REASONS.relatedGenre);
    }
  }
  const played = p.artist ? together.get(p.artist) ?? 0 : 0;
  if (played > 0) {
    score += 0.6 * Math.min(1, played / 3);
    note(RADIO_REASONS.playedTogether);
  }
  if (s.languages.size > 0 && s.profile && sharesLanguage(p, s.profile)) {
    score += 0.15;
    note(MIX_REASONS.sharedLanguage);
  }
  if (kind === 'album' && s.isSeedAlbum(p)) {
    score += 0.3;
    note(MIX_REASONS.sameAlbum);
  }
  const dy = s.year > 0 && p.track.year > 0 ? Math.abs(p.track.year - s.year) : -1;
  if (score > 0) {
    if (dy >= 0) score += 0.35 * Math.exp(-dy / 8);
  } else if (dy >= 0 && dy <= 5 && s.genres.size === 0 && s.similarCount === 0 && together.size === 0) {
    // Nothing else describes the seed: its era is the only honest relationship left.
    score = 0.2 * Math.exp(-dy / 8);
    reason = RADIO_REASONS.sameEra;
  }
  return { score, reason };
}

/** Listener preference: likes, ratings, completions and play counts up; skips and very recent plays down. */
function preference(p: Profile, L: Listening, now: number, avoidRecent: boolean): number {
  const t = L.taste.get(p.track.id);
  const liked = (p.track.starred ? 1 : 0) + (p.track.rating >= 4 ? 0.5 : 0);
  const plays = Math.log1p(t?.completions ?? 0) * 0.8 + Math.min(0.6, Math.log1p(Math.max(0, p.track.playCount)) * 0.12);
  const base = (1 + liked + plays) / (1 + (t?.skips ?? 0) * 1.2);
  const affinity = meanAffinity(p.artists, L.artists) * 0.08 + meanAffinity(p.genres, L.genres) * 0.05;
  const recent = avoidRecent && t?.lastPlayedAt != null ? 0.25 + 0.75 * clamp(age(now, t.lastPlayedAt) / HOUR, 0, 1) : 1;
  return clamp(base * Math.exp(affinity) * recent, 1e-3, 1e3);
}

/**
 * Efraimidis–Spirakis order: weighted random without replacement, highest key first (equal keys
 * keep input order, as a stable sort would). Every key is drawn up front, in input order; the
 * order itself is produced lazily from a heap, since callers usually stop after a few dozen.
 */
export function weightedOrder<T extends { weight: number }>(items: readonly T[], rng: Rng): Iterable<T> {
  const n = items.length;
  const keys = new Float64Array(n);
  for (let i = 0; i < n; i++) keys[i] = Math.log(Math.max(rng.next(), 1e-12)) / items[i].weight;
  return descendingKeys(items, keys);
}

function* descendingKeys<T>(items: readonly T[], keys: Float64Array): Generator<T> {
  const heap = Int32Array.from({ length: items.length }, (_, i) => i);
  // a ranks before b: higher key, then lower index.
  const before = (a: number, b: number) => keys[a] > keys[b] || (keys[a] === keys[b] && a < b);
  let size = heap.length;
  const sift = (from: number) => {
    let i = from;
    for (;;) {
      const l = i * 2 + 1;
      const r = l + 1;
      let top = i;
      if (l < size && before(heap[l], heap[top])) top = l;
      if (r < size && before(heap[r], heap[top])) top = r;
      if (top === i) return;
      const t = heap[i];
      heap[i] = heap[top];
      heap[top] = t;
      i = top;
    }
  };
  for (let i = (size >> 1) - 1; i >= 0; i--) sift(i);
  while (size > 0) {
    const first = heap[0];
    heap[0] = heap[--size];
    sift(0);
    yield items[first];
  }
}

// ---------------------------------------------------------------------------
// Queue

/**
 * `uniqueProfiles([...catalog.values()].filter(inScope))`. The unscoped profiles are shared per
 * catalog map. A scope filters those shared profiles when every value has a distinct id (always
 * true for `catalogMap`), where filtering before or after de-duplication cannot differ.
 */
function libraryProfiles(catalog: ReadonlyMap<string, MixTrack>, inScope: ((t: MixTrack) => boolean) | null): readonly Profile[] {
  const values = catalogValues(catalog);
  const shared = profiledCatalog(values);
  if (!inScope) return shared.profiles;
  if (shared.profiles.length !== values.length) return uniqueProfiles(values.filter(inScope));
  return shared.profiles.filter((p) => inScope(p.track));
}

/**
 * Builds a bounded radio queue (the seed song itself is never included; the player plays it first).
 * 1. server ids (getSimilarSongs2 / getTopSongs order) that exist in the catalog and pass the hard filters;
 * 2. library songs related to the seed: similar artists, shared genres (whole or partial), the seed
 *    artist, artists played alongside it in local history, language, era; weighted by likes and history;
 * 3. opt-in broad fill; 4. only then songs the caps held back;
 * every step drops duplicates, the seed, queued songs and applies the artist/album caps; then spacing.
 */
export function radioFromServer(
  seed: RadioSeed,
  serverSongs: readonly string[],
  catalog: ReadonlyMap<string, MixTrack>,
  queueIds: ReadonlySet<string>,
  limit: number = DEFAULT_RADIO_LENGTH,
  rng: Rng = defaultRng(),
  opts: RadioOptions = {},
): RadioResult {
  const cap = clamp(Math.floor(limit), 0, MAX_MIX_LENGTH);
  const counts: ProvenanceCounts = { 'server-similar': 0, 'server-top': 0, 'library-similar': 0, 'library-fill': 0 };
  if (cap === 0) return { ids: [], fromServer: 0, fromLibrary: 0, items: [], provenanceCounts: counts };
  const passes = hardFilter(opts.filters ?? {});
  const inScope = opts.scope ? eligibleForScope(opts.scope) : () => true;
  const taken = new Set<string>();
  const excluded = (id: string) => taken.has(id) || queueIds.has(id) || id === seed.songId;

  const seedInScope = opts.scope ? eligibleForScope({ ...opts.scope, offline: false }) : () => true;
  const seedCatalog = opts.scope ? new Map([...catalog].filter(([, t]) => seedInScope(t))) : catalog;
  const sp = seedProfile(seed, seedCatalog, opts.seedTrack);
  const all = libraryProfiles(catalog, opts.scope ? inScope : null);
  const signals = seedSignals(seed, sp, sp ? all : [], opts.similarArtists ?? []);
  const caps = radioDiversity(seed, cap);
  const artistSeed = !seed.songId && !seed.albumId;
  const artistCount = new Map<string, number>();
  const albumCount = new Map<string, number>();
  let seedArtistCount = 0;
  let seedAlbumCount = 0;
  const albumKey = (p: Profile) => p.track.albumId || p.album;
  /** `relax` multiplies the caps for the last-resort pass; the seed album stays closed for song radio. */
  const fits = (p: Profile, relax = 1): boolean => {
    if (signals.isSeedAlbum(p)) {
      if (seedAlbumCount >= caps.seedAlbumMax * relax) return false;
    } else {
      const al = albumKey(p);
      const albumCap = artistSeed && signals.isSeedArtist(p) ? caps.seedAlbumMax : caps.albumMax;
      if (al && (albumCount.get(al) ?? 0) >= albumCap * relax) return false;
    }
    if (signals.isSeedArtist(p)) return seedArtistCount < caps.seedArtistMax * relax;
    return !p.artist || (artistCount.get(p.artist) ?? 0) < caps.artistMax * relax;
  };
  const picked: { profile: Profile; item: RadioItem }[] = [];
  const heldBack: { profile: Profile; item: RadioItem }[] = [];
  const held = new Set<string>();
  const offer = (profile: Profile, item: RadioItem): void => {
    if (picked.length >= cap || taken.has(item.id)) return;
    if (!fits(profile)) {
      if (!held.has(item.id)) {
        held.add(item.id);
        heldBack.push({ profile, item });
      }
      return;
    }
    take(profile, item);
  };
  const take = (profile: Profile, item: RadioItem): void => {
    taken.add(item.id);
    picked.push({ profile, item });
    if (signals.isSeedAlbum(profile)) seedAlbumCount++;
    else {
      const al = albumKey(profile);
      if (al) albumCount.set(al, (albumCount.get(al) ?? 0) + 1);
    }
    if (signals.isSeedArtist(profile)) seedArtistCount++;
    else if (profile.artist) artistCount.set(profile.artist, (artistCount.get(profile.artist) ?? 0) + 1);
  };

  // 1. Server recommendations keep their rank, within the caps.
  for (const id of serverSongs) {
    if (picked.length >= cap) break;
    if (excluded(id) || held.has(id)) continue;
    const t = catalog.get(id);
    if (!t || !inScope(t)) continue;
    const p = profileOf(t);
    if (!passes(p)) continue;
    offer(p, { id, source: 'server', label: RADIO_LABELS.server,
      provenance: opts.serverProvenanceById?.get(id) ?? opts.serverProvenance ?? 'server-similar' });
  }

  // 2–3. Library relationships, then the opt-in broad fill.
  const hasSignals = !!sp || signals.similarCount > 0;
  if (picked.length < cap && (hasSignals || opts.allowLibraryFill)) {
    const now = opts.now ?? Date.now();
    const history = opts.history ?? [];
    let L = emptyListening();
    let together = new Map<string, number>();
    if (history.length > 0) {
      // Affinities learn from the whole catalog, not just the candidates.
      let byId: ReadonlyMap<string, Profile>;
      if (opts.scope) {
        const scoped = new Map<string, Profile>();
        for (const p of all) scoped.set(p.track.id, p);
        byId = scoped;
        L = listening(byId, history, now);
      } else {
        // Unscoped, `all` is exactly the shared catalog's profiles.
        const shared = profiledCatalog(catalogValues(catalog));
        byId = shared.byId;
        L = shared.listening(history, now);
      }
      if (hasSignals) together = coListened(history, byId, signals.isSeedArtist);
    }
    const v = clamp(opts.variety ?? 35, 0, 100) / 100;
    const sharpen = 1 + 2 * (1 - v);
    const damp = 1 - v * 0.65;
    const avoidRecent = opts.avoidRecent ?? true;
    const related: Scored[] = [];
    const fill: Scored[] = [];
    const kind = seed.songId ? 'song' : seed.albumId ? 'album' : 'artist';
    for (const p of all) {
      if (excluded(p.track.id) || held.has(p.track.id) || !passes(p)) continue;
      const r = hasSignals ? relation(p, signals, together, kind) : { score: 0, reason: '' };
      if (r.score > 0) {
        const pref = preference(p, L, now, avoidRecent) ** damp;
        related.push({ profile: p, weight: clamp(r.score ** sharpen * pref, 1e-9, 1e6), reason: r.reason });
      } else if (opts.allowLibraryFill) {
        const pref = preference(p, L, now, avoidRecent) ** damp;
        const untaught = L.taste.has(p.track.id) ? 1 : 1 + v * 2;
        fill.push({ profile: p, weight: clamp(pref * untaught, 1e-9, 1e6), reason: '' });
      }
    }
    for (const x of weightedOrder(related, rng)) {
      if (picked.length >= cap) break;
      offer(x.profile, { id: x.profile.track.id, source: 'library', provenance: 'library-similar', label: RADIO_LABELS.library,
        detail: x.reason || MIX_REASONS.sharedMetadata });
    }
    if (picked.length < cap) {
      for (const x of weightedOrder(fill, rng)) {
        if (picked.length >= cap) break;
        offer(x.profile, { id: x.profile.track.id, source: 'library', provenance: 'library-fill', label: RADIO_LABELS.library });
      }
    }
  }

  // 4. A small or one-artist library may still need what the caps held back: doubled caps first, then any.
  for (const relax of [2, Number.POSITIVE_INFINITY]) {
    for (const x of heldBack) {
      if (picked.length >= cap) break;
      if (!taken.has(x.item.id) && (relax === Number.POSITIVE_INFINITY || fits(x.profile, relax))) take(x.profile, x.item);
    }
  }

  const spaced = spaceByRank(picked, (x) => x.profile.artist, (x) => albumKey(x.profile));
  const items = spaced.map((x) => x.item);
  let fromServer = 0;
  for (const item of items) {
    counts[item.provenance]++;
    if (item.source === 'server') fromServer++;
  }
  return { ids: items.map((i) => i.id), fromServer, fromLibrary: items.length - fromServer, items, provenanceCounts: counts };
}
