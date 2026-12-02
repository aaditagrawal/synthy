import { describe, expect, test } from 'bun:test';

import {
  AudibleClock,
  finalDelivery,
  historyDecision,
  outboxExpired,
  outboxRetryDelayMs,
  qualifies,
  scrobbleThresholdMs,
} from './scrobbleRules';

describe('scrobbleThresholdMs', () => {
  test('half the track, capped at 240 s', () => {
    expect(scrobbleThresholdMs(200_000)).toBe(100_000);
    expect(scrobbleThresholdMs(600_000)).toBe(240_000);
    expect(scrobbleThresholdMs(480_000)).toBe(240_000);
  });

  test('tracks of 30 s or less never qualify', () => {
    expect(scrobbleThresholdMs(30_000)).toBeNull();
    expect(scrobbleThresholdMs(20_000)).toBeNull();
    expect(qualifies(20_000, 20_000)).toBe(false);
    expect(scrobbleThresholdMs(31_000)).toBe(15_500);
  });

  test('unknown duration uses the 240 s cap', () => {
    expect(scrobbleThresholdMs(0)).toBe(240_000);
    expect(scrobbleThresholdMs(Number.NaN)).toBe(240_000);
  });
});

describe('AudibleClock', () => {
  test('counts only while audible, at most 1 s per tick', () => {
    const c = new AudibleClock();
    c.tick(0, true);
    c.tick(250, true);
    c.tick(500, true);
    expect(c.listenedMs).toBe(500);
    c.tick(5_500, true); // JS thread stalled: capped
    expect(c.listenedMs).toBe(1_500);
    c.tick(5_750, false);
    c.tick(9_000, false);
    c.tick(9_250, true); // first audible tick after a pause adds nothing
    c.tick(9_500, true);
    expect(c.listenedMs).toBe(1_750);
  });

  test('pauseGap drops the elapsed gap (seek)', () => {
    const c = new AudibleClock(1_000);
    c.tick(0, true);
    c.pauseGap();
    c.tick(800, true);
    expect(c.listenedMs).toBe(1_000);
  });

  test('scales with playback rate', () => {
    const c = new AudibleClock();
    c.tick(0, true, 2);
    c.tick(250, true, 2);
    expect(c.listenedMs).toBe(500);
  });
});

describe('historyDecision (b.2)', () => {
  test('short non-skip listens are not recorded', () => {
    expect(historyDecision(5_000, 200_000, 'transition')).toBeNull();
    expect(historyDecision(5_000, 200_000, 'replaced')).toBeNull();
  });

  test('deliberate skips are recorded as skipped, errors are not', () => {
    expect(historyDecision(5_000, 200_000, 'skip')).toEqual({ completed: false, skipped: true });
    expect(historyDecision(5_000, 200_000, 'skip', true)).toBeNull();
    expect(historyDecision(5_000, 200_000, 'error')).toBeNull();
  });

  test('completed once the scrobble threshold is reached', () => {
    expect(historyDecision(40_000, 200_000, 'skip')).toEqual({ completed: false, skipped: false });
    expect(historyDecision(100_000, 200_000, 'transition')).toEqual({ completed: true, skipped: false });
    expect(historyDecision(250_000, 900_000, 'ended')).toEqual({ completed: true, skipped: false });
  });
});

describe('outbox', () => {
  test('backoff doubles from 30 s and caps at 6 h', () => {
    expect(outboxRetryDelayMs(1)).toBe(30_000);
    expect(outboxRetryDelayMs(2)).toBe(60_000);
    expect(outboxRetryDelayMs(3)).toBe(120_000);
    expect(outboxRetryDelayMs(30)).toBe(6 * 3_600_000);
  });

  test('entries older than 14 days expire', () => {
    const now = Date.UTC(2026, 9, 25);
    expect(outboxExpired(now - 13 * 86_400_000, now)).toBe(false);
    expect(outboxExpired(now - 15 * 86_400_000, now)).toBe(true);
    expect(outboxExpired(0, now)).toBe(true);
  });
});

describe('finalDelivery', () => {
  const base = { durationMs: 200_000, alreadyQueued: false };

  test('report path: the server counts a qualified play from stopped', () => {
    expect(finalDelivery({ ...base, path: 'report', listenedMs: 120_000, positionMs: 190_000 })).toEqual({
      stopped: { ignoreScrobble: false },
      enqueue: false,
    });
  });

  test('report path: a seek to the end without listening does not count', () => {
    expect(finalDelivery({ ...base, path: 'report', listenedMs: 10_000, positionMs: 199_000 })).toEqual({
      stopped: { ignoreScrobble: true },
      enqueue: false,
    });
  });

  test('report path: listened enough but the final position is low -> outbox, server ignores', () => {
    expect(finalDelivery({ ...base, path: 'report', listenedMs: 150_000, positionMs: 5_000 })).toEqual({
      stopped: { ignoreScrobble: true },
      enqueue: true,
    });
  });

  test('rounded Subsonic duration cannot make a half-way stop miss Navidrome counting', () => {
    expect(finalDelivery({ path: 'report', durationMs: 228_000, listenedMs: 114_000,
      positionMs: 114_000, alreadyQueued: false })).toEqual({ stopped: { ignoreScrobble: true }, enqueue: true });
    expect(finalDelivery({ path: 'report', durationMs: 228_000, listenedMs: 114_500,
      positionMs: 114_500, alreadyQueued: false })).toEqual({ stopped: { ignoreScrobble: false }, enqueue: false });
  });

  test('outbox path never reports and never enqueues twice', () => {
    expect(finalDelivery({ ...base, path: 'outbox', listenedMs: 150_000, positionMs: 0 })).toEqual({
      stopped: null,
      enqueue: true,
    });
    expect(
      finalDelivery({ ...base, path: 'outbox', listenedMs: 150_000, positionMs: 0, alreadyQueued: true }),
    ).toEqual({ stopped: null, enqueue: false });
  });

  test('short tracks never count on either path', () => {
    expect(finalDelivery({ path: 'report', durationMs: 20_000, listenedMs: 20_000, positionMs: 20_000, alreadyQueued: false })).toEqual({
      stopped: { ignoreScrobble: true },
      enqueue: false,
    });
  });
});
