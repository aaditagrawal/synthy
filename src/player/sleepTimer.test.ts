import { describe, expect, test } from 'bun:test';

import { SLEEP_OFF, sleepDue, sleepFadeFactor, sleepRemainingSec, sleepTimerFor } from './sleepTimer';

describe('sleep timer', () => {
  const now = 1_000_000;

  test('minutes, end of track and off', () => {
    expect(sleepTimerFor(15, now)).toEqual({ endsAt: now + 900_000, endOfTrack: false });
    expect(sleepTimerFor('endOfTrack', now)).toEqual({ endsAt: null, endOfTrack: true });
    expect(sleepTimerFor(null, now)).toBe(SLEEP_OFF);
    expect(sleepTimerFor(-3, now)).toBe(SLEEP_OFF);
    expect(sleepTimerFor(Number.NaN, now)).toBe(SLEEP_OFF);
  });

  test('due and remaining', () => {
    const t = sleepTimerFor(1, now);
    expect(sleepDue(t, now + 59_999)).toBe(false);
    expect(sleepDue(t, now + 60_000)).toBe(true);
    expect(sleepRemainingSec(t, now + 30_500)).toBe(30);
    expect(sleepRemainingSec(sleepTimerFor('endOfTrack', now), now)).toBeNull();
    expect(sleepDue(sleepTimerFor('endOfTrack', now), now + 1e9)).toBe(false);
  });

  test('fades over the last 8 seconds', () => {
    const t = sleepTimerFor(1, now);
    expect(sleepFadeFactor(t, now)).toBe(1);
    expect(sleepFadeFactor(t, now + 56_000)).toBeCloseTo(0.5, 5);
    expect(sleepFadeFactor(t, now + 61_000)).toBe(0);
    expect(sleepFadeFactor(SLEEP_OFF, now)).toBe(1);
  });
});
