// Pure scrobble and listening-history rules (prior-art a.11, b.2; opensubsonic §2.6). No I/O here.

export const SCROBBLE_CAP_MS = 240_000;
export const SHORT_TRACK_MS = 30_000;
export const OUTBOX_BASE_DELAY_MS = 30_000;
export const OUTBOX_MAX_DELAY_MS = 6 * 3_600_000;
export const OUTBOX_MAX_AGE_MS = 14 * 86_400_000;
export const OUTBOX_MAX_PENDING = 1000;

/** Audible time needed for a play to count: min(50 %, 240 s); tracks of 30 s or less never count. */
export function scrobbleThresholdMs(durationMs: number): number | null {
  if (!(durationMs > 0)) return SCROBBLE_CAP_MS;
  if (durationMs <= SHORT_TRACK_MS) return null;
  return Math.min(durationMs / 2, SCROBBLE_CAP_MS);
}

export function qualifies(listenedMs: number, durationMs: number): boolean {
  const t = scrobbleThresholdMs(durationMs);
  return t !== null && listenedMs >= t;
}

/**
 * Counts audible media time. Ticks arrive with the native status (~4 Hz); only time spent audibly playing counts,
 * each tick contributes at most one second (so a stalled JS thread or a seek adds nothing), scaled by rate.
 */
export class AudibleClock {
  listenedMs = 0;
  private lastTick: number | null = null;

  constructor(initialMs = 0) {
    this.listenedMs = initialMs;
  }

  tick(nowMs: number, audible: boolean, rate = 1): number {
    if (this.lastTick !== null && audible) {
      const elapsed = Math.max(0, Math.min(nowMs - this.lastTick, 1000));
      this.listenedMs += elapsed * (rate > 0 ? rate : 1);
    }
    this.lastTick = audible ? nowMs : null;
    return this.listenedMs;
  }

  /** Call on seek/pause so the next tick does not count the gap. */
  pauseGap(): void {
    this.lastTick = null;
  }
}

export type EndReason = 'transition' | 'skip' | 'ended' | 'replaced' | 'error';

export interface HistoryDecision {
  completed: boolean;
  skipped: boolean;
}

/**
 * b.2: finalize each occurrence once. Short listens are not recorded unless the user deliberately skipped;
 * source errors never count as skips.
 */
export function historyDecision(
  listenedMs: number,
  durationMs: number,
  reason: EndReason,
  sourceFailed = false,
): HistoryDecision | null {
  const threshold = Math.min(30_000, durationMs > 0 ? durationMs / 2 : 30_000);
  const skipped = reason === 'skip' && !sourceFailed && listenedMs < threshold;
  if (listenedMs < threshold && !skipped) return null;
  const completed = listenedMs >= Math.min(SCROBBLE_CAP_MS, durationMs > 0 ? durationMs / 2 : SCROBBLE_CAP_MS);
  return { completed, skipped };
}

/** Outbox retry delay after `attempts` failures: 30 s · 2^(n-1), capped at 6 h. */
export function outboxRetryDelayMs(attempts: number): number {
  if (attempts <= 0) return 0;
  return Math.min(OUTBOX_MAX_DELAY_MS, OUTBOX_BASE_DELAY_MS * 2 ** (attempts - 1));
}

export function outboxExpired(playedAt: number, now: number): boolean {
  return !(playedAt > 0) || now - playedAt > OUTBOX_MAX_AGE_MS;
}

/**
 * How a finished play is delivered.
 * - report: the server counts it from `stopped` (positionMs ≥ min(50 %, 240 s)), so `ignoreScrobble` is set when our
 *   audible rule says no, and an audibly-qualified play whose final position is too low goes to the outbox instead.
 * - outbox: durable scrobble?submission=true (offline, a failed report, or servers without playbackReport).
 */
export function finalDelivery(opts: {
  path: 'report' | 'outbox';
  listenedMs: number;
  durationMs: number;
  positionMs: number;
  alreadyQueued: boolean;
}): { stopped: { ignoreScrobble: boolean } | null; enqueue: boolean } {
  const ok = qualifies(opts.listenedMs, opts.durationMs);
  if (opts.path === 'outbox') return { stopped: null, enqueue: ok && !opts.alreadyQueued };
  // Subsonic duration truncates fractional seconds. Navidrome compares position against its exact
  // duration, so a position right at our rounded half-way point can miss the server threshold.
  const serverThreshold = Math.min(opts.durationMs > 0 ? (opts.durationMs + 1000) / 2 : SCROBBLE_CAP_MS, SCROBBLE_CAP_MS);
  const serverWouldCount = opts.durationMs > SHORT_TRACK_MS && opts.positionMs >= serverThreshold;
  if (ok && serverWouldCount) return { stopped: { ignoreScrobble: false }, enqueue: false };
  return { stopped: { ignoreScrobble: true }, enqueue: ok && !opts.alreadyQueued };
}
