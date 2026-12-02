// Pure "Tune mix" panel state (prior-art b.8/b.9/b.12). Every change bumps `version` so an
// older asynchronous generation can never revive a stale result.

import type { MixMode, MixOptions, MixResult, MixTrack, PlayedFilter } from '@/mixes/types';
import { MIX_MESSAGES } from '@/mixes/engine';
import { DEFAULT_MIX_OPTIONS, MIX_LENGTH_CHOICES } from '@/mixes/types';

export interface TuneState {
  options: MixOptions;
  /** Increments on every option change. */
  version: number;
  moreOptions: boolean;
}

export const MODE_LABELS: Record<MixMode, string> = {
  discovery: 'Discovery',
  similar: 'Similar',
  random: 'Random',
  unplayed: 'Unplayed',
  rediscover: 'Rediscover',
  favorites: 'Favorites',
};

export const MODE_ORDER: MixMode[] = ['discovery', 'similar', 'random', 'unplayed', 'rediscover', 'favorites'];

export const PLAYED_LABELS: Record<PlayedFilter, string> = { all: 'Any song', unplayed: 'Unplayed', played: 'Played' };

export const HISTORY_MODES: ReadonlySet<MixMode> = new Set<MixMode>(['unplayed', 'rediscover']);

export function initialTune(seedTrackId?: string | null): TuneState {
  const options: MixOptions = { ...DEFAULT_MIX_OPTIONS };
  if (seedTrackId) {
    options.mode = 'similar';
    options.seedTrackId = seedTrackId;
  }
  // "Mix from this song" opens the tuner expanded (b.9).
  return { options, version: 0, moreOptions: false };
}

function bump(s: TuneState, options: MixOptions): TuneState {
  return { ...s, options, version: s.version + 1 };
}

/**
 * Mode switch resets filters that would contradict the new mode (b.12: a Played filter that
 * survived a switch to Unplayed/Rediscover produced an always-empty result).
 */
export function setMode(s: TuneState, mode: MixMode): TuneState {
  if (s.options.mode === mode) return s;
  const o: MixOptions = { ...s.options, mode };
  if (HISTORY_MODES.has(mode)) o.played = 'all';
  if (mode !== 'similar') delete o.seedTrackId;
  else if (s.options.seedTrackId) o.seedTrackId = s.options.seedTrackId;
  return bump(s, o);
}

export function setSeed(s: TuneState, seedTrackId: string | null): TuneState {
  const o: MixOptions = { ...s.options, mode: 'similar' };
  if (seedTrackId) o.seedTrackId = seedTrackId;
  else delete o.seedTrackId;
  return bump(s, o);
}

export function setLength(s: TuneState, limit: number): TuneState {
  if (!(MIX_LENGTH_CHOICES as readonly number[]).includes(limit) || s.options.limit === limit) return s;
  return bump(s, { ...s.options, limit });
}

export function setGenre(s: TuneState, genre: string | null): TuneState {
  const o = { ...s.options };
  if (genre) o.genre = genre;
  else delete o.genre;
  if (o.genre === s.options.genre) return s;
  return bump(s, o);
}

/** Decade shortcut: [1990, 1999]. `null` clears both bounds. */
export function setYearRange(s: TuneState, from: number | null, to: number | null): TuneState {
  const o = { ...s.options };
  let lo = from;
  let hi = to;
  if (lo != null && hi != null && lo > hi) [lo, hi] = [hi, lo];
  if (lo != null) o.fromYear = lo;
  else delete o.fromYear;
  if (hi != null) o.toYear = hi;
  else delete o.toYear;
  if (o.fromYear === s.options.fromYear && o.toYear === s.options.toYear) return s;
  return bump(s, o);
}

export function setVariety(s: TuneState, variety: number): TuneState {
  const v = Math.max(0, Math.min(100, Math.round(variety)));
  if (v === s.options.variety) return s;
  return bump(s, { ...s.options, variety: v });
}

export function setAvoidRecent(s: TuneState, on: boolean): TuneState {
  if (s.options.avoidRecent === on) return s;
  return bump(s, { ...s.options, avoidRecent: on });
}

export function setPlayed(s: TuneState, played: PlayedFilter): TuneState {
  if (s.options.played === played) return s;
  // A Played filter is meaningless in a history-defined mode; switch back to Discovery instead.
  const o: MixOptions = { ...s.options, played };
  if (played !== 'all' && HISTORY_MODES.has(o.mode)) o.mode = 'discovery';
  return bump(s, o);
}

export function clearFilters(s: TuneState): TuneState {
  const o: MixOptions = {
    ...s.options,
    variety: DEFAULT_MIX_OPTIONS.variety,
    avoidRecent: DEFAULT_MIX_OPTIONS.avoidRecent,
    played: 'all',
  };
  delete o.genre;
  delete o.fromYear;
  delete o.toYear;
  delete o.language;
  delete o.musicType;
  delete o.sourceId;
  return bump(s, o);
}

/** Learning-off rules (b.2): history modes and Played filter are disabled. */
export function applyPersonalization(s: TuneState, personalized: boolean): TuneState {
  if (personalized) return s;
  const needsReset = HISTORY_MODES.has(s.options.mode) || s.options.played !== 'all';
  if (!needsReset) return s;
  return bump(s, { ...s.options, mode: HISTORY_MODES.has(s.options.mode) ? 'discovery' : s.options.mode, played: 'all' });
}

export function activeFilterCount(o: MixOptions): number {
  let n = 0;
  if (o.genre) n++;
  if (o.fromYear != null || o.toYear != null) n++;
  if (o.played !== 'all') n++;
  if (!o.avoidRecent) n++;
  if (o.variety !== DEFAULT_MIX_OPTIONS.variety) n++;
  return n;
}

export interface Facet {
  value: string;
  count: number;
}

/** Genres present in the catalog, most common first (ties alphabetical). */
export function genreFacets(tracks: readonly MixTrack[], limit = 40): Facet[] {
  const counts = new Map<string, { label: string; count: number }>();
  for (const t of tracks) {
    const seen = new Set<string>();
    for (const g of t.genres) {
      const label = g.trim();
      if (!label) continue;
      const key = label.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const c = counts.get(key);
      if (c) c.count++;
      else counts.set(key, { label, count: 1 });
    }
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, limit)
    .map((c) => ({ value: c.label, count: c.count }));
}

export interface DecadeFacet {
  decade: number;
  label: string;
  count: number;
}

export function decadeFacets(tracks: readonly MixTrack[]): DecadeFacet[] {
  const counts = new Map<number, number>();
  for (const t of tracks) {
    if (!(t.year > 0)) continue;
    const d = Math.floor(t.year / 10) * 10;
    counts.set(d, (counts.get(d) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([decade, count]) => ({ decade, label: `${decade}s`, count }));
}

/** Message for an empty or blocked mix (b.10 exact strings). Returns null when the result is usable. */
export function mixMessage(
  o: MixOptions,
  result: Pick<MixResult, 'tracks'> | null,
  ctx: { personalized: boolean; catalogSize: number; error?: boolean },
): string | null {
  if (ctx.error) return MIX_MESSAGES.error;
  if (ctx.catalogSize === 0) return MIX_MESSAGES.emptyLibrary;
  if (!ctx.personalized && (HISTORY_MODES.has(o.mode) || o.played !== 'all')) return MIX_MESSAGES.learningOffHint;
  if (o.mode === 'similar' && !o.seedTrackId) return MIX_MESSAGES.noSeed;
  if (!result) return null;
  if (result.tracks.length > 0) return null;
  if (o.mode === 'rediscover') return MIX_MESSAGES.emptyRediscover;
  if (o.mode === 'favorites') return MIX_MESSAGES.emptyFavorites;
  return MIX_MESSAGES.emptyOther;
}

/** Short description of the tuned mix, e.g. "Discovery · 50 songs · Rock · 1990s". */
export function describeOptions(o: MixOptions): string {
  const parts: string[] = [MODE_LABELS[o.mode], `${o.limit} songs`];
  if (o.genre) parts.push(o.genre);
  if (o.fromYear != null && o.toYear != null && o.toYear - o.fromYear === 9 && o.fromYear % 10 === 0) parts.push(`${o.fromYear}s`);
  else if (o.fromYear != null || o.toYear != null) parts.push(`${o.fromYear ?? '…'}–${o.toYear ?? '…'}`);
  if (o.played !== 'all') parts.push(PLAYED_LABELS[o.played]);
  return parts.join(' · ');
}

/** Stable equality for "Play/Save use the prepared result only when options are unchanged" (b.12). */
export function sameOptions(a: MixOptions, b: MixOptions): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof MixOptions)[]);
  for (const k of keys) if (a[k] !== b[k]) return false;
  return true;
}

/**
 * Applies a TuneState transition to bare options (the MixSession owns options + versioning).
 * Returns the same object when the transition changed nothing, so callers can skip a reset.
 */
export function tuneOptions(options: MixOptions, change: (s: TuneState) => TuneState): MixOptions {
  const before: TuneState = { options, version: 0, moreOptions: false };
  const after = change(before);
  return after === before || sameOptions(after.options, options) ? options : after.options;
}
