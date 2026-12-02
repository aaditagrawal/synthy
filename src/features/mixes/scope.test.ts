import { describe, expect, test } from 'bun:test';

import { eachWhenIdle } from './idle';
import { scopeLabel } from './scope';

describe('mix scope caption (W13)', () => {
  test('labels', () => {
    expect(scopeLabel({ offline: true, count: 1, folderSelected: false })).toBe('Offline · only your 1 downloaded song');
    expect(scopeLabel({ offline: false, count: 2044, folderSelected: false })).toBe('Whole library · 2,044 songs');
    expect(scopeLabel({ offline: false, count: 3, folderSelected: true })).toBe('Selected music folder · 3 songs');
  });
});

describe('eachWhenIdle (PERF-02)', () => {
  test('visits every item across idle slices, in order', async () => {
    const seen: number[] = [];
    const items = Array.from({ length: 50 }, (_, i) => i);
    eachWhenIdle(items, (n) => seen.push(n), 0);
    await new Promise((r) => setTimeout(r, 200));
    expect(seen).toEqual(items);
  });
  test('cancel stops before the remaining slices', async () => {
    const seen: number[] = [];
    const job = eachWhenIdle([1, 2, 3, 4], (n) => seen.push(n), 0);
    job.cancel();
    await new Promise((r) => setTimeout(r, 50));
    expect(seen).toEqual([]);
  });
});
