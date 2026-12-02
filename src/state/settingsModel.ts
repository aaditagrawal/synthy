// Pure settings model: types, defaults, validation of persisted data, quality presets and
// recent-search list helpers. No React Native imports (bun-testable).

import type { StreamQuality } from '../api/urls';
import { isThemeId, type ThemeId } from '../ui/themePreference';

export type QualityPreset = 'original' | 'opus160' | 'opus128' | 'mp3_320' | 'mp3_192' | 'mp3_128';
export type ReplayGainMode = 'off' | 'track' | 'album';

export type RecentSearch =
  | { kind: 'query'; query: string; at: number }
  | {
      kind: 'song' | 'album' | 'artist' | 'playlist' | 'genre';
      id: string;
      title: string;
      subtitle?: string;
      coverArt?: string;
      at: number;
    };

export interface Settings {
  colorTheme: ThemeId;
  surfaceBlur: boolean;
  streamQualityWifi: QualityPreset;
  streamQualityCellular: QualityPreset;
  downloadQuality: QualityPreset;
  /** true = "Wi-Fi & mobile data" (Wi-Fi-only off). */
  downloadOverCellular: boolean;
  /** Preload the next song on any connection. */
  preloadNext: boolean;
  /** When the queue ends, continue with Navidrome similar songs. */
  autoplaySimilar: boolean;
  gapless: boolean;
  crossfadeSec: number;
  replayGain: ReplayGainMode;
  playbackRate: number;
  sendPlayReports: boolean;
  personalizedMixes: boolean;
  offlineMode: boolean;
  /** Save the play queue to the server (savePlayQueueByIndex). */
  syncPlayQueue: boolean;
  haptics: boolean;
  showExplicitBadge: boolean;
  /** null = all libraries. */
  musicFolderId: number | null;
  maxCacheMB: number;
  autoDownloadLiked: boolean;
  recentSearches: RecentSearch[];
}

export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({
  colorTheme: 'graphite',
  surfaceBlur: true,
  streamQualityWifi: 'original',
  streamQualityCellular: 'original',
  downloadQuality: 'original',
  downloadOverCellular: true,
  preloadNext: true,
  autoplaySimilar: true,
  gapless: true,
  crossfadeSec: 0,
  replayGain: 'off',
  playbackRate: 1,
  sendPlayReports: true,
  personalizedMixes: true,
  offlineMode: false,
  syncPlayQueue: true,
  haptics: true,
  showExplicitBadge: true,
  musicFolderId: null,
  maxCacheMB: 512,
  autoDownloadLiked: false,
  recentSearches: [] as RecentSearch[],
} satisfies Settings);

export const SETTINGS_KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[];

export const LIMITS = {
  crossfadeSec: { min: 0, max: 12 },
  playbackRate: { min: 0.5, max: 3 },
  maxCacheMB: { min: 64, max: 20_480 },
  recentSearches: 20,
} as const;

// ---------------------------------------------------------------------------
// Quality presets

export interface QualityOption {
  id: QualityPreset;
  label: string;
  quality: StreamQuality;
}

export const QUALITY_OPTIONS: readonly QualityOption[] = [
  { id: 'original', label: 'Original', quality: { kind: 'original' } },
  { id: 'opus160', label: 'Opus 160 kbps', quality: { kind: 'transcode', format: 'opus', maxBitRate: 160 } },
  { id: 'opus128', label: 'Opus 128 kbps', quality: { kind: 'transcode', format: 'opus', maxBitRate: 128 } },
  { id: 'mp3_320', label: 'MP3 320 kbps', quality: { kind: 'transcode', format: 'mp3', maxBitRate: 320 } },
  { id: 'mp3_192', label: 'MP3 192 kbps', quality: { kind: 'transcode', format: 'mp3', maxBitRate: 192 } },
  { id: 'mp3_128', label: 'MP3 128 kbps', quality: { kind: 'transcode', format: 'mp3', maxBitRate: 128 } },
];

const QUALITY_IDS = new Set<string>(QUALITY_OPTIONS.map((o) => o.id));

export function isQualityPreset(v: unknown): v is QualityPreset {
  return typeof v === 'string' && QUALITY_IDS.has(v);
}

export function qualityLabel(preset: QualityPreset): string {
  return QUALITY_OPTIONS.find((o) => o.id === preset)?.label ?? 'Original';
}

/**
 * Maps a preset to the request quality. When the platform cannot decode Ogg Opus (iOS
 * AVPlayer), Opus presets fall back to MP3 at a bitrate of comparable perceived quality.
 */
export function qualityFor(preset: QualityPreset, opts: { opusSupported?: boolean } = {}): StreamQuality {
  const option = QUALITY_OPTIONS.find((o) => o.id === preset) ?? QUALITY_OPTIONS[0];
  const q = option.quality;
  if (q.kind === 'transcode' && q.format === 'opus' && opts.opusSupported === false) {
    return { kind: 'transcode', format: 'mp3', maxBitRate: q.maxBitRate >= 160 ? 256 : 192 };
  }
  return { ...q };
}

/** Stream preset for the current connection type (cellular uses its own preset). */
export function streamPresetFor(s: Pick<Settings, 'streamQualityWifi' | 'streamQualityCellular'>, cellular: boolean): QualityPreset {
  return cellular ? s.streamQualityCellular : s.streamQualityWifi;
}

// ---------------------------------------------------------------------------
// Validation of persisted data

const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
const num = (v: unknown, d: number, min: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d;

export function isRecentSearch(v: unknown): v is RecentSearch {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  if (typeof r.at !== 'number') return false;
  if (r.kind === 'query') return typeof r.query === 'string' && r.query.trim().length > 0;
  return (
    (r.kind === 'song' || r.kind === 'album' || r.kind === 'artist' || r.kind === 'playlist' || r.kind === 'genre') &&
    typeof r.id === 'string' &&
    typeof r.title === 'string' &&
    (r.subtitle === undefined || typeof r.subtitle === 'string') &&
    (r.coverArt === undefined || typeof r.coverArt === 'string')
  );
}

/** Merges unknown persisted data over the defaults, dropping invalid values field by field. */
export function sanitizeSettings(raw: unknown): Settings {
  const d = DEFAULT_SETTINGS;
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const rg = r.replayGain;
  const folder = r.musicFolderId;
  return {
    colorTheme: isThemeId(r.colorTheme) ? r.colorTheme : d.colorTheme,
    surfaceBlur: bool(r.surfaceBlur, d.surfaceBlur),
    streamQualityWifi: isQualityPreset(r.streamQualityWifi) ? r.streamQualityWifi : d.streamQualityWifi,
    streamQualityCellular: isQualityPreset(r.streamQualityCellular) ? r.streamQualityCellular : d.streamQualityCellular,
    downloadQuality: isQualityPreset(r.downloadQuality) ? r.downloadQuality : d.downloadQuality,
    downloadOverCellular: bool(r.downloadOverCellular, d.downloadOverCellular),
    preloadNext: bool(r.preloadNext, d.preloadNext),
    autoplaySimilar: bool(r.autoplaySimilar, d.autoplaySimilar),
    gapless: bool(r.gapless, d.gapless),
    crossfadeSec: num(r.crossfadeSec, d.crossfadeSec, LIMITS.crossfadeSec.min, LIMITS.crossfadeSec.max),
    replayGain: rg === 'off' || rg === 'track' || rg === 'album' ? rg : d.replayGain,
    playbackRate: num(r.playbackRate, d.playbackRate, LIMITS.playbackRate.min, LIMITS.playbackRate.max),
    sendPlayReports: bool(r.sendPlayReports, d.sendPlayReports),
    personalizedMixes: bool(r.personalizedMixes, d.personalizedMixes),
    offlineMode: bool(r.offlineMode, d.offlineMode),
    syncPlayQueue: bool(r.syncPlayQueue, d.syncPlayQueue),
    haptics: bool(r.haptics, d.haptics),
    showExplicitBadge: bool(r.showExplicitBadge, d.showExplicitBadge),
    musicFolderId: typeof folder === 'number' && Number.isInteger(folder) ? folder : null,
    maxCacheMB: Math.round(num(r.maxCacheMB, d.maxCacheMB, LIMITS.maxCacheMB.min, LIMITS.maxCacheMB.max)),
    autoDownloadLiked: bool(r.autoDownloadLiked, d.autoDownloadLiked),
    recentSearches: Array.isArray(r.recentSearches)
      ? r.recentSearches.filter(isRecentSearch).slice(0, LIMITS.recentSearches)
      : [],
  };
}

/** Validates one value for `key`; returns the sanitized value (falls back to the default). */
export function sanitizeValue<K extends keyof Settings>(key: K, value: Settings[K]): Settings[K] {
  return sanitizeSettings({ [key]: value })[key];
}

/** Picks only Settings fields (drops store actions) for persistence. */
export function pickSettings(s: Settings): Settings {
  const out = {} as Record<keyof Settings, unknown>;
  for (const k of SETTINGS_KEYS) out[k] = s[k];
  return out as unknown as Settings;
}

// ---------------------------------------------------------------------------
// Recent searches

export function recentKey(r: RecentSearch): string {
  return r.kind === 'query' ? `query:${r.query.trim().toLowerCase()}` : `${r.kind}:${r.id}`;
}

/** Adds `item` to the front, removing duplicates, capped at LIMITS.recentSearches. */
export function addRecent(list: readonly RecentSearch[], item: RecentSearch): RecentSearch[] {
  if (!isRecentSearch(item)) return [...list];
  const normalized: RecentSearch = item.kind === 'query' ? { ...item, query: item.query.trim() } : item;
  const key = recentKey(normalized);
  return [normalized, ...list.filter((r) => recentKey(r) !== key)].slice(0, LIMITS.recentSearches);
}

export function removeRecent(list: readonly RecentSearch[], key: string): RecentSearch[] {
  return list.filter((r) => recentKey(r) !== key);
}
