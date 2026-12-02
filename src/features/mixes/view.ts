// Pure view logic for the Mixes screen (no react-native / expo imports; covered by view.test.ts).

import type { GradientKey, MixMode, MixOptions, MixPreset, MixResult, MixTrack } from '@/mixes';
import { MIX_MESSAGES, MIX_REASONS } from '@/mixes/engine';

import { HISTORY_MODES, MODE_LABELS, describeOptions } from './tune';

/**
 * Brand-gradient pairs per preset colour key (mixes have no artwork of their own). Values match
 * Home's MixCard so a preset looks the same on Home and on the Mixes screen.
 */
export const MIX_TILE_GRADIENTS: Readonly<Record<GradientKey, readonly [string, string]>> = Object.freeze({
  pink: ['#E35FDF', '#5B2C6E'] as const,
  violet: ['#8D35E5', '#2B1A4F'] as const,
  blue: ['#3F5EFB', '#1D2150'] as const,
  sunset: ['#D83FE4', '#C0563F'] as const,
  mint: ['#2F9E8F', '#2B3370'] as const,
});

export function gradientFor(key: GradientKey): readonly [string, string] {
  return MIX_TILE_GRADIENTS[key] ?? MIX_TILE_GRADIENTS.pink;
}

export interface PresetSection {
  key: 'core' | 'decade' | 'genre';
  title: string;
  presets: MixPreset[];
}

const SECTION_TITLES: Record<PresetSection['key'], string> = {
  core: 'Made for you',
  decade: 'By decade',
  genre: 'By genre',
};

/** Groups presets in display order; empty groups are dropped. */
export function presetSections(presets: readonly MixPreset[]): PresetSection[] {
  const out: PresetSection[] = [];
  for (const key of ['core', 'decade', 'genre'] as const) {
    const list = presets.filter((p) => p.group === key);
    if (list.length) out.push({ key, title: SECTION_TITLES[key], presets: list });
  }
  return out;
}

/** A personal preset is shown but locked when Personalized mixes is off (honest copy on tap). */
export function presetLocked(preset: MixPreset, personalized: boolean): boolean {
  return preset.personal && !personalized;
}

export function presetLockMessage(preset: MixPreset, personalized: boolean): string | null {
  return presetLocked(preset, personalized) ? MIX_MESSAGES.learningOff : null;
}

/** Mode chips that are unavailable (history-defined) when learning is off. */
export function modeDisabled(mode: MixMode, personalized: boolean): boolean {
  return !personalized && HISTORY_MODES.has(mode);
}

export interface PreviewRow {
  /** Unique per row (a mix never repeats a song, but keep the index for safety). */
  key: string;
  trackId: string;
  title: string;
  artist: string;
  reason: string;
  /** Compact pill text for `reason` (the full reason stays the spoken label). */
  pill: string;
  /** "82% match" for Similar; null otherwise. */
  match: string | null;
}

export const PREVIEW_ROWS = 6;

/** Pill copy for the engine's longer reasons; same facts, fewer words (the pill fits ~20 characters). */
const SHORT_REASONS: Readonly<Record<string, string>> = {
  [MIX_REASONS.unplayed]: 'Not in your history',
  [MIX_REASONS.historyArtists]: 'Artist you play',
  [MIX_REASONS.historyGenres]: 'Genre you play',
  [MIX_REASONS.previouslyCompleted]: 'Played to the end',
};

export function shortReason(reason: string): string {
  return SHORT_REASONS[reason] ?? reason;
}

/** First `n` rows of a prepared result with the engine's reasons (b.8: six preview rows). */
export function previewRows(result: Pick<MixResult, 'tracks' | 'preview'> | null, n: number = PREVIEW_ROWS): PreviewRow[] {
  if (!result) return [];
  const reasons = new Map<string, { reason: string; similarity?: number }>();
  for (const p of result.preview) if (!reasons.has(p.trackId)) reasons.set(p.trackId, p);
  const rows: PreviewRow[] = [];
  for (let i = 0; i < result.tracks.length && rows.length < n; i++) {
    const t = result.tracks[i];
    const r = reasons.get(t.id);
    rows.push({
      key: `${i}:${t.id}`,
      trackId: t.id,
      title: t.title,
      artist: t.artist || t.albumArtist,
      reason: r?.reason ?? '',
      pill: shortReason(r?.reason ?? ''),
      match: r?.similarity != null && Number.isFinite(r.similarity) ? `${Math.round(r.similarity)}% match` : null,
    });
  }
  return rows;
}

/** "50 songs · 1,240 match" style summary for the preview header. */
export function previewSummary(result: Pick<MixResult, 'tracks' | 'eligibleCount'> | null): string | null {
  if (!result || result.tracks.length === 0) return null;
  const n = result.tracks.length;
  const songs = n === 1 ? '1 song' : `${n.toLocaleString('en-US')} songs`;
  const eligible = result.eligibleCount;
  if (eligible > n) return `${songs} · ${eligible.toLocaleString('en-US')} match`;
  return songs;
}

/** b.9: the seed row reads "Like {seed.title}". */
export function seedLabel(seed: Pick<MixTrack, 'title'> | null | undefined): string | null {
  return seed && seed.title ? `Like ${seed.title}` : null;
}

/** Title used for the player context and the default playlist name of a tuned mix. */
export function tunedMixTitle(o: MixOptions, seed: Pick<MixTrack, 'title'> | null | undefined): string {
  if (o.mode === 'similar') return seed?.title ? `Mix like ${seed.title}` : 'Similar mix';
  if (o.genre) return `${o.genre} ${MODE_LABELS[o.mode].toLowerCase()} mix`;
  if (o.fromYear != null && o.toYear != null && o.toYear - o.fromYear === 9 && o.fromYear % 10 === 0) {
    return `${o.fromYear}s ${MODE_LABELS[o.mode].toLowerCase()} mix`;
  }
  return `${MODE_LABELS[o.mode]} mix`;
}

/** Stable id for the player context of a tuned mix (no metadata invented, only the options). */
export function tunedMixId(o: MixOptions): string {
  return `tuned:${describeOptions(o)}${o.seedTrackId ? `:${o.seedTrackId}` : ''}`;
}

export function varietyLabels(mode: MixMode): readonly [string, string] {
  return mode === 'similar' ? ['Close', 'Wide'] : ['Familiar', 'Explore'];
}

/** Variety fader: x position (0..width) to a value snapped to `step` within 0..100. */
export function varietyFromX(x: number, width: number, step = 5): number {
  'worklet';
  if (!(width > 0)) return 0;
  const raw = (Math.max(0, Math.min(width, x)) / width) * 100;
  const snapped = Math.round(raw / step) * step;
  return Math.max(0, Math.min(100, snapped));
}

export interface YearBounds {
  min: number;
  max: number;
}

/** Catalog year span (known years only), or null when no song has a year. */
export function yearBounds(tracks: readonly Pick<MixTrack, 'year'>[]): YearBounds | null {
  let min = Infinity;
  let max = -Infinity;
  for (const t of tracks) {
    const y = t.year;
    if (!(y >= 1900 && y < 2100)) continue;
    if (y < min) min = y;
    if (y > max) max = y;
  }
  return min === Infinity ? null : { min, max };
}

/** Steps one bound of a year range, keeping from ≤ until and within the catalog span. */
export function stepYear(
  o: Pick<MixOptions, 'fromYear' | 'toYear'>,
  which: 'from' | 'to',
  delta: number,
  bounds: YearBounds,
): { from: number; to: number } {
  let from = o.fromYear ?? bounds.min;
  let to = o.toYear ?? bounds.max;
  if (which === 'from') from = Math.max(bounds.min, Math.min(to, from + delta));
  else to = Math.min(bounds.max, Math.max(from, to + delta));
  return { from, to };
}

/** Label for the active year filter, or null when unbounded. */
export function yearRangeLabel(o: Pick<MixOptions, 'fromYear' | 'toYear'>): string | null {
  const { fromYear: a, toYear: b } = o;
  if (a == null && b == null) return null;
  if (a != null && b != null && b - a === 9 && a % 10 === 0) return `${a}s`;
  if (a != null && b != null) return a === b ? `${a}` : `${a}–${b}`;
  if (a != null) return `From ${a}`;
  return `Until ${b}`;
}
