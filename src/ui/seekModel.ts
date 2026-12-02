// Pure model for SeekSlider / ProgressBar (no react-native imports). Functions marked 'worklet' are also called on
// the UI thread from gesture callbacks and animated styles.

import { formatClock } from './text';

export function clamp01(n: number): number {
  'worklet';
  if (!(n > 0)) return 0; // also maps NaN to 0
  return n >= 1 ? 1 : n;
}

/** Playback fraction 0..1; 0 when the duration is unknown. */
export function fractionOf(positionSec: number, durationSec: number): number {
  'worklet';
  if (!(durationSec > 0)) return 0;
  return clamp01(positionSec / durationSec);
}

/** Fraction under a touch at `x` on a track `width` wide. */
export function fractionFromX(x: number, width: number): number {
  'worklet';
  if (!(width > 0)) return 0;
  return clamp01(x / width);
}

/** Seconds at a fraction of the duration (never outside 0..duration). */
export function secondsAt(fraction: number, durationSec: number): number {
  'worklet';
  if (!(durationSec > 0)) return 0;
  return clamp01(fraction) * durationSec;
}

/** True when two positions fall in different whole seconds (used to throttle label updates while scrubbing). */
export function wholeSecondChanged(a: number, b: number): boolean {
  'worklet';
  return Math.floor(a) !== Math.floor(b);
}

/** Most time-label updates sent to JS per wall-clock second while scrubbing (PERF-10). */
export const SCRUB_LABEL_MAX_HZ = 10;
export const SCRUB_LABEL_INTERVAL_MS = 1000 / SCRUB_LABEL_MAX_HZ;

/**
 * Whether a scrub label update should cross to JS: the position reached a new whole second AND at least
 * `intervalMs` passed since the previous update. A fast sweep crosses many seconds per gesture frame, so the
 * whole-second test alone does not bound the rate. The release always sends the final value separately.
 */
export function shouldEmitScrubLabel(sec: number, lastSec: number, nowMs: number, lastEmitMs: number, intervalMs?: number): boolean {
  'worklet';
  // Worklets captures references in the body, but not in parameter initializers. A module constant
  // in a default argument becomes an unresolved global on the UI runtime and crashes Android.
  const interval = intervalMs ?? SCRUB_LABEL_INTERVAL_MS;
  return wholeSecondChanged(sec, lastSec) && nowMs - lastEmitMs >= interval;
}

/** Screen-reader adjust step: ~5 % of the track, between 5 and 30 seconds. */
export function seekStep(durationSec: number): number {
  if (!(durationSec > 0)) return 0;
  return Math.max(5, Math.min(30, Math.round(durationSec / 20)));
}

/** Position after one accessibility increment / decrement. */
export function stepSeek(positionSec: number, durationSec: number, direction: 1 | -1): number {
  if (!(durationSec > 0)) return 0;
  const next = positionSec + direction * seekStep(durationSec);
  return Math.max(0, Math.min(durationSec, next));
}

export interface SeekHoldOptions {
  /** Reported position within this many seconds of the target counts as caught up. */
  toleranceSec?: number;
  /** Stop holding after this long even if the player never reports the target (failed seek). */
  maxHoldMs?: number;
}

/**
 * After a scrub is released the slider keeps showing the chosen position until the player reports it, so the thumb
 * does not jump back for a few frames. Returns true once the hold can end.
 */
export function holdResolved(targetSec: number, reportedSec: number, heldMs: number, opts: SeekHoldOptions = {}): boolean {
  const tolerance = opts.toleranceSec ?? 1.5;
  const maxHold = opts.maxHoldMs ?? 2000;
  return Math.abs(reportedSec - targetSec) <= tolerance || heldMs >= maxHold;
}

export interface TimeLabels {
  elapsed: string;
  /** Total duration, or the remaining time with a leading minus ("-3:11") in `remaining` mode. */
  end: string;
}

/** Labels under the seek bar. Unknown durations show a dash rather than an invented time. */
export function timeLabels(positionSec: number, durationSec: number, mode: 'total' | 'remaining' = 'total'): TimeLabels {
  const known = durationSec > 0;
  const pos = known ? Math.max(0, Math.min(durationSec, positionSec)) : Math.max(0, positionSec || 0);
  if (!known) return { elapsed: formatClock(pos), end: '–:––' };
  if (mode === 'remaining') {
    // Floor both ends so elapsed + remaining always add up to the displayed total.
    const remaining = Math.floor(durationSec) - Math.floor(pos);
    return { elapsed: formatClock(pos), end: remaining > 0 ? formatClock(-remaining) : '0:00' };
  }
  return { elapsed: formatClock(pos), end: formatClock(durationSec) };
}

/** Spoken value for the adjustable slider ("1 minute 24 seconds of 3 minutes 50 seconds"). */
export function spokenTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const parts: string[] = [];
  if (h) parts.push(`${h} ${h === 1 ? 'hour' : 'hours'}`);
  if (m) parts.push(`${m} ${m === 1 ? 'minute' : 'minutes'}`);
  if (r || parts.length === 0) parts.push(`${r} ${r === 1 ? 'second' : 'seconds'}`);
  return parts.join(' ');
}

export function seekAccessibilityValue(positionSec: number, durationSec: number): string {
  if (!(durationSec > 0)) return spokenTime(positionSec);
  return `${spokenTime(Math.min(positionSec, durationSec))} of ${spokenTime(durationSec)}`;
}
