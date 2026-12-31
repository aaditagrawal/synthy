// Mix engine (prior-art b.4–b.8, b.10). Ported from Side A `DiscoveryEngine.kt`.
// Every generated queue holds unique recordings, is bounded (≤ 200) and loads with shuffle off.

import {
  age,
  clamp,
  emptyListening,
  lang,
  meanAffinity,
  norm,
  profiledCatalog,
  serverPlayEvents,
  sharedSignal,
  sharesArtist,
  sharesGenre,
  sharesLanguage,
  similarity,
  TASTE_ENDINGS,
  uniqueById,
  uniqueProfiles,
  type Listening,
  type Profile,
  type ProfiledCatalog,
} from './profile';
import { defaultRng, seededRng, type Rng } from './rng';
import { DiverseWeightedSampler, SubsetGroups, type LabelGroups } from './sampler';
import { sampleUniform } from './shuffle';
import { compareMixTracks } from './ordering';
import {
  DAY,
  HOUR,
  MAX_MIX_LENGTH,
  SOURCE_SERVER,
  mixOptions,
  type ListenEvent,
  type MixMode,
  type MixOptions,
  type MixPreviewItem,
  type MixResult,
  type MixTrack,
} from './types';

/** Exact copy from prior-art b.10 (plus b.2's settings hint). */
export const MIX_MESSAGES = Object.freeze({
  noSeed: 'Choose a song to start from.',
  emptyRediscover: 'No older listens match. Try another mix.',
  emptyFavorites: 'No favorites match these filters.',
  emptyOther: 'No songs match. Try widening the filters.',
  error: 'This mix could not be made. Try again.',
  saveBeforePreview: 'Preview a mix before saving it.',
  learningOff: 'Turn on Learn from listening to use history-based mixes.',
  learningOffHint: 'Turn on Personalized mixes in Settings to use Unplayed and Rediscover.',
  demoLibrary: 'Connect your music to make a mix.',
  emptyOnRepeat: 'Songs you finish often in the last 30 days will appear here.',
  emptyLibrary: 'Your library is empty. Sync your server to make a mix.',
});

export const MIX_REASONS = Object.freeze({
  random: 'Random pick',
  unplayed: 'Not in saved listening history',
  favorite: 'Favorite',
  sharedArtist: 'Shared artist',
  sharedGenre: 'Shared genre',
  sharedLanguage: 'Shared language',
  sameAlbum: 'Same album',
  sharedMetadata: 'Shared metadata',
  previouslyCompleted: 'Previously completed',
  historyArtists: 'Artists from your history',
  historyGenres: 'Genres from your history',
  moreVariety: 'More variety',
  libraryVariety: 'Library variety',
  lastPlayed: (days: number) => `Last played ${days} days ago`,
  completedRecently: (times: number) =>
    times === 1 ? 'Completed once in the last 30 days' : `Completed ${times} times in the last 30 days`,
});

const HISTORY_MODES: ReadonlySet<MixMode> = new Set(['unplayed', 'rediscover']);

function result(tracks: MixTrack[], eligibleCount: number, preview: MixPreviewItem[]): MixResult {
  return { tracks, songIds: tracks.map((t) => t.id), eligibleCount, preview };
}

export const emptyMixResult = (eligibleCount = 0): MixResult => result([], eligibleCount, []);

const blank = (v: string | undefined): boolean => v === undefined || v.trim() === '';

const yearOk = (o: MixOptions) => (t: MixTrack): boolean =>
  !(o.fromYear != null && (t.year <= 0 || t.year < o.fromYear)) && !(o.toYear != null && (t.year <= 0 || t.year > o.toYear));

const sourceOk = (source: string | undefined) => (t: MixTrack): boolean =>
  source === undefined || (t.sources ?? [SOURCE_SERVER]).includes(source);

export type HardFilters = Partial<Pick<MixOptions, 'genre' | 'language' | 'musicType' | 'sourceId' | 'fromYear' | 'toYear'>>;

/** Tag, year and source constraints as one predicate. These are never relaxed to reach a count. */
export function hardFilter(f: HardFilters): (p: Profile) => boolean {
  const genre = blank(f.genre) ? null : norm(f.genre!);
  const language = blank(f.language) ? null : lang(f.language!);
  const type = blank(f.musicType) ? null : norm(f.musicType!);
  const years = yearOk(f as MixOptions);
  const fits = sourceOk(blank(f.sourceId) ? undefined : f.sourceId);
  return (p) =>
    (genre === null || p.genres.has(genre)) &&
    (language === null || p.languages.has(language)) &&
    (type === null || p.types.has(type)) &&
    years(p.track) &&
    fits(p.track);
}

/**
 * The single entry point for every generated mix. `history` must be empty when learning is off.
 * Hard filters are never relaxed: a short or empty result is valid.
 */
export function mix(
  tracks: readonly MixTrack[],
  history: readonly ListenEvent[],
  options: Partial<MixOptions> & Pick<MixOptions, 'mode'>,
  rng: Rng = defaultRng(),
  now: number = Date.now(),
  /** Additional hard eligibility; seed/history resolve from the full scoped catalog first. */
  eligible?: (track: MixTrack) => boolean,
): MixResult {
  const o = mixOptions(options);
  const source = blank(o.sourceId) ? undefined : o.sourceId;
  // Fast path: pure Random with no tag/history filters → no profiles, no history read.
  if (o.mode === 'random' && o.played === 'all' && blank(o.genre) && blank(o.language) && blank(o.musicType)) {
    const ok = yearOk(o);
    const fits = sourceOk(source);
    const cands = uniqueById(tracks).filter((t) => ok(t) && fits(t) && (!eligible || eligible(t)));
    const cap = clamp(Math.floor(o.limit), 0, MAX_MIX_LENGTH);
    const sel = o.sort && o.sort !== 'mix'
      ? cands.sort(compareMixTracks(o.sort, o.order)).slice(0, cap)
      : cap <= 0 ? [] : sampleUniform(cands, cap, rng);
    return result(sel, cands.length, sel.map((t) => ({ trackId: t.id, reason: MIX_REASONS.random })));
  }
  const catalog = profiledCatalog(tracks);
  const { profiles, byId } = catalog;
  let seed: Profile | undefined;
  if (o.mode === 'similar') {
    // The seed resolves before source filtering, from the whole catalog.
    seed = o.seedTrackId ? byId.get(o.seedTrackId) : undefined;
    if (!seed) return emptyMixResult();
  }
  const L = o.mode === 'random' && o.played === 'all' ? emptyListening() : catalog.listening(history, now);
  const passes = hardFilter(o);
  const cands: Profile[] = [];
  const positions: number[] = [];
  for (let position = 0; position < profiles.length; position++) {
    const p = profiles[position];
    if (eligible && !eligible(p.track)) continue;
    const heardAt = L.heard.get(p.track.id);
    const heard = heardAt !== undefined;
    if (o.played === 'unplayed' && heard) continue;
    if (o.played === 'played' && !heard) continue;
    if (o.mode === 'unplayed' && heard) continue;
    if (o.mode === 'favorites' && !p.track.starred) continue;
    if (o.mode === 'rediscover' && (!heard || age(now, heardAt) <= 7 * DAY)) continue;
    if (seed && (p.track.id === seed.track.id || !sharedSignal(p, seed))) continue;
    if (!passes(p)) continue;
    cands.push(p);
    positions.push(position);
  }
  const limit = clamp(Math.floor(o.limit), 0, MAX_MIX_LENGTH);
  if (limit === 0 || cands.length === 0) return emptyMixResult(cands.length);
  const ordered = o.sort && o.sort !== 'mix' ? compareMixTracks(o.sort, o.order) : null;
  const sel = ordered
    ? cands.sort((a, b) => ordered(a.track, b.track)).slice(0, limit)
    : o.mode === 'random' ? sampleUniform(cands, limit, rng) : weighted(cands, L, o, seed, now, limit, rng, subsetGroups(catalog, positions));
  return result(
    sel.map((p) => p.track),
    cands.length,
    sel.map((p) => ({
      trackId: p.track.id,
      similarity: seed ? Math.round(clamp(similarity(p, seed) * 100, 0, 100)) : undefined,
      reason: reason(p, L, o.mode, seed, now),
    })),
  );
}

/** Spacing groups for `catalog.profiles[positions[i]]` (candidate i), looked up lazily from the catalog's groups. */
function subsetGroups(catalog: ProfiledCatalog, positions: readonly number[]): { artists: LabelGroups; albums: LabelGroups } {
  const local = new Int32Array(catalog.profiles.length).fill(-1);
  for (let i = 0; i < positions.length; i++) local[positions[i]] = i;
  const all = catalog.groups();
  return { artists: new SubsetGroups(all.artists, local), albums: new SubsetGroups(all.albums, local) };
}

/** b.6 weights, then b.7 diverse draw. Exported for radio fills. */
export function weighted(
  items: readonly Profile[],
  L: Listening,
  o: MixOptions,
  seed: Profile | undefined,
  now: number,
  limit: number,
  rng: Rng,
  /** Spacing groups matching `items` (see `DiverseWeightedSampler`); built from the items when omitted. */
  groups?: { artists: LabelGroups; albums: LabelGroups },
): Profile[] {
  const v = clamp(o.variety, 0, 100) / 100;
  const n = items.length;
  let match: Float64Array | null = null;
  let best = 0;
  if (seed) {
    match = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      match[i] = similarity(items[i], seed);
      if (match[i] > best) best = match[i];
    }
  }
  const focusThreshold = best * 0.7; // "strong" = ≥ 70% of the best match
  const damp = 1 - v * 0.65;
  const weights = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const p = items[i];
    const t = L.taste.get(p.track.id);
    const preference = (1 + Math.log1p(t?.completions ?? 0) * 0.8 + (p.track.starred ? 1.5 : 0)) / (1 + (t?.skips ?? 0) * 1.2);
    const affinity =
      meanAffinity(p.artists, L.artists) * 0.08 +
      meanAffinity(p.genres, L.genres) * 0.05 +
      meanAffinity(p.languages, L.languages) * 0.03 +
      meanAffinity(p.types, L.types) * 0.02;
    const exploration = o.mode === 'discovery' && !t ? 1 + v * 2 : 1; // never-taught songs get a boost
    const recent = o.avoidRecent && t?.lastPlayedAt != null ? 0.25 + 0.75 * clamp(age(now, t.lastPlayedAt) / HOUR, 0, 1) : 1;
    const relation = match ? 0.02 + (1 - v) * match[i] ** 2 * 16 + v * (0.8 + match[i] * 1.2) : 1;
    weights[i] = clamp(preference ** damp * Math.exp(affinity * damp) * exploration * recent * relation, 1e-6, 1e4);
  }
  let focused: Uint8Array | undefined;
  if (match) {
    focused = new Uint8Array(n);
    for (let i = 0; i < n; i++) focused[i] = match[i] >= focusThreshold ? 1 : 0;
  }
  const sampler = new DiverseWeightedSampler(
    weights,
    items.map((p) => p.artist),
    items.map((p) => p.album),
    focused,
    undefined,
    groups,
  );
  const count = Math.min(limit, n);
  const out = new Array<Profile>(count);
  for (let k = 0; k < count; k++) out[k] = items[sampler.draw(rng, v)];
  return out;
}

function reason(p: Profile, L: Listening, mode: MixMode, seed: Profile | undefined, now: number): string {
  switch (mode) {
    case 'random':
      return MIX_REASONS.random;
    case 'unplayed':
      return MIX_REASONS.unplayed;
    case 'rediscover':
      return MIX_REASONS.lastPlayed(Math.floor(age(now, L.heard.get(p.track.id) ?? now) / DAY));
    case 'favorites':
      return MIX_REASONS.favorite;
    case 'similar':
      if (!seed) return MIX_REASONS.sharedMetadata;
      if (sharesArtist(p, seed)) return MIX_REASONS.sharedArtist;
      if (sharesGenre(p, seed)) return MIX_REASONS.sharedGenre;
      if (sharesLanguage(p, seed)) return MIX_REASONS.sharedLanguage;
      if (p.album !== '' && p.album === seed.album) return MIX_REASONS.sameAlbum;
      return MIX_REASONS.sharedMetadata;
    case 'discovery': {
      if (p.track.starred) return MIX_REASONS.favorite;
      if (!L.heard.has(p.track.id)) return MIX_REASONS.unplayed;
      const t = L.taste.get(p.track.id);
      if ((t?.completions ?? 0) > (t?.skips ?? 0)) return MIX_REASONS.previouslyCompleted;
      if (meanAffinity(p.artists, L.artists) > 0.1) return MIX_REASONS.historyArtists;
      if (meanAffinity(p.genres, L.genres) > 0.1) return MIX_REASONS.historyGenres;
      return MIX_REASONS.moreVariety;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Orchestration helpers (Side A AppViewModel.ConfigureMix / buildMix semantics).

export interface MixContext {
  /** Settings → Personalized mixes ("Learn from listening"). */
  learnFromHistory: boolean;
  /** Demo server library: mixes are refused with an honest message. */
  demo?: boolean;
  /**
   * Treat the server's last-played times as heard-only evidence (never taste). Default true:
   * Navidrome sees plays from every client, so Unplayed/Rediscover stay honest on a fresh install.
   */
  includeServerPlays?: boolean;
}

export interface MixOutcome {
  result: MixResult;
  /** Honest empty/blocked state copy; null when the result has tracks. */
  message: string | null;
}

/**
 * Resets hidden filters that would contradict the mode (b.12): with learning off, or for
 * Unplayed/Rediscover, the Played filter returns to "all".
 */
export function sanitizeOptions(options: Partial<MixOptions> & Pick<MixOptions, 'mode'>, learnFromHistory: boolean): MixOptions {
  const o = mixOptions(options);
  if (!learnFromHistory || HISTORY_MODES.has(o.mode)) o.played = 'all';
  if (o.mode !== 'similar') delete o.seedTrackId;
  o.limit = clamp(Math.floor(o.limit), 0, MAX_MIX_LENGTH);
  o.variety = clamp(Math.round(o.variety), 0, 100);
  return o;
}

/**
 * Per-catalog derived inputs, memoized by array identity so repeated mixes pass the same evidence
 * array (and so reuse the catalog's listening model). Inputs are treated as immutable.
 */
interface CatalogInputs {
  length: number;
  server: readonly ListenEvent[] | null;
  merged: WeakMap<readonly ListenEvent[], readonly ListenEvent[]>;
  daily: { ordered: readonly MixTrack[]; server: readonly ListenEvent[] } | null;
  dailyEvidence: WeakMap<readonly ListenEvent[], { start: number; server: boolean; evidence: readonly ListenEvent[] }>;
}
const catalogInputs = new WeakMap<readonly MixTrack[], CatalogInputs>();

function inputsFor(tracks: readonly MixTrack[]): CatalogInputs {
  let c = catalogInputs.get(tracks);
  if (!c || c.length !== tracks.length) {
    c = { length: tracks.length, server: null, merged: new WeakMap(), daily: null, dailyEvidence: new WeakMap() };
    catalogInputs.set(tracks, c);
  }
  return c;
}

/** Evidence passed to `mix`: local history plus (optionally) server last-played times. */
export function historyFor(tracks: readonly MixTrack[], history: readonly ListenEvent[], ctx: MixContext): readonly ListenEvent[] {
  if (!ctx.learnFromHistory) return [];
  if (ctx.includeServerPlays === false) return history;
  const c = inputsFor(tracks);
  const server = (c.server ??= serverPlayEvents(tracks));
  if (server.length === 0) return history;
  let merged = c.merged.get(history);
  if (!merged) {
    merged = [...server, ...history];
    c.merged.set(history, merged);
  }
  return merged;
}

export function emptyMessage(o: MixOptions): string {
  if (o.mode === 'similar' && !o.seedTrackId) return MIX_MESSAGES.noSeed;
  if (o.mode === 'rediscover') return MIX_MESSAGES.emptyRediscover;
  if (o.mode === 'favorites') return MIX_MESSAGES.emptyFavorites;
  return MIX_MESSAGES.emptyOther;
}

/** One call for screens: guards, mix, honest empty message, learning-off reasons. */
export function runMix(
  tracks: readonly MixTrack[],
  history: readonly ListenEvent[],
  options: Partial<MixOptions> & Pick<MixOptions, 'mode'>,
  ctx: MixContext,
  rng: Rng = defaultRng(),
  now: number = Date.now(),
  eligible?: (track: MixTrack) => boolean,
): MixOutcome {
  const o = mixOptions(options);
  if (ctx.demo) return { result: emptyMixResult(), message: MIX_MESSAGES.demoLibrary };
  if (!ctx.learnFromHistory && (HISTORY_MODES.has(o.mode) || o.played !== 'all')) {
    return { result: emptyMixResult(), message: MIX_MESSAGES.learningOff };
  }
  const res = mix(tracks, historyFor(tracks, history, ctx), o, rng, now, eligible);
  if (!ctx.learnFromHistory && o.mode === 'discovery') {
    const starred = new Set(res.tracks.filter((t) => t.starred).map((t) => t.id));
    res.preview = res.preview.map((p) => ({ ...p, reason: starred.has(p.trackId) ? MIX_REASONS.favorite : MIX_REASONS.libraryVariety }));
  }
  return { result: res, message: res.tracks.length === 0 ? emptyMessage(o) : null };
}

// ---------------------------------------------------------------------------------------------
// Beatly presets beyond Side A's modes.

export interface OnRepeatOptions {
  limit?: number;
  days?: number;
}

/**
 * "On repeat": songs completed most often in the last `days` (default 30) of local history.
 * Eligibility is hard (≥ 1 completed, taste-teaching listen in the window); weights are the
 * completion counts, drawn through the diverse sampler so artists stay spaced.
 */
export function onRepeatMix(
  tracks: readonly MixTrack[],
  history: readonly ListenEvent[],
  opts: OnRepeatOptions = {},
  rng: Rng = defaultRng(),
  now: number = Date.now(),
): MixResult {
  const days = opts.days ?? 30;
  const limit = clamp(Math.floor(opts.limit ?? 50), 0, MAX_MIX_LENGTH);
  const since = now - days * DAY;
  const counts = new Map<string, number>();
  for (const e of history) {
    if (!e.completed || e.skipped || e.playedAt < since || e.playedAt > now) continue;
    if (!(e.endReason === '' || TASTE_ENDINGS.has(e.endReason))) continue;
    counts.set(e.trackId, (counts.get(e.trackId) ?? 0) + 1);
  }
  const items = uniqueById(tracks).filter((t) => counts.has(t.id));
  if (limit === 0 || items.length === 0) return emptyMixResult(items.length);
  // Keep the most-completed songs, then order them with spacing.
  items.sort((a, b) => counts.get(b.id)! - counts.get(a.id)!);
  const top = items.slice(0, limit);
  const profiles = uniqueProfiles(top);
  const sampler = new DiverseWeightedSampler(
    top.map((t) => counts.get(t.id)!),
    profiles.map((p) => p.artist),
    profiles.map((p) => p.album),
  );
  const sel = top.map(() => top[sampler.draw(rng, 1)]);
  return result(sel, items.length, sel.map((t) => ({ trackId: t.id, reason: MIX_REASONS.completedRecently(counts.get(t.id)!) })));
}

/** Local calendar day "YYYY-MM-DD" and its start (epoch ms) for the device time zone. */
export function localDay(now: number = Date.now()): { key: string; start: number } {
  const d = new Date(now);
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { key, start };
}

export interface DailyMixtapeOptions {
  accountId: string;
  limit?: number;
  now?: number;
}

/**
 * "Daily mixtape" for Home: a Discovery mix seeded by account + local day, computed as of the
 * start of the day (history before midnight, catalog in id order), so it is stable all day for an
 * unchanged catalog. Callers that need it frozen across syncs should persist `songIds` by `dayKey`.
 */
export function dailyMixtape(
  tracks: readonly MixTrack[],
  history: readonly ListenEvent[],
  ctx: MixContext,
  opts: DailyMixtapeOptions,
): MixOutcome & { dayKey: string } {
  const { key, start } = localDay(opts.now ?? Date.now());
  const c = inputsFor(tracks);
  if (!c.daily) {
    const ordered = uniqueById(tracks).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    c.daily = { ordered, server: serverPlayEvents(ordered) };
  }
  const { ordered } = c.daily;
  let evidence: readonly ListenEvent[] = [];
  if (ctx.learnFromHistory) {
    const server = ctx.includeServerPlays !== false;
    const hit = c.dailyEvidence.get(history);
    if (hit && hit.start === start && hit.server === server) evidence = hit.evidence;
    else {
      const before = history.filter((e) => e.playedAt < start);
      evidence = server ? [...c.daily.server.filter((e) => e.playedAt < start), ...before] : before;
      c.dailyEvidence.set(history, { start, server, evidence });
    }
  }
  const outcome = runMix(
    ordered,
    evidence,
    { mode: 'discovery', limit: opts.limit ?? 10 },
    { ...ctx, includeServerPlays: false },
    seededRng(`beatly-daily:${opts.accountId}:${key}`),
    start,
  );
  return { ...outcome, dayKey: key };
}
