// Mix presets for the Mixes screen and Home's "Mixes" row.
// Static presets plus decade and genre mixes generated from what the library actually contains.

import { dailyMixtape, MIX_MESSAGES, onRepeatMix, runMix, type MixContext, type MixOutcome } from './engine';
import { clean } from './profile';
import { defaultRng, hashString32, type Rng } from './rng';
import { mixtapeShuffle } from './shuffle';
import { QUICK_DISCOVERY_LENGTH, type ListenEvent, type MixOptions, type MixTrack } from './types';

export type GradientKey = 'pink' | 'violet' | 'blue' | 'sunset' | 'mint';
export const GRADIENT_KEYS: readonly GradientKey[] = ['pink', 'violet', 'blue', 'sunset', 'mint'];

export type PresetRecipe =
  | { kind: 'mixtape' }
  | { kind: 'mix'; options: Partial<MixOptions> & Pick<MixOptions, 'mode'> }
  | { kind: 'onRepeat'; days: number; limit: number }
  | { kind: 'daily'; limit: number };

export interface MixPreset {
  id: string;
  title: string;
  /** Honest one-line explanation of what the preset plays. */
  subtitle: string;
  gradient: GradientKey;
  group: 'core' | 'decade' | 'genre';
  recipe: PresetRecipe;
  /** Needs Personalized mixes (local listening history). */
  personal: boolean;
}

export const PRESET_LENGTH = 50;
/** A generated decade/genre preset needs at least this many songs. */
export const MIN_PRESET_TRACKS = 10;

export const PRESETS: readonly MixPreset[] = Object.freeze([
  {
    id: 'mixtape',
    title: 'Mixtape shuffle',
    subtitle: 'Your whole library in random order, with artists spaced apart.',
    gradient: 'pink',
    group: 'core',
    recipe: { kind: 'mixtape' },
    personal: false,
  },
  {
    id: 'daily',
    title: 'Daily mixtape',
    subtitle: '10 songs from your library, picked fresh each day.',
    gradient: 'violet',
    group: 'core',
    recipe: { kind: 'daily', limit: 10 },
    personal: false,
  },
  {
    id: 'discovery',
    title: 'Discovery mix',
    subtitle: 'Favorites and fresh finds from your library, with artists spaced apart.',
    gradient: 'blue',
    group: 'core',
    recipe: { kind: 'mix', options: { mode: 'discovery', limit: QUICK_DISCOVERY_LENGTH } },
    personal: false,
  },
  {
    id: 'on-repeat',
    title: 'On repeat',
    subtitle: 'The songs you finished most in the last 30 days.',
    gradient: 'sunset',
    group: 'core',
    recipe: { kind: 'onRepeat', days: 30, limit: PRESET_LENGTH },
    personal: true,
  },
  {
    id: 'rediscover',
    title: 'Rediscover',
    subtitle: 'Songs you last played more than a week ago.',
    gradient: 'mint',
    group: 'core',
    recipe: { kind: 'mix', options: { mode: 'rediscover', limit: PRESET_LENGTH } },
    personal: true,
  },
  {
    id: 'unplayed',
    title: 'Unplayed',
    subtitle: 'Songs with no plays on record yet.',
    gradient: 'violet',
    group: 'core',
    recipe: { kind: 'mix', options: { mode: 'unplayed', limit: PRESET_LENGTH } },
    personal: true,
  },
  {
    id: 'favorites',
    title: 'Favorites mix',
    subtitle: 'Your liked songs, with artists spaced apart.',
    gradient: 'pink',
    group: 'core',
    recipe: { kind: 'mix', options: { mode: 'favorites', limit: PRESET_LENGTH } },
    personal: false,
  },
] satisfies MixPreset[]);

const gradientFor = (id: string): GradientKey => GRADIENT_KEYS[hashString32(id) % GRADIENT_KEYS.length];

const MIN_YEAR = 1900;
const MAX_YEAR = 2100;

/** "2010s mix" etc. for decades with enough songs, newest first. */
export function decadePresets(tracks: readonly MixTrack[], opts: { max?: number; minTracks?: number } = {}): MixPreset[] {
  const min = opts.minTracks ?? MIN_PRESET_TRACKS;
  const counts = new Map<number, number>();
  const seen = new Set<string>();
  for (const t of tracks) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    if (!(t.year >= MIN_YEAR && t.year < MAX_YEAR)) continue;
    const decade = Math.floor(t.year / 10) * 10;
    counts.set(decade, (counts.get(decade) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, n]) => n >= min)
    .sort((a, b) => b[0] - a[0])
    .slice(0, opts.max ?? 8)
    .map(([decade]) => {
      const id = `decade-${decade}`;
      return {
        id,
        title: `${decade}s mix`,
        subtitle: `Songs released from ${decade} to ${decade + 9}.`,
        gradient: gradientFor(id),
        group: 'decade' as const,
        recipe: { kind: 'mix' as const, options: { mode: 'discovery' as const, fromYear: decade, toYear: decade + 9, limit: PRESET_LENGTH } },
        personal: false,
      };
    });
}

/** "{Genre} mix" for the library's top genres by song count (most common spelling wins). */
export function genrePresets(tracks: readonly MixTrack[], opts: { max?: number; minTracks?: number } = {}): MixPreset[] {
  const min = opts.minTracks ?? MIN_PRESET_TRACKS;
  const groups = new Map<string, { count: number; spellings: Map<string, number> }>();
  const seen = new Set<string>();
  for (const t of tracks) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    const keys = new Set<string>();
    for (const raw of t.genres) {
      const key = clean(raw);
      if (!key || keys.has(key)) continue;
      keys.add(key);
      let g = groups.get(key);
      if (!g) {
        g = { count: 0, spellings: new Map() };
        groups.set(key, g);
      }
      g.count++;
      const label = raw.trim();
      g.spellings.set(label, (g.spellings.get(label) ?? 0) + 1);
    }
  }
  return [...groups.entries()]
    .filter(([, g]) => g.count >= min)
    .sort((a, b) => b[1].count - a[1].count || (a[0] < b[0] ? -1 : 1))
    .slice(0, opts.max ?? 8)
    .map(([key, g]) => {
      const label = [...g.spellings.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0];
      const id = `genre-${key.replace(/ /g, '-')}`;
      return {
        id,
        title: `${label} mix`,
        subtitle: `Songs tagged ${label} in your library.`,
        gradient: gradientFor(id),
        group: 'genre' as const,
        recipe: { kind: 'mix' as const, options: { mode: 'discovery' as const, genre: label, limit: PRESET_LENGTH } },
        personal: false,
      };
    });
}

/** Static presets followed by generated decade and genre presets. */
export function buildPresets(
  tracks: readonly MixTrack[],
  opts: { includePersonal?: boolean; maxDecades?: number; maxGenres?: number } = {},
): MixPreset[] {
  const core = opts.includePersonal === false ? PRESETS.filter((p) => !p.personal) : [...PRESETS];
  return [...core, ...decadePresets(tracks, { max: opts.maxDecades }), ...genrePresets(tracks, { max: opts.maxGenres })];
}

export function findPreset(presets: readonly MixPreset[], id: string): MixPreset | undefined {
  return presets.find((p) => p.id === id);
}

export interface PresetInput {
  tracks: readonly MixTrack[];
  history: readonly ListenEvent[];
  ctx: MixContext;
  /** Required for the Daily mixtape seed. */
  accountId?: string;
  rng?: Rng;
  now?: number;
}

/** Runs a preset into an ordered result (load with shuffle off) plus honest empty-state copy. */
export function runPreset(preset: MixPreset, input: PresetInput): MixOutcome {
  const rng = input.rng ?? defaultRng();
  const now = input.now ?? Date.now();
  const { tracks, history, ctx } = input;
  if (ctx.demo) return runMix([], [], { mode: 'discovery' }, ctx);
  if (preset.personal && !ctx.learnFromHistory) {
    return { result: { tracks: [], songIds: [], eligibleCount: 0, preview: [] }, message: MIX_MESSAGES.learningOff };
  }
  const r = preset.recipe;
  switch (r.kind) {
    case 'mixtape': {
      const order = mixtapeShuffle(tracks, rng);
      return {
        result: { tracks: order, songIds: order.map((t) => t.id), eligibleCount: order.length, preview: order.map((t) => ({ trackId: t.id, reason: 'Random pick' })) },
        message: order.length === 0 ? MIX_MESSAGES.emptyLibrary : null,
      };
    }
    case 'mix':
      return runMix(tracks, history, r.options, ctx, rng, now);
    case 'onRepeat': {
      const result = onRepeatMix(tracks, history, { days: r.days, limit: r.limit }, rng, now);
      return { result, message: result.tracks.length === 0 ? MIX_MESSAGES.emptyOnRepeat : null };
    }
    case 'daily': {
      const { result, message } = dailyMixtape(tracks, history, ctx, { accountId: input.accountId ?? '', limit: r.limit, now });
      return { result, message };
    }
  }
}
