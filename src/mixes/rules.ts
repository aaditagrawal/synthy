// Saved recipes contain rules only. Reading or saving one never generates or replaces a queue.
import { runMix, type MixContext, type MixOutcome } from './engine';
import { norm, profileOf } from './profile';
import { defaultRng, type Rng } from './rng';
import { eligibleForScope, type MixScope, type MusicFolderId } from './scope';
import { MAX_MIX_LENGTH, SOURCE_DOWNLOADED, type ListenEvent, type MixMode, type MixOptions, type MixOrder, type MixSort, type MixTrack, type PlayedFilter } from './types';

export const MIX_RULE_VERSION = 1;
const MODES: readonly MixMode[] = ['discovery', 'similar', 'random', 'unplayed', 'rediscover', 'favorites'];
const SORTS: readonly MixSort[] = ['mix', 'title', 'artist', 'album', 'year', 'playCount', 'lastPlayed', 'rating'];

export interface MixRuleSource {
  kind: 'library' | 'downloaded';
  /** null means all folders, intersected with the current screen's library scope at Start. */
  musicFolderId: MusicFolderId | null;
  sourceId?: string;
}

export interface MixRuleFilters {
  /** Any selected genre; combined with every other filter using AND. */
  genres: readonly string[];
  /** Decade start years, e.g. 1990. Any selected decade, intersected with the year range. */
  decades: readonly number[];
  fromYear?: number;
  toYear?: number;
  played: PlayedFilter;
  favoritesOnly: boolean;
  source: MixRuleSource;
  language?: string;
  musicType?: string;
}

export interface MixRule {
  version: typeof MIX_RULE_VERSION;
  id: string;
  name: string;
  mode: MixMode;
  seedTrackId?: string;
  filters: MixRuleFilters;
  variety: number;
  avoidRecent: boolean;
  limit: number;
  sort: MixSort;
  order: MixOrder;
}

export type MixRuleDraft = Partial<Omit<MixRule, 'name' | 'filters'>> & {
  name: string;
  filters?: Partial<Omit<MixRuleFilters, 'source'>> & { source?: Partial<MixRuleSource> };
};

export class MixRuleValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MixRuleValidationError';
  }
}

function invalid(field: string, detail: string): never {
  throw new MixRuleValidationError(`${field}: ${detail}`);
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return invalid(field, 'expected an object');
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string, max = 200): string {
  if (typeof value !== 'string') return invalid(field, 'expected text');
  const out = value.normalize('NFKC').trim();
  if (!out || out.length > max || /[\u0000-\u001f\u007f]/u.test(out)) return invalid(field, `use 1 to ${max} characters on one line`);
  return out;
}

/** Server ids are opaque. Validate without changing case, compatibility forms or whitespace. */
function identifier(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 200 || /[\u0000-\u001f\u007f\u2028\u2029]/u.test(value)) {
    return invalid(field, 'expected a non-empty id');
  }
  return value;
}

function optionalIdentifier(value: unknown, field: string): string | undefined {
  return value === undefined ? undefined : identifier(value, field);
}

function integer(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) return invalid(field, `use a whole number from ${min} to ${max}`);
  return value;
}

function boolean(value: unknown, field: string): boolean {
  return typeof value === 'boolean' ? value : invalid(field, 'expected true or false');
}

function choice<T extends string>(value: unknown, choices: readonly T[], field: string): T {
  for (const candidate of choices) if (value === candidate) return candidate;
  return invalid(field, 'unsupported value');
}

/** Validates untrusted persisted/editor data and returns a detached, canonical version-1 rule. */
export function validateRule(value: unknown): MixRule {
  const r = record(value, 'Rule');
  if (r.version !== MIX_RULE_VERSION) return invalid('Version', 'unsupported mix rule version');
  const f = record(r.filters, 'Filters');
  const s = record(f.source, 'Source');
  if (!Array.isArray(f.genres) || f.genres.length > 100) return invalid('Genres', 'expected up to 100 genres');
  if (!Array.isArray(f.decades) || f.decades.length > 100) return invalid('Decades', 'expected up to 100 decades');
  const genres = [...new Set(f.genres.map((g: unknown) => norm(text(g, 'Genre'))))].sort();
  if (genres.some((g) => !g)) return invalid('Genre', 'use a genre name');
  const decades = [...new Set(f.decades.map((d: unknown) => integer(d, 'Decade', 10, 9990)))].sort((a, b) => a - b);
  if (decades.some((d) => d % 10 !== 0)) return invalid('Decade', 'use a decade start year');
  const fromYear = f.fromYear === undefined ? undefined : integer(f.fromYear, 'From year', 1, 9999);
  const toYear = f.toYear === undefined ? undefined : integer(f.toYear, 'Until year', 1, 9999);
  if (fromYear !== undefined && toYear !== undefined && fromYear > toYear) return invalid('Years', 'from year must precede until year');
  const mode = choice(r.mode, MODES, 'Mode');
  const seedTrackId = optionalIdentifier(r.seedTrackId, 'Seed song');
  if (mode === 'similar' && !seedTrackId) return invalid('Seed song', 'choose a song to start from');
  const played = choice(f.played, ['all', 'played', 'unplayed'], 'Played filter');
  if ((mode === 'unplayed' || mode === 'rediscover') && played !== 'all') return invalid('Played filter', 'use Any song with Unplayed or Rediscover');
  const kind = choice(s.kind, ['library', 'downloaded'], 'Source');
  const sourceId = optionalIdentifier(s.sourceId, 'Source id');
  if (kind === 'downloaded' && sourceId && sourceId !== SOURCE_DOWNLOADED) return invalid('Source id', 'downloaded-only rules use the downloaded source');
  return {
    version: MIX_RULE_VERSION,
    id: identifier(r.id, 'Rule id'),
    name: text(r.name, 'Name', 120),
    mode,
    ...(mode === 'similar' ? { seedTrackId } : {}),
    filters: {
      genres, decades,
      ...(fromYear === undefined ? {} : { fromYear }),
      ...(toYear === undefined ? {} : { toYear }),
      played,
      favoritesOnly: boolean(f.favoritesOnly, 'Favorites only'),
      source: {
        kind,
        musicFolderId: s.musicFolderId === null ? null : typeof s.musicFolderId === 'number'
          ? String(integer(s.musicFolderId, 'Music folder', 0, Number.MAX_SAFE_INTEGER))
          : identifier(s.musicFolderId, 'Music folder'),
        ...(sourceId === undefined ? {} : { sourceId }),
      },
      ...(f.language === undefined ? {} : { language: text(f.language, 'Language') }),
      ...(f.musicType === undefined ? {} : { musicType: text(f.musicType, 'Release type') }),
    },
    variety: integer(r.variety, 'Variety', 0, 100),
    avoidRecent: boolean(r.avoidRecent, 'Fewer repeats'),
    limit: integer(r.limit, 'Limit', 1, MAX_MIX_LENGTH),
    sort: choice(r.sort, SORTS, 'Sort'),
    order: choice(r.order, ['asc', 'desc'], 'Order'),
  };
}

export function createMixRule(draft: MixRuleDraft): MixRule {
  return validateRule({
    version: MIX_RULE_VERSION,
    id: `mix-${Date.now().toString(36)}-${defaultRng().uint32().toString(36)}`,
    mode: 'discovery', variety: 35, avoidRecent: true, limit: 50, sort: 'mix', order: 'asc',
    ...draft,
    filters: {
      genres: [], decades: [], played: 'all', favoritesOnly: false,
      ...draft.filters,
      source: { kind: 'library', musicFolderId: null, ...draft.filters?.source },
    },
  });
}

/** Converts the current Tune options to a saved recipe; no song list or media URLs are persisted. */
export function ruleFromOptions(name: string, options: MixOptions, source: Partial<MixRuleSource> = {}, id?: string): MixRule {
  return createMixRule({
    ...(id === undefined ? {} : { id }), name, mode: options.mode, seedTrackId: options.seedTrackId,
    variety: options.variety, avoidRecent: options.avoidRecent, limit: options.limit,
    sort: options.sort ?? 'mix', order: options.order ?? 'asc',
    filters: {
      genres: options.genre ? [options.genre] : [],
      fromYear: options.fromYear, toYear: options.toYear, played: options.played,
      favoritesOnly: options.mode === 'favorites', language: options.language, musicType: options.musicType,
      source: { kind: options.sourceId === SOURCE_DOWNLOADED ? 'downloaded' : 'library',
        ...(options.sourceId ? { sourceId: options.sourceId } : {}), ...source },
    },
  });
}

/** Fixed keys and sorted/deduplicated set filters give byte-stable JSON for equivalent rules. */
export function serializeRule(rule: MixRule): string {
  return JSON.stringify(validateRule(rule));
}

/** Unknown versions and malformed data throw; callers must preserve them and offer recovery. */
export function deserializeRule(serialized: string): MixRule {
  let value: unknown;
  try { value = JSON.parse(serialized); } catch { return invalid('Rule', 'invalid JSON'); }
  return validateRule(value);
}

const MODE_LABELS: Record<MixMode, string> = {
  discovery: 'Discovery', similar: 'Shared metadata', random: 'Random', unplayed: 'Not in saved listening history',
  rediscover: 'Last played over 7 days ago', favorites: 'Favorites',
};
const SORT_LABELS: Record<MixSort, string> = {
  mix: 'Mix order', title: 'Title', artist: 'Artist', album: 'Album', year: 'Year', playCount: 'Server play count',
  lastPlayed: 'Server last played', rating: 'Rating',
};

/** One line of factual recipe copy. The requested limit is an upper bound, never a promised count. */
export function describeRule(value: MixRule): string {
  const r = validateRule(value);
  const f = r.filters;
  const parts = [MODE_LABELS[r.mode], `up to ${r.limit} songs`];
  if (f.genres.length) parts.push(f.genres.join(' or '));
  if (f.decades.length) parts.push(f.decades.map((d) => `${d}s`).join(' or '));
  if (f.fromYear !== undefined && f.toYear !== undefined) parts.push(`${f.fromYear} to ${f.toYear}`);
  else if (f.fromYear !== undefined) parts.push(`from ${f.fromYear}`);
  else if (f.toYear !== undefined) parts.push(`through ${f.toYear}`);
  if (f.played !== 'all') parts.push(f.played === 'unplayed' ? 'not in saved listening history' : 'in saved listening history');
  if (f.favoritesOnly && r.mode !== 'favorites') parts.push('favorites only');
  if (f.language) parts.push(f.language);
  if (f.musicType) parts.push(f.musicType);
  if (f.source.kind === 'downloaded' || f.source.sourceId === SOURCE_DOWNLOADED) parts.push('downloaded songs only');
  else if (f.source.sourceId) parts.push(`source ${f.source.sourceId}`);
  if (f.source.musicFolderId != null) parts.push(`music folder ${f.source.musicFolderId}`);
  parts.push(r.sort === 'mix' ? 'mix order' : `${SORT_LABELS[r.sort]}, ${r.order === 'asc' ? 'ascending' : 'descending'}`);
  return parts.join(' · ');
}

export interface StartRuleContext extends MixContext {
  scope: MixScope;
}

export interface StartedMixRule extends MixOutcome {
  rule: MixRule;
  accountId: string;
  startedAt: number;
  /** Carry this restriction to playback; a downloaded-only rule must not stream a replacement. */
  sourceId?: string;
}

/**
 * Explicit Start is the only rule-evaluation entry point. Returns an owned queue snapshot, with no
 * subscription to rule edits, new downloads, history or syncs. Play/Save use this result's songIds,
 * with traversal shuffle off. Callers must guard any preceding awaits against changed playback intent.
 */
export function startRule(
  value: MixRule,
  tracks: readonly MixTrack[],
  history: readonly ListenEvent[],
  ctx: StartRuleContext,
  rng: Rng = defaultRng(),
  now = Date.now(),
): StartedMixRule {
  const rule = validateRule(value);
  const f = rule.filters;
  const downloaded = ctx.scope.offline || f.source.kind === 'downloaded' || f.source.sourceId === SOURCE_DOWNLOADED;
  const savedScope = { ...ctx.scope, musicFolderId: f.source.musicFolderId ?? ctx.scope.musicFolderId, offline: downloaded };
  const current = eligibleForScope(ctx.scope);
  const saved = eligibleForScope(savedScope);
  const currentOrigin = eligibleForScope({ ...ctx.scope, offline: false });
  const savedOrigin = eligibleForScope({ ...savedScope, offline: false });
  const genres = new Set(f.genres);
  const decades = new Set(f.decades);
  const eligible = (t: MixTrack) => current(t) && saved(t) &&
    (!f.favoritesOnly || t.starred) &&
    (genres.size === 0 || [...profileOf(t).genres].some((g) => genres.has(g))) &&
    (decades.size === 0 || t.year > 0 && decades.has(Math.floor(t.year / 10) * 10));
  // Keep the full account/folder catalog for seed resolution and listening weights. Hard rule
  // eligibility is checked inside the engine, before sampling, ordering or limits.
  const selected = tracks.filter((t) => currentOrigin(t) && savedOrigin(t));
  const sourceId = downloaded ? SOURCE_DOWNLOADED : f.source.sourceId;
  const snapshots = selected.map((t) => ({ ...t, genres: [...t.genres],
    ...(t.artistNames ? { artistNames: [...t.artistNames] } : {}),
    ...(t.languages ? { languages: [...t.languages] } : {}),
    ...(t.releaseTypes ? { releaseTypes: [...t.releaseTypes] } : {}),
    ...(t.sources ? { sources: [...t.sources] } : {}),
    ...(downloaded && saved(t) ? { sources: [SOURCE_DOWNLOADED] } : {}),
  }));
  const outcome = runMix(snapshots, history, {
    mode: rule.mode, seedTrackId: rule.seedTrackId, fromYear: f.fromYear, toYear: f.toYear,
    language: f.language, musicType: f.musicType, sourceId, played: f.played,
    limit: rule.limit, variety: rule.variety, avoidRecent: rule.avoidRecent, sort: rule.sort, order: rule.order,
  }, ctx, rng, now, eligible);
  return { ...outcome, rule, accountId: ctx.scope.accountId, startedAt: now, ...(sourceId ? { sourceId } : {}) };
}
