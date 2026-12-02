import { describe, expect, test } from 'bun:test';

import { backdropProgress, clampSnapIndex, dragHeight, releaseTarget, resolveSnapPoints, rubberband } from './sheetModel';

describe('resolveSnapPoints', () => {
  test('mixes points and percentages, sorted and unique', () => {
    expect(resolveSnapPoints(['50%', 300, 400, '100%'], 800)).toEqual([300, 400, 800]);
  });

  test('clamps to the available height and drops invalid points', () => {
    expect(resolveSnapPoints([1200, -10, 0, Number.NaN, '0%'], 700)).toEqual([700]);
    expect(resolveSnapPoints([300], 0)).toEqual([]);
  });
});

describe('rubberband and drag', () => {
  test('rubberband is damped and bounded', () => {
    expect(rubberband(0, 100)).toBe(0);
    const a = rubberband(50, 100);
    const b = rubberband(500, 100);
    expect(a).toBeGreaterThan(0);
    expect(a).toBeLessThan(50);
    expect(b).toBeGreaterThan(a);
    expect(b).toBeLessThan(100);
  });

  test('drag follows the finger inside the range', () => {
    expect(dragHeight(400, 100, 600, 0)).toBe(300);
    expect(dragHeight(400, -100, 600, 0)).toBe(500);
  });

  test('drag is damped above the tallest snap', () => {
    const h = dragHeight(600, -200, 600, 0);
    expect(h).toBeGreaterThan(600);
    expect(h).toBeLessThan(800);
  });

  test('dismissible sheets go down to 0, others are damped at the lowest snap', () => {
    expect(dragHeight(300, 500, 600, 0)).toBe(0);
    const h = dragHeight(300, 200, 600, 300);
    expect(h).toBeLessThan(300);
    expect(h).toBeGreaterThan(100);
  });
});

describe('releaseTarget', () => {
  const snaps = [300, 600];

  test('settles on the nearest snap without velocity', () => {
    expect(releaseTarget(580, 0, snaps, { dismissible: true })).toBe(1);
    expect(releaseTarget(320, 0, snaps, { dismissible: true })).toBe(0);
    expect(releaseTarget(100, 0, snaps, { dismissible: true })).toBe(-1);
  });

  test('never dismisses a non-dismissible sheet', () => {
    expect(releaseTarget(40, 0, snaps, { dismissible: false })).toBe(0);
    expect(releaseTarget(250, 3000, snaps, { dismissible: false })).toBe(0);
  });

  test('a down fling steps one snap down, an up fling one snap up', () => {
    expect(releaseTarget(590, 1500, snaps, { dismissible: true })).toBe(0);
    expect(releaseTarget(300, 1500, snaps, { dismissible: true })).toBe(-1);
    expect(releaseTarget(310, -1500, snaps, { dismissible: true })).toBe(1);
    expect(releaseTarget(600, -1500, snaps, { dismissible: true })).toBe(1);
  });

  test('moderate velocity projects the position', () => {
    // 450 visible, moving down at 900 pt/s -> projects to ~342 -> nearest is 300.
    expect(releaseTarget(450, 900, snaps, { dismissible: true })).toBe(0);
    expect(releaseTarget(450, -900, snaps, { dismissible: true })).toBe(1);
  });

  test('no snaps means dismiss', () => {
    expect(releaseTarget(100, 0, [], { dismissible: false })).toBe(-1);
  });
});

describe('helpers', () => {
  test('backdropProgress', () => {
    expect(backdropProgress(0, 300)).toBe(0);
    expect(backdropProgress(150, 300)).toBe(0.5);
    expect(backdropProgress(600, 300)).toBe(1);
    expect(backdropProgress(100, 0)).toBe(0);
  });

  test('clampSnapIndex', () => {
    expect(clampSnapIndex(5, 2)).toBe(1);
    expect(clampSnapIndex(-1, 2)).toBe(0);
    expect(clampSnapIndex(0, 0)).toBe(-1);
  });
});
