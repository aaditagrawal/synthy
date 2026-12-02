// Mix engine types (prior-art b.1). Pure TS; shared by engine, presets, radio and UI.
import type { MusicFolderId } from './scope';

/**
 * Light projection of a library song used by every mix. Inputs are treated as immutable
 * snapshots: profiles are memoized per object, so replace (do not mutate) changed tracks.
 */
export interface MixTrack {
  id: string;
  /** Origin identity, required when using `eligibleForScope`. Never infer it from a song id. */
  accountId?: string;
  /** Server music-folder identity; unknown is excluded when a folder is selected. */
  musicFolderId?: MusicFolderId | null;
  title: string;
  artist: string;
  albumArtist: string;
  album: string;
  albumId: string;
  artistId: string;
  /** 0 or negative when unknown. */
  year: number;
  genres: readonly string[];
  /** Seconds; 0 when unknown. */
  duration: number;
  starred: boolean;
  /** Server-side play count (Navidrome). */
  playCount: number;
  /** Server-side last played time, epoch ms. */
  playedAt: number | null;
  rating: number;
  explicit: boolean;
  /** Individual artist names (OpenSubsonic `artists[]`); first one is the spacing key when present. */
  artistNames?: readonly string[];
  /** Album release types (e.g. "album", "single", "compilation"). */
  releaseTypes?: readonly string[];
  /** Language tags when the server supplies them. */
  languages?: readonly string[];
  /** Album version / edition label (part of the album identity). */
  version?: string;
  /** Where the track can play from; defaults to [SOURCE_SERVER]. */
  sources?: readonly string[];
}

export const SOURCE_SERVER = 'server';
export const SOURCE_DOWNLOADED = 'downloaded';

/**
 * One finalized playback occurrence from local history (prior-art b.2).
 * `endReason` is "transition" | "skip" | "ended" | "replaced" | "error" | "" (recorded by the
 * player) or "server" for evidence synthesized from the server's last-played time.
 */
export interface ListenEvent {
  trackId: string;
  /** Epoch ms of first audibility. */
  playedAt: number;
  completed: boolean;
  skipped: boolean;
  listenedMs: number;
  endReason: string;
  sourceId?: string;
}

export type MixMode = 'discovery' | 'similar' | 'random' | 'unplayed' | 'rediscover' | 'favorites';
export type PlayedFilter = 'all' | 'unplayed' | 'played';
export type MixSort = 'mix' | 'title' | 'artist' | 'album' | 'year' | 'playCount' | 'lastPlayed' | 'rating';
export type MixOrder = 'asc' | 'desc';

export interface MixOptions {
  mode: MixMode;
  /** Required for "similar". */
  seedTrackId?: string;
  /** Hard filters (normalized before matching). */
  genre?: string;
  language?: string;
  musicType?: string;
  /** Hard: only tracks playable from this source (e.g. SOURCE_DOWNLOADED). */
  sourceId?: string;
  /** Hard; unknown years are excluded when set. */
  fromYear?: number;
  toYear?: number;
  /** Clamped to 0..200. UI offers 20 | 50 | 100; quick Discovery uses 80. */
  limit: number;
  /** 0..100; "Familiar ↔ Explore" (Similar: "Close ↔ Wide"). */
  variety: number;
  /** "Fewer repeats". */
  avoidRecent: boolean;
  played: PlayedFilter;
  /** Explicit field ordering selects from all eligible songs before applying the limit. */
  sort?: MixSort;
  order?: MixOrder;
}

export const DEFAULT_MIX_OPTIONS: Readonly<MixOptions> = Object.freeze({
  mode: 'discovery',
  limit: 50,
  variety: 35,
  avoidRecent: true,
  played: 'all',
});

export const MAX_MIX_LENGTH = 200;
export const QUICK_DISCOVERY_LENGTH = 80;
export const MIX_LENGTH_CHOICES = [20, 50, 100] as const;

export function mixOptions(partial: Partial<MixOptions> = {}): MixOptions {
  const out: MixOptions = { ...DEFAULT_MIX_OPTIONS };
  for (const [key, value] of Object.entries(partial)) {
    if (value !== undefined) (out as unknown as Record<string, unknown>)[key] = value;
  }
  return out;
}

/** Similarity describes shared metadata, never an analysis of the audio signal. */
export interface MixPreviewItem {
  trackId: string;
  /** 0..100, Similar only. */
  similarity?: number;
  reason: string;
}

export interface MixResult {
  tracks: MixTrack[];
  /** Same order as `tracks`; pass to `player.playMix` (loads with shuffle off). */
  songIds: string[];
  eligibleCount: number;
  preview: MixPreviewItem[];
}

export const HOUR = 3_600_000;
export const DAY = 86_400_000;
