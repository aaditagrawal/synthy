// Track profiles, the listening model and metadata similarity (prior-art b.1, b.5, b.6).
// Ported from Side A `DiscoveryEngine.kt` / `Deduplicator.normalized`.

import { DAY, type ListenEvent, type MixTrack } from './types';

export const TASTE_ENDINGS: ReadonlySet<string> = new Set(['skip', 'ended', 'transition']);
export const PLACEHOLDERS: ReadonlySet<string> = new Set([
  'unknown',
  'unknown artist',
  'unknown album',
  'unknown genre',
  'unknown language',
  'various',
  'various artists',
  'n a',
  'not available',
  'untagged',
]);
export const LANGUAGE_NAMES: Readonly<Record<string, string>> = {
  en: 'english', eng: 'english', hi: 'hindi', hin: 'hindi', ta: 'tamil', tam: 'tamil',
  te: 'telugu', tel: 'telugu', bn: 'bengali', ben: 'bengali', mr: 'marathi', mar: 'marathi',
  pa: 'punjabi', pan: 'punjabi', ur: 'urdu', urd: 'urdu', es: 'spanish', spa: 'spanish',
  pt: 'portuguese', por: 'portuguese',
};

const PUNCTUATION = /[\p{P}\p{S}]+/gu;
const WHITESPACE = /\s+/gu;

/** NFKC, lower case, punctuation and symbols to spaces, whitespace collapsed (Deduplicator.normalized). */
export function norm(value: string): string {
  let ascii = true;
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) >= 128) {
      ascii = false;
      break;
    }
  }
  if (!ascii) {
    return value.normalize('NFKC').toLowerCase().replace(PUNCTUATION, ' ').replace(WHITESPACE, ' ').trim();
  }
  // ASCII is already NFKC: fold case, punctuation and whitespace in one pass.
  let out = '';
  let lastSpace = true;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c >= 65 && c <= 90) {
      out += String.fromCharCode(c + 32);
      lastSpace = false;
    } else if ((c >= 97 && c <= 122) || (c >= 48 && c <= 57)) {
      out += value[i];
      lastSpace = false;
    } else if ((c >= 32 && c <= 126) || (c >= 9 && c <= 13)) {
      if (!lastSpace) out += ' ';
      lastSpace = true;
    } else {
      out += value[i];
      lastSpace = false;
    }
  }
  return lastSpace && out.length > 0 ? out.slice(0, -1) : out;
}

export const clean = (value: string, fold: (v: string) => string = norm): string => {
  const v = fold(value);
  return PLACEHOLDERS.has(v) ? '' : v;
};

export const lang = (value: string, fold: (v: string) => string = norm): string => {
  const v = clean(value, fold);
  return LANGUAGE_NAMES[v] ?? v;
};

export interface Profile {
  track: MixTrack;
  /** Spacing key: primary artist (blank never counts). */
  artist: string;
  artists: ReadonlySet<string>;
  /** Album identity: album artist, title, year, version joined by NUL; '' when unknown. */
  album: string;
  genres: ReadonlySet<string>;
  languages: ReadonlySet<string>;
  types: ReadonlySet<string>;
}

const EMPTY: ReadonlySet<string> = new Set<string>();

/**
 * Per-call profile factory. Profiles' sets are read-only, so identical tag lists share one Set
 * (most tracks repeat their album's genres and artists), which keeps cold builds cheap.
 */
class ProfileBuilder {
  private readonly folded = new Map<string, string>();
  private readonly sets = new Map<string, ReadonlySet<string>>();

  readonly fold = (v: string): string => {
    let r = this.folded.get(v);
    if (r === undefined) {
      r = norm(v);
      this.folded.set(v, r);
    }
    return r;
  };

  private clean(v: string | undefined): string {
    return v ? clean(v, this.fold) : '';
  }

  private shared(kind: string, values: readonly (string | undefined)[], map: (v: string) => string): ReadonlySet<string> {
    if (values.length === 0) return EMPTY;
    const key = kind + values.join('\u0001');
    let set = this.sets.get(key);
    if (!set) {
      const out = new Set<string>();
      for (const v of values) {
        const t = v ? map(v) : '';
        if (t) out.add(t);
      }
      set = out.size === 0 ? EMPTY : out;
      this.sets.set(key, set);
    }
    return set;
  }

  build(track: MixTrack): Profile {
    const c = (v: string) => this.clean(v);
    const names = track.artistNames;
    const artist = (names && names.length > 0 ? this.clean(names[0]) : '') || this.clean(track.artist) || this.clean(track.albumArtist);
    const artistValues: (string | undefined)[] = names && names.length > 0 ? [track.artist, track.albumArtist, ...names] : [track.artist, track.albumArtist];
    const title = this.clean(track.album);
    const albumArtist = track.albumArtist ? this.fold(track.albumArtist) : '';
    const year = track.year > 0 ? String(track.year) : '';
    const version = track.version ? this.fold(track.version) : '';
    const album = title ? `${albumArtist || artist}\u0000${title}\u0000${year}\u0000${version}` : '';
    return {
      track,
      artist,
      artists: this.shared('a', artistValues, c),
      album,
      genres: this.shared('g', track.genres, c),
      languages: track.languages && track.languages.length > 0 ? this.shared('l', track.languages, (v) => lang(v, this.fold)) : EMPTY,
      types: track.releaseTypes && track.releaseTypes.length > 0 ? this.shared('t', track.releaseTypes, c) : EMPTY,
    };
  }
}

// Profiles are pure functions of the (immutable) track object.
const profileCache = new WeakMap<MixTrack, Profile>();

function profileWith(track: MixTrack, builder: ProfileBuilder): Profile {
  let p = profileCache.get(track);
  if (!p) {
    p = builder.build(track);
    profileCache.set(track, p);
  }
  return p;
}

/** Single-track profile (memoized per object). Prefer `uniqueProfiles` for many tracks. */
export function profileOf(track: MixTrack): Profile {
  return profileCache.get(track) ?? profileWith(track, new ProfileBuilder());
}

/** Distinct-by-id (first occurrence wins), profiled with one shared builder per call. */
export function uniqueProfiles(tracks: readonly MixTrack[]): Profile[] {
  const builder = new ProfileBuilder();
  const seen = new Set<string>();
  const out: Profile[] = [];
  for (const t of tracks) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    out.push(profileWith(t, builder));
  }
  return out;
}

/** Positions in `ProfiledCatalog.profiles`, grouped by a non-blank spacing key. */
export interface ProfileGroups {
  artists: ReadonlyMap<string, readonly number[]>;
  albums: ReadonlyMap<string, readonly number[]>;
}

/**
 * Structures every mix over one catalog shares: distinct profiles (as `uniqueProfiles`), the id
 * lookup, spacing groups and the listening model per history snapshot. Results are shared and must
 * be treated as read-only.
 */
export class ProfiledCatalog {
  readonly profiles: readonly Profile[];
  readonly byId: ReadonlyMap<string, Profile>;
  private groupCache: ProfileGroups | null = null;
  private readonly listeningCache = new WeakMap<readonly ListenEvent[], { now: number; value: Listening }>();

  constructor(tracks: readonly MixTrack[]) {
    const profiles = uniqueProfiles(tracks);
    const byId = new Map<string, Profile>();
    for (const p of profiles) byId.set(p.track.id, p);
    this.profiles = profiles;
    this.byId = byId;
  }

  groups(): ProfileGroups {
    if (this.groupCache) return this.groupCache;
    const artists = new Map<string, number[]>();
    const albums = new Map<string, number[]>();
    const add = (target: Map<string, number[]>, key: string, i: number) => {
      if (!key) return;
      const list = target.get(key);
      if (list) list.push(i);
      else target.set(key, [i]);
    };
    this.profiles.forEach((p, i) => {
      add(artists, p.artist, i);
      add(albums, p.album, i);
    });
    this.groupCache = { artists, albums };
    return this.groupCache;
  }

  /** `listening(byId, history, now)`, remembered for the latest `now` of each history array. */
  listening(history: readonly ListenEvent[], now: number): Listening {
    const hit = this.listeningCache.get(history);
    if (hit && Object.is(hit.now, now)) return hit.value;
    const value = listening(this.byId, history, now);
    this.listeningCache.set(history, { now, value });
    return value;
  }
}

const catalogs = new WeakMap<readonly MixTrack[], { sourceLength: number; catalog: ProfiledCatalog }>();
const mapCatalogs = new WeakMap<ReadonlyMap<string, MixTrack>, { size: number; tracks: readonly MixTrack[] }>();

/**
 * Shared catalog structures for a track array, memoized by array identity. Like the per-track
 * profile cache this assumes inputs are not mutated after use; a length change rebuilds.
 */
export function profiledCatalog(tracks: readonly MixTrack[]): ProfiledCatalog {
  const hit = catalogs.get(tracks);
  if (hit && hit.sourceLength === tracks.length) return hit.catalog;
  const catalog = new ProfiledCatalog(tracks);
  catalogs.set(tracks, { sourceLength: tracks.length, catalog });
  return catalog;
}

/** `[...map.values()]`, memoized by map identity (a size change rebuilds). */
export function catalogValues(map: ReadonlyMap<string, MixTrack>): readonly MixTrack[] {
  const hit = mapCatalogs.get(map);
  if (hit && hit.size === map.size) return hit.tracks;
  const tracks = [...map.values()];
  mapCatalogs.set(map, { size: map.size, tracks });
  return tracks;
}

export function uniqueById<T extends { id: string }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const t of items) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    out.push(t);
  }
  return out;
}

export interface Taste {
  completions: number;
  skips: number;
  lastPlayedAt: number | null;
}

export interface Listening {
  /** Track id → latest heard time (epoch ms). */
  heard: Map<string, number>;
  taste: Map<string, Taste>;
  artists: Map<string, number>;
  genres: Map<string, number>;
  languages: Map<string, number>;
  types: Map<string, number>;
}

export function emptyListening(): Listening {
  return { heard: new Map(), taste: new Map(), artists: new Map(), genres: new Map(), languages: new Map(), types: new Map() };
}

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const age = (now: number, playedAt: number): number => Math.max(0, now - playedAt);

function addAffinity(target: Map<string, number>, keys: ReadonlySet<string>, reward: number): void {
  if (keys.size === 0) return;
  const share = reward / keys.size;
  for (const k of keys) target.set(k, clamp((target.get(k) ?? 0) + share, -1000, 1000));
}

/** Folds history into heard times, per-track taste and decayed tag affinities (30-day e-folding). */
export function listening(byId: ReadonlyMap<string, Profile>, history: readonly ListenEvent[], now: number): Listening {
  const L = emptyListening();
  for (const e of history) {
    const p = byId.get(e.trackId);
    if (!p) continue;
    const teaches = e.endReason === '' || TASTE_ENDINGS.has(e.endReason);
    const durMs = p.track.duration > 0 ? Math.round(p.track.duration * 1000) : 0;
    const threshold = durMs > 0 ? Math.min(30_000, Math.max(1, Math.floor(durMs / 2))) : 30_000;
    if (teaches || e.completed || e.listenedMs >= threshold) {
      const prev = L.heard.get(e.trackId);
      L.heard.set(e.trackId, prev === undefined ? e.playedAt : Math.max(prev, e.playedAt));
    }
    if (!teaches) continue;
    let t = L.taste.get(e.trackId);
    if (!t) {
      t = { completions: 0, skips: 0, lastPlayedAt: null };
      L.taste.set(e.trackId, t);
    }
    t.lastPlayedAt = t.lastPlayedAt === null ? e.playedAt : Math.max(t.lastPlayedAt, e.playedAt);
    const decay = Math.exp(-age(now, e.playedAt) / (30 * DAY));
    if (e.skipped) t.skips = Math.min(t.skips + decay, 1000);
    else if (e.completed) t.completions = Math.min(t.completions + decay, 1000);
    const reward = (e.skipped ? -1.5 : e.completed ? 1.0 : 0.1) * decay;
    addAffinity(L.artists, p.artists, reward);
    addAffinity(L.genres, p.genres, reward);
    addAffinity(L.languages, p.languages, reward);
    addAffinity(L.types, p.types, reward);
  }
  return L;
}

export function meanAffinity(keys: ReadonlySet<string>, values: ReadonlyMap<string, number>): number {
  if (keys.size === 0) return 0;
  let sum = 0;
  for (const k of keys) sum += values.get(k) ?? 0;
  return clamp(sum / keys.size, -3, 8);
}

function overlap(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let common = 0;
  for (const x of a) if (b.has(x)) common++;
  return common / (a.size + b.size - common);
}

function intersects(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const x of a) if (b.has(x)) return true;
  return false;
}

/** Fixed evidence weights: one sparse matching tag cannot reach 100%. */
export function similarity(a: Profile, b: Profile): number {
  const era = a.track.year > 0 && b.track.year > 0 ? Math.exp(-Math.abs(a.track.year - b.track.year) / 15) : 0;
  return clamp(
    overlap(a.artists, b.artists) * 0.25 +
      overlap(a.genres, b.genres) * 0.3 +
      overlap(a.languages, b.languages) * 0.15 +
      era * 0.15 +
      overlap(a.types, b.types) * 0.1 +
      (a.album !== '' && a.album === b.album ? 0.05 : 0),
    0,
    1,
  );
}

/** Similar eligibility: a shared artist, genre, language or the exact album. Type or era alone never qualifies. */
export function sharedSignal(a: Profile, b: Profile): boolean {
  return (
    intersects(a.artists, b.artists) ||
    intersects(a.genres, b.genres) ||
    intersects(a.languages, b.languages) ||
    (a.album !== '' && a.album === b.album)
  );
}

export const sharesArtist = (a: Profile, b: Profile): boolean => intersects(a.artists, b.artists);
export const sharesGenre = (a: Profile, b: Profile): boolean => intersects(a.genres, b.genres);
export const sharesLanguage = (a: Profile, b: Profile): boolean => intersects(a.languages, b.languages);

/**
 * Server-side last-played times as heard-only evidence: endReason "server" never teaches taste,
 * but marks the track as heard at that time (Unplayed / Rediscover / Played filter).
 */
export function serverPlayEvents(tracks: readonly MixTrack[]): ListenEvent[] {
  const out: ListenEvent[] = [];
  for (const t of tracks) {
    if (t.playedAt != null && t.playedAt > 0) {
      out.push({ trackId: t.id, playedAt: t.playedAt, completed: false, skipped: false, listenedMs: Number.MAX_SAFE_INTEGER, endReason: 'server' });
    }
  }
  return out;
}
