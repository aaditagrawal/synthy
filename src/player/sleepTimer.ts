// Sleep timer model (pure). The controller checks it on every native status tick (~4 Hz, which keeps running in
// the background while audio plays) instead of relying on a JS timer that the OS may throttle.
// "End of track" is implemented by the controller as an empty native window ahead, so playback stops exactly
// at the end of the current song and the queue is preserved.

import type { SleepTimerState } from './types';

export const SLEEP_FADE_MS = 8_000;
export const SLEEP_MAX_MINUTES = 12 * 60;

export const SLEEP_OFF: SleepTimerState = Object.freeze({ endsAt: null, endOfTrack: false }) as SleepTimerState;

export function sleepTimerFor(value: number | 'endOfTrack' | null, now: number): SleepTimerState {
  if (value === null) return SLEEP_OFF;
  if (value === 'endOfTrack') return { endsAt: null, endOfTrack: true };
  if (!Number.isFinite(value) || value <= 0) return SLEEP_OFF;
  const minutes = Math.min(value, SLEEP_MAX_MINUTES);
  return { endsAt: now + Math.round(minutes * 60_000), endOfTrack: false };
}

/** True once a minutes timer has run out. */
export function sleepDue(state: SleepTimerState, now: number): boolean {
  return state.endsAt !== null && now >= state.endsAt;
}

/** Volume multiplier for a gentle fade over the last few seconds of a minutes timer (1 = no fade). */
export function sleepFadeFactor(state: SleepTimerState, now: number, fadeMs = SLEEP_FADE_MS): number {
  if (state.endsAt === null) return 1;
  const left = state.endsAt - now;
  if (left >= fadeMs) return 1;
  if (left <= 0) return 0;
  return left / fadeMs;
}

/** Remaining whole seconds for display ("Stops in 12:30"); null when no minutes timer runs. */
export function sleepRemainingSec(state: SleepTimerState, now: number): number | null {
  if (state.endsAt === null) return null;
  return Math.max(0, Math.ceil((state.endsAt - now) / 1000));
}
