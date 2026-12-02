import { describe, expect, test } from 'bun:test';

import { marqueeKeyframes, needsMarquee, planMarquee } from './marqueeModel';

describe('needsMarquee', () => {
  test('only scrolls real overflow', () => {
    expect(needsMarquee(200, 300)).toBe(false);
    expect(needsMarquee(300.4, 300)).toBe(false);
    expect(needsMarquee(320, 300)).toBe(true);
    expect(needsMarquee(320, 0)).toBe(false);
  });
});

describe('planMarquee', () => {
  test('fitting text does not scroll', () => {
    expect(planMarquee({ textWidth: 100, containerWidth: 200, gap: 40, speed: 30, pauseMs: 1500 }).scroll).toBe(false);
  });

  test('overflowing text scrolls one copy plus the gap per loop', () => {
    const plan = planMarquee({ textWidth: 260, containerWidth: 200, gap: 40, speed: 30, pauseMs: 2000 });
    expect(plan.scroll).toBe(true);
    expect(plan.distance).toBe(300);
    expect(plan.durationMs).toBe(12000);
    expect(plan.pauseFraction).toBeCloseTo(2000 / 12000, 5);
  });

  test('zero speed never scrolls', () => {
    expect(planMarquee({ textWidth: 260, containerWidth: 200, gap: 40, speed: 0, pauseMs: 0 }).scroll).toBe(false);
  });
});

describe('marqueeKeyframes', () => {
  test('rests then slides to -distance', () => {
    const plan = planMarquee({ textWidth: 260, containerWidth: 200, gap: 40, speed: 30, pauseMs: 2000 });
    const frames = marqueeKeyframes(plan);
    expect(Object.keys(frames)).toEqual(['0%', '16.67%', '100%']);
    expect(frames['16.67%'].transform[0].translateX).toBe(0);
    expect(frames['100%'].transform[0].translateX).toBe(-300);
  });

  test('no pause frame without a pause', () => {
    const plan = planMarquee({ textWidth: 260, containerWidth: 200, gap: 40, speed: 30, pauseMs: 0 });
    expect(Object.keys(marqueeKeyframes(plan))).toEqual(['0%', '100%']);
  });
});
