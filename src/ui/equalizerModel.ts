// Waveform model for the Equalizer "now playing" indicator.

/** Bar heights measured on the live activity, normalised to the tallest bar (22.7 pt). */
export const LIVE_ACTIVITY_PROFILE = [0.24, 0.62, 1, 0.52, 0.78, 0.3] as const;

export interface BarMotion {
  /** Resting scale (shown when paused or with reduced motion). */
  rest: number;
  low: number;
  high: number;
  durationMs: number;
  delayMs: number;
}

/** Resting profile for `count` bars, resampled from the measured live-activity profile. */
export function restProfile(count: number): number[] {
  if (count <= 0) return [];
  const src = LIVE_ACTIVITY_PROFILE;
  if (count === 1) return [src[2]];
  return Array.from({ length: count }, (_, i) => {
    const pos = (i / (count - 1)) * (src.length - 1);
    const a = Math.floor(pos);
    const b = Math.min(src.length - 1, a + 1);
    const t = pos - a;
    return round2(src[a] + (src[b] - src[a]) * t);
  });
}

/** Deterministic per-bar motion so bars move out of phase (no randomness: stable across renders). */
export function barMotions(count: number): BarMotion[] {
  const rest = restProfile(count);
  const durations = [520, 380, 610, 450, 700, 410, 560];
  return rest.map((r, i) => ({
    rest: r,
    low: round2(Math.max(0.18, r * 0.35)),
    high: round2(Math.min(1, Math.max(r, 0.55) + 0.25)),
    durationMs: durations[i % durations.length],
    delayMs: (i * 97) % 300,
  }));
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
