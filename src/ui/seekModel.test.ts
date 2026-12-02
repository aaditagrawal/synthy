import { describe, expect, test } from 'bun:test';

import {
  clamp01,
  fractionFromX,
  fractionOf,
  holdResolved,
  seekAccessibilityValue,
  secondsAt,
  SCRUB_LABEL_MAX_HZ,
  seekStep,
  shouldEmitScrubLabel,
  spokenTime,
  stepSeek,
  timeLabels,
  wholeSecondChanged,
} from './seekModel';

describe('fractions', () => {
  test('clamp01 bounds and NaN', () => {
    expect(clamp01(-1)).toBe(0);
    expect(clamp01(0.4)).toBe(0.4);
    expect(clamp01(3)).toBe(1);
    expect(clamp01(Number.NaN)).toBe(0);
  });

  test('fractionOf handles unknown duration', () => {
    expect(fractionOf(30, 120)).toBe(0.25);
    expect(fractionOf(30, 0)).toBe(0);
    expect(fractionOf(500, 120)).toBe(1);
  });

  test('fractionFromX clamps to the track', () => {
    expect(fractionFromX(50, 200)).toBe(0.25);
    expect(fractionFromX(-10, 200)).toBe(0);
    expect(fractionFromX(260, 200)).toBe(1);
    expect(fractionFromX(10, 0)).toBe(0);
  });

  test('secondsAt maps back to time', () => {
    expect(secondsAt(0.5, 200)).toBe(100);
    expect(secondsAt(2, 200)).toBe(200);
    expect(secondsAt(0.5, -1)).toBe(0);
  });

  test('wholeSecondChanged', () => {
    expect(wholeSecondChanged(1.2, 1.9)).toBe(false);
    expect(wholeSecondChanged(1.9, 2.0)).toBe(true);
  });
});

describe('accessibility steps', () => {
  test('step is 5 % clamped to 5..30 s', () => {
    expect(seekStep(60)).toBe(5);
    expect(seekStep(230)).toBe(12);
    expect(seekStep(3600)).toBe(30);
    expect(seekStep(0)).toBe(0);
  });

  test('stepSeek stays inside the track', () => {
    expect(stepSeek(10, 230, 1)).toBe(22);
    expect(stepSeek(3, 230, -1)).toBe(0);
    expect(stepSeek(225, 230, 1)).toBe(230);
  });

  test('spoken values', () => {
    expect(spokenTime(84)).toBe('1 minute 24 seconds');
    expect(spokenTime(0)).toBe('0 seconds');
    expect(spokenTime(3661)).toBe('1 hour 1 minute 1 second');
    expect(seekAccessibilityValue(84, 230)).toBe('1 minute 24 seconds of 3 minutes 50 seconds');
    expect(seekAccessibilityValue(12, 0)).toBe('12 seconds');
  });
});

describe('hold after release', () => {
  test('resolves when caught up or timed out', () => {
    expect(holdResolved(100, 98, 200)).toBe(false);
    expect(holdResolved(100, 99, 200)).toBe(true);
    expect(holdResolved(100, 20, 2100)).toBe(true);
    expect(holdResolved(100, 20, 300, { maxHoldMs: 250 })).toBe(true);
  });
});

describe('time labels', () => {
  test('total mode', () => {
    expect(timeLabels(84, 230)).toEqual({ elapsed: '1:24', end: '3:50' });
  });

  test('remaining mode adds up to the total', () => {
    expect(timeLabels(50, 241, 'remaining')).toEqual({ elapsed: '0:50', end: '-3:11' });
    expect(timeLabels(241, 241, 'remaining')).toEqual({ elapsed: '4:01', end: '0:00' });
  });

  test('clamps past the end and handles unknown duration honestly', () => {
    expect(timeLabels(999, 230).elapsed).toBe('3:50');
    expect(timeLabels(42, 0)).toEqual({ elapsed: '0:42', end: '–:––' });
  });
});

describe('scrub label cadence (PERF-10)', () => {
  // The audit's reproduction: 60 gesture events at ~60 Hz sweeping a 180 s track across a 240 pt slider.
  function sweep(events: number, frameMs: number) {
    let lastSec = Math.floor(secondsAt(fractionFromX(0, 240), 180));
    let lastEmit = 0;
    let emitted = 0;
    for (let i = 1; i <= events; i++) {
      const now = i * frameMs;
      const sec = secondsAt(fractionFromX((240 * i) / events, 240), 180);
      if (shouldEmitScrubLabel(sec, lastSec, now, lastEmit)) {
        lastSec = Math.floor(sec);
        lastEmit = now;
        emitted++;
      }
    }
    return emitted;
  }

  test('a one-second sweep sends at most 10 label updates', () => {
    expect(sweep(60, 1000 / 60)).toBeLessThanOrEqual(SCRUB_LABEL_MAX_HZ);
    expect(sweep(60, 1000 / 60)).toBeGreaterThan(0);
  });

  test('slow drags still update every new second', () => {
    expect(shouldEmitScrubLabel(12.2, 11, 1000, 500)).toBe(true);
    expect(shouldEmitScrubLabel(11.9, 11, 1000, 500)).toBe(false);
  });

  test('a new second inside the interval waits', () => {
    expect(shouldEmitScrubLabel(40, 10, 1050, 1000)).toBe(false);
    expect(shouldEmitScrubLabel(40, 10, 1100, 1000)).toBe(true);
  });
});
