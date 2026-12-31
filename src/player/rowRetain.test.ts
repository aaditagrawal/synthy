import { expect, test } from 'bun:test';

import { RETAIN_AHEAD, RETAIN_BEHIND, retainedSongIds } from './rowRetain';

const model = (n: number, index: number) => ({
  index,
  items: Array.from({ length: n }, (_, i) => ({ songId: `s${i}`, occurrenceId: `o${i}` })),
});

test('the row-cache prune keeps a bounded window around the current index, not the whole queue', () => {
  const keep = retainedSongIds(model(50_000, 25_000) as never, ['auto1']);
  expect(keep.size).toBe(RETAIN_BEHIND + RETAIN_AHEAD + 1 + 1);
  expect(keep.has('s25000')).toBe(true);
  expect(keep.has(`s${25_000 - RETAIN_BEHIND}`)).toBe(true);
  expect(keep.has(`s${25_000 - RETAIN_BEHIND - 1}`)).toBe(false);
  expect(keep.has(`s${25_000 + RETAIN_AHEAD}`)).toBe(true);
  expect(keep.has(`s${25_000 + RETAIN_AHEAD + 1}`)).toBe(false);
  expect(keep.has('auto1')).toBe(true);
});

test('clamps at both ends and for an empty queue', () => {
  expect(retainedSongIds(model(10, -1) as never).size).toBe(10);
  expect(retainedSongIds(model(10, 9) as never).size).toBe(10);
  expect(retainedSongIds(model(0, -1) as never).size).toBe(0);
});
