// Pure helpers for the Playback and Listening settings pages (no React Native imports, bun-testable):
// value labels for every row, the sleep-timer sheet mapping and countdown cadence, the active-network
// hint, the "Playing now" quality line and which rows the player actually honours.

import { formatBitrate, formatCount, formatCountdown, formatSampleRate } from '../../lib/format';
import { PRESETS } from '../../mixes/presets';
import type { PlaybackQualityInfo, SleepTimerState } from '../../player/types';
import { qualityFor } from '../../state/settingsModel';

import { QUALITY_CHOICES, RATE_OPTIONS, SLEEP_OPTIONS, rateLabel, type Option, type QualityPreset, type SleepChoice } from './logic';

// ---------------------------------------------------------------------------
// Rows the player honours

/**
 * Settings keys that exist in state/settingsModel but that src/player does not read yet. A switch that
 * changes nothing would misreport playback, so these rows stay hidden until the player uses the settings.
 * Today the native window always buffers ahead on any network and always plays gaplessly.
 */
export const PLAYER_HONOURS: Readonly<{ preloadNext: boolean; gapless: boolean; crossfade: boolean }> = Object.freeze({
  preloadNext: false,
  gapless: false,
  crossfade: false,
});

// ---------------------------------------------------------------------------
// Playback speed

/** The player's own clamp (player/controller.ts MIN_RATE / MAX_RATE); settings allow up to 3x. */
export const PLAYER_RATE_MIN = 0.5;
export const PLAYER_RATE_MAX = 2;

/** The speed the player actually uses for a persisted `playbackRate` (0/invalid = normal, then clamped). */
export function effectiveRate(rate: number | null | undefined): number {
  const r = typeof rate === 'number' && Number.isFinite(rate) && rate !== 0 ? rate : 1;
  return Math.min(PLAYER_RATE_MAX, Math.max(PLAYER_RATE_MIN, r));
}

/** Speed choices for the sheet; a persisted custom rate (not in the list) is kept as its own choice. */
export function rateChoices(current: number): Option<number>[] {
  const values = RATE_OPTIONS.includes(current) || !Number.isFinite(current) ? [...RATE_OPTIONS] : [...RATE_OPTIONS, current];
  values.sort((a, b) => a - b);
  return values.map((value) => ({ value, label: rateLabel(value) }));
}

// ---------------------------------------------------------------------------
// Sleep timer

/** Sheet value while a minutes timer runs: matches no option, so picking any duration restarts the timer. */
export const SLEEP_RUNNING = -1;

export type SleepStatus = 'off' | 'endOfTrack' | 'minutes';

export function sleepStatus(state: SleepTimerState | null | undefined, now: number): SleepStatus {
  if (!state) return 'off';
  if (state.endOfTrack) return 'endOfTrack';
  if (state.endsAt !== null && state.endsAt > now) return 'minutes';
  return 'off';
}

/** Row value: "Off", "End of song" or "Stops in 12:30" (live countdown). */
export function sleepValueLabel(state: SleepTimerState | null | undefined, now: number): string {
  const status = sleepStatus(state, now);
  if (status === 'endOfTrack') return 'End of song';
  if (status === 'minutes' && state?.endsAt != null) return `Stops in ${formatCountdown(state.endsAt - now)}`;
  return 'Off';
}

/** Value handed to the select so the sheet marks the right option. */
export function sleepSheetValue(state: SleepTimerState | null | undefined, now: number): SleepChoice {
  const status = sleepStatus(state, now);
  if (status === 'endOfTrack') return 'endOfTrack';
  if (status === 'minutes') return SLEEP_RUNNING;
  return null;
}

/** Sheet options; while a timer runs, the "Off" choice reads "Turn off timer". */
export function sleepChoices(status: SleepStatus): Option<SleepChoice>[] {
  return SLEEP_OPTIONS.map((o) =>
    o.value === null && status !== 'off' ? { ...o, label: 'Turn off timer' } : { ...o },
  );
}

/** Toast after a choice, so the effect is confirmed in words. */
export function sleepToast(choice: SleepChoice): string {
  if (choice === null) return 'Sleep timer off.';
  if (choice === 'endOfTrack') return 'Playback stops at the end of this song.';
  const label = SLEEP_OPTIONS.find((o) => o.value === choice)?.label ?? `${choice} minutes`;
  return `Playback stops in ${label}.`;
}

/**
 * Delay until the shown countdown (whole seconds, rounded up) changes next, plus a little slack so the
 * re-render lands just after the boundary. Keeps "Stops in m:ss" from skipping or repeating a second
 * the way a free-running 1 s interval drifts.
 */
export function nextCountdownTickMs(endsAt: number, now: number, slackMs = 8): number {
  const left = endsAt - now;
  if (left <= 0) return 0;
  const toBoundary = left % 1000;
  return (toBoundary === 0 ? 1000 : toBoundary) + slackMs;
}

// ---------------------------------------------------------------------------
// Stream quality

export interface StreamNetInput {
  online: boolean;
  type: string;
  metered: boolean | null;
  known: boolean;
  /** Settings offlineMode: nothing streams, so no preset is "in use". */
  offlineMode?: boolean;
}

/** Which stream preset the player uses right now (mirrors player/source.ts: cellular or metered). */
export function activeStreamNetwork(net: StreamNetInput): 'wifi' | 'cellular' | null {
  if (net.offlineMode || !net.known || !net.online || net.type === 'none') return null;
  if (net.type === 'cellular' || net.metered === true) return 'cellular';
  return 'wifi';
}

/**
 * Quality choices for the stream pickers. Where Ogg Opus cannot be decoded (iOS), the Opus presets say
 * what is actually requested instead (state/settingsModel qualityFor), so the sheet never overstates.
 */
export function streamQualityChoices(opusSupported: boolean): Option<QualityPreset>[] {
  return QUALITY_CHOICES.map((o) => {
    if (opusSupported) return { ...o };
    const q = qualityFor(o.value, { opusSupported: false });
    const requested = qualityFor(o.value);
    if (q.kind !== 'transcode' || requested.kind !== 'transcode' || q.format === requested.format) return { ...o };
    return { ...o, description: `Streams as MP3 ${q.maxBitRate} kbps on this device.` };
  });
}

/** Footer under the stream quality rows. */
export function streamQualityFooter(opts: { opusSupported: boolean; offlineMode: boolean }): string {
  const parts: string[] = [];
  if (opts.offlineMode) parts.push('Offline mode is on, so only downloaded music plays.');
  if (!opts.opusSupported) parts.push('Opus choices stream as MP3 on this device.');
  parts.push('Download quality is set separately in Downloads.');
  return parts.join(' ');
}

const SOURCE_LABEL: Record<PlaybackQualityInfo['source'], string> = {
  downloaded: 'Downloaded',
  original: 'Original',
  transcoded: 'Transcoded',
};

/** "Original · FLAC · 24-bit · 96 kHz", "Transcoded · Opus · 160 kbps"; only facts the player reported. */
export function qualityNowLabel(info: PlaybackQualityInfo | null | undefined): string | null {
  if (!info) return null;
  const parts: string[] = [SOURCE_LABEL[info.source] ?? 'Original'];
  if (info.codec) parts.push(info.codec);
  if (info.bitDepth && info.bitDepth > 0) parts.push(`${info.bitDepth}-bit`);
  const rate = formatSampleRate(info.sampleRate);
  if (rate) parts.push(rate);
  if (!info.bitDepth) {
    const br = formatBitrate(info.bitrate);
    if (br) parts.push(br);
  }
  return parts.join(' · ');
}

// ---------------------------------------------------------------------------
// Personalized mixes

/** "A, B and C" (no Oxford comma, matching the app's copy). */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Titles of the core presets that need local listening history (mixes/presets `personal`). */
export function personalPresetTitles(presets: readonly { title: string; personal: boolean; group?: string }[] = PRESETS): string[] {
  return presets.filter((p) => p.personal && (p.group === undefined || p.group === 'core')).map((p) => p.title);
}

/** Footer under the Personalized mixes switch: what it does when on, what it gates when off. */
export function personalizedMixesFooter(on: boolean, titles: readonly string[] = personalPresetTitles()): string {
  if (on) return 'Mixes are made on this device from what you play.';
  return titles.length ? `${joinNames(titles)} need Personalized mixes.` : 'History-based mixes need Personalized mixes.';
}

// ---------------------------------------------------------------------------
// Listening history

/** Row value for Clear listening history: "No plays yet", "1 play", "1,204 plays"; null while loading. */
export function historyValueLabel(count: number | null | undefined): string | null {
  if (count === undefined || count === null || !Number.isFinite(count)) return null;
  if (count <= 0) return 'No plays yet';
  return formatCount(count, 'play');
}

export function canClearHistory(count: number | null | undefined): boolean {
  return typeof count === 'number' && Number.isFinite(count) && count > 0;
}
