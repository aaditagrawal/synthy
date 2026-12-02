// Pure settings directory definitions, option lists and value labels (prior-art c.1 / f.2 / f.3 copy).
// Persisted settings, their types and quality presets live in src/state/settingsModel.ts; this file only
// adds what the settings screens need on top. No React Native imports (bun-testable).

import { formatBytes, formatCount, formatRelative } from '@/lib/format';
import { QUALITY_OPTIONS, qualityLabel, type QualityPreset, type ReplayGainMode, type Settings } from '@/state/settingsModel';
import type { IconName } from '@/ui/icons';

export type { QualityPreset, ReplayGainMode } from '@/state/settingsModel';

// ---------------------------------------------------------------------------
// Sections

export type SettingsSection = 'account' | 'playback' | 'downloads' | 'listening' | 'library' | 'storage' | 'appearance' | 'about';

export interface SectionDef {
  key: SettingsSection;
  title: string;
  icon: IconName;
}

export const SETTINGS_SECTIONS: readonly SectionDef[] = [
  { key: 'account', title: 'Account', icon: 'server' },
  { key: 'playback', title: 'Playback', icon: 'waveform' },
  { key: 'downloads', title: 'Downloads', icon: 'download' },
  { key: 'listening', title: 'Listening', icon: 'history' },
  { key: 'library', title: 'Library', icon: 'libraryStack' },
  { key: 'storage', title: 'Storage', icon: 'sliders' },
  { key: 'appearance', title: 'Appearance', icon: 'star' },
  { key: 'about', title: 'About', icon: 'info' },
];

export function parseSection(raw: string | string[] | undefined | null): SettingsSection | null {
  const v = (Array.isArray(raw) ? raw[0] : raw)?.trim().toLowerCase();
  return SETTINGS_SECTIONS.some((s) => s.key === v) ? (v as SettingsSection) : null;
}

export function sectionTitle(key: SettingsSection): string {
  return SETTINGS_SECTIONS.find((s) => s.key === key)?.title ?? '';
}

// ---------------------------------------------------------------------------
// Options

export interface Option<T> {
  value: T;
  label: string;
  description?: string;
}

/** Stable string key for an option value (sheet keys, test ids). */
export function optionKey(value: unknown): string {
  return value === null ? 'null' : value === undefined ? 'undefined' : String(value);
}

/** Label of the option holding `value`, or `fallback` when none matches. */
export function optionLabel<T>(options: readonly Option<T>[], value: T, fallback = ''): string {
  return options.find((o) => Object.is(o.value, value))?.label ?? fallback;
}

/** Quality presets for pickers, built from the persisted model's QUALITY_OPTIONS. */
export const QUALITY_CHOICES: readonly Option<QualityPreset>[] = QUALITY_OPTIONS.map((o) => ({
  value: o.id,
  label: o.label,
  description: o.id === 'original' ? 'The file as stored on the server.' : undefined,
}));

export const REPLAY_GAIN_OPTIONS: readonly Option<ReplayGainMode>[] = [
  { value: 'off', label: 'Off' },
  { value: 'track', label: 'Track', description: "Use the track's ReplayGain tags." },
  { value: 'album', label: 'Album', description: "Use the album's ReplayGain tags to keep album dynamics." },
];

export function replayGainLabel(m: string | null | undefined): string {
  return REPLAY_GAIN_OPTIONS.find((o) => o.value === m)?.label ?? 'Off';
}

export const RATE_OPTIONS: readonly number[] = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

export function rateLabel(rate: number | null | undefined): string {
  const r = typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? rate : 1;
  return r === 1 ? 'Normal' : `${Number(r.toFixed(2))}×`;
}

export const DOWNLOAD_OVER_OPTIONS: readonly Option<boolean>[] = [
  { value: true, label: 'Wi-Fi & mobile data' },
  { value: false, label: 'Wi-Fi only' },
];

export function downloadOverLabel(overCellular: boolean): string {
  return overCellular ? 'Wi-Fi & mobile data' : 'Wi-Fi only';
}

export type SleepChoice = number | 'endOfTrack' | null;

export const SLEEP_OPTIONS: readonly Option<SleepChoice>[] = [
  { value: null, label: 'Off' },
  { value: 15, label: '15 minutes' },
  { value: 30, label: '30 minutes' },
  { value: 45, label: '45 minutes' },
  { value: 60, label: '1 hour' },
  { value: 'endOfTrack', label: 'End of song' },
];

export function sleepTimerLabel(t: { endsAt: number | null; endOfTrack: boolean } | null | undefined, now: number): string {
  if (!t) return 'Off';
  if (t.endOfTrack) return 'End of song';
  if (t.endsAt && t.endsAt > now) {
    const min = Math.max(1, Math.ceil((t.endsAt - now) / 60_000));
    return `${min} min left`;
  }
  return 'Off';
}

export const CACHE_SIZE_OPTIONS: readonly Option<number>[] = [
  { value: 256, label: '256 MB' },
  { value: 512, label: '512 MB' },
  { value: 1024, label: '1 GB' },
  { value: 2048, label: '2 GB' },
];

export function cacheSizeLabel(mb: number): string {
  const known = CACHE_SIZE_OPTIONS.find((o) => o.value === mb)?.label;
  if (known) return known;
  return mb >= 1024 ? `${Number((mb / 1024).toFixed(1))} GB` : `${Math.round(mb)} MB`;
}

// ---------------------------------------------------------------------------
// Sync

export function syncPhaseLabel(phase: string, done: number, total?: number): string {
  const count =
    total && total > 0
      ? ` ${Math.min(done, total).toLocaleString('en-US')}/${total.toLocaleString('en-US')}`
      : done > 0
        ? ` ${done.toLocaleString('en-US')}`
        : '';
  switch (phase) {
    case 'checking':
      return 'Checking for changes';
    case 'songs':
      return `Syncing songs${count}`;
    case 'albums':
      return `Syncing albums${count}`;
    case 'artists':
      return `Syncing artists${count}`;
    case 'playlists':
      return `Syncing playlists${count}`;
    case 'starred':
      return 'Syncing likes';
    case 'genres':
      return 'Syncing genres';
    case 'done':
      return 'Up to date';
    case 'error':
      return 'Sync failed';
    default:
      return '';
  }
}

function toMs(t: string | number | null | undefined): number | null {
  if (t == null || t === '') return null;
  const ms = typeof t === 'number' ? t : Date.parse(t);
  return Number.isFinite(ms) ? ms : null;
}

/** "Synced 5 min ago" / "Not synced yet". */
export function lastSyncLabel(at: string | number | null | undefined, now: number): string {
  const ms = toMs(at);
  if (ms === null) return 'Not synced yet';
  const rel = formatRelative(ms, now);
  // Relative words read mid-sentence in lower case; dates ("Mar 4") keep their capital.
  return `Synced ${rel === 'Just now' || rel === 'Yesterday' ? rel.toLowerCase() : rel}`;
}

// ---------------------------------------------------------------------------
// Server and app info

/** Extensions advertised by the server, sorted by name, with a "v1, v2" versions label. */
export function extensionEntries(ext: Record<string, number[]> | null | undefined): { name: string; versions: string }[] {
  return Object.entries(ext ?? {})
    .filter(([name]) => name.trim() !== '')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, versions]) => {
      const list = (Array.isArray(versions) ? versions : []).filter((v) => typeof v === 'number' && Number.isFinite(v));
      return { name, versions: list.length ? `v${[...new Set(list)].sort((a, b) => a - b).join(', v')}` : '' };
    });
}

/** Extensions as "name v1, v2" lines sorted by name. */
export function extensionLines(ext: Record<string, number[]> | null | undefined): string[] {
  return extensionEntries(ext).map((e) => (e.versions ? `${e.name} ${e.versions}` : e.name));
}

/** "host:port" of a base URL (path and scheme dropped). */
export function serverHost(baseUrl: string): string {
  try {
    const u = new URL(baseUrl);
    return u.port ? `${u.hostname}:${u.port}` : u.hostname;
  } catch {
    return baseUrl.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/\/.*$/, '');
  }
}

/** One retained sign-in in Settings › Account (parity W22). */
export interface AccountEntry {
  id: string;
  label: string;
  /** "@user · host": tells apart two accounts with the same display name. */
  detail: string;
  current: boolean;
}

/**
 * The accounts whose sign-ins this device keeps: the current one first, then the most recently used. Labels prefer
 * the server display name; ids that occur twice keep only their first entry.
 */
export function accountEntries(
  accounts: readonly { id: string; baseUrl: string; username: string; displayName?: string; lastUsedAt: number }[],
  currentId: string | null,
): AccountEntry[] {
  const seen = new Set<string>();
  return accounts
    .filter((a) => (seen.has(a.id) ? false : (seen.add(a.id), true)))
    .map((a) => ({ a, current: a.id === currentId }))
    .sort((x, y) => Number(y.current) - Number(x.current) || y.a.lastUsedAt - x.a.lastUsedAt)
    .map(({ a, current }) => ({
      id: a.id,
      label: a.displayName?.trim() || a.username,
      detail: `@${a.username} · ${serverHost(a.baseUrl)}`,
      current,
    }));
}

/** "Navidrome 0.64.2" from the ping `type` + `serverVersion` (unknown parts are omitted). */
export function serverLabelFor(serverType: string | null | undefined, serverVersion: string | null | undefined): string {
  const type = (serverType ?? '').trim();
  const name = type ? `${type.charAt(0).toUpperCase()}${type.slice(1)}` : '';
  const version = (serverVersion ?? '').trim();
  return [name, version].filter(Boolean).join(' ') || 'Unknown server';
}

/** "1.0.0 (3)"; the build number is omitted when missing or equal to the version. */
export function appVersionLabel(version: string | null | undefined, build: string | null | undefined): string {
  const v = (version ?? '').trim();
  const b = (build ?? '').trim();
  if (!v) return b ? `Build ${b}` : 'Unknown';
  return b && b !== v ? `${v} (${b})` : v;
}

export const LICENSES: readonly { name: string; license: string; url: string }[] = [
  { name: 'DM Sans typeface', license: 'SIL Open Font License 1.1', url: 'https://github.com/google/fonts/blob/main/ofl/dmsans/OFL.txt' },
  { name: 'Lucide icons', license: 'ISC License', url: 'https://lucide.dev/license' },
  { name: 'Expo and React Native', license: 'MIT License', url: 'https://github.com/expo/expo/blob/main/LICENSE' },
  { name: 'Kuromoji Japanese tokenizer', license: 'Apache License 2.0', url: 'https://github.com/takuyaa/kuromoji.js/blob/master/LICENSE-2.0.txt' },
  { name: 'IPADIC Japanese dictionary', license: 'NAIST / ICOT notices', url: 'https://github.com/takuyaa/kuromoji.js/blob/master/NOTICE.md' },
  { name: 'WanaKana', license: 'MIT License', url: 'https://github.com/WaniKani/WanaKana/blob/master/LICENSE' },
  { name: 'Transliteration', license: 'MIT License', url: 'https://github.com/yf-hk/transliteration/blob/master/LICENSE' },
  { name: 'fflate', license: 'MIT License', url: 'https://github.com/101arrowz/fflate/blob/master/LICENSE' },
];

// ---------------------------------------------------------------------------
// Directory values ("Each entry shows one useful value", prior-art f.2)

export interface DirectoryInputs {
  baseUrl: string | null;
  /** The server rejected the stored credentials (session.authError). */
  authRejected?: boolean;
  settings: Pick<Settings, 'streamQualityWifi' | 'personalizedMixes' | 'sendPlayReports' | 'offlineMode'>;
  downloads: { supported: boolean; readyCount: number; readyBytes: number };
  /** Listening history entries; undefined while loading. */
  historyCount: number | undefined;
  sync: { running: boolean; phase: string; done: number; total?: number; lastSyncedAt?: string };
  /** Bytes used on the device (downloads + saved art + image cache); null until measured. */
  storageBytes: number | null;
  appVersion: string;
}

export function directoryValue(key: SettingsSection, i: DirectoryInputs, now: number): string {
  switch (key) {
    case 'appearance':
      return '';
    case 'account':
      if (!i.baseUrl) return 'Signed out';
      return i.authRejected ? 'Sign in again' : serverHost(i.baseUrl);
    case 'playback':
      return qualityLabel(i.settings.streamQualityWifi);
    case 'downloads':
      if (!i.downloads.supported) return 'Not available here';
      return i.downloads.readyCount > 0 ? `${formatBytes(i.downloads.readyBytes)} saved` : 'No saved music yet';
    case 'listening':
      if (!i.settings.sendPlayReports) return 'Play reports off';
      if (!i.settings.personalizedMixes) return 'Personalized mixes off';
      if (i.historyCount === undefined) return '';
      return i.historyCount > 0 ? formatCount(i.historyCount, 'play') : 'No plays yet';
    case 'library':
      if (i.sync.running) return syncPhaseLabel(i.sync.phase, i.sync.done, i.sync.total) || 'Syncing';
      if (i.settings.offlineMode) return 'Offline mode';
      if (i.sync.phase === 'error') return 'Sync failed';
      return lastSyncLabel(i.sync.lastSyncedAt, now);
    case 'storage':
      return i.storageBytes === null ? '' : `${formatBytes(i.storageBytes)} used`;
    case 'about':
      return i.appVersion;
  }
}
