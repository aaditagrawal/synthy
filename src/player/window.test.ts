import { describe, expect, test } from 'bun:test';

import { createIdGen, createQueue, makeItems, setRepeat, skipTo, type QueueModel } from './queue';
import {
  applyOps,
  desiredWindow,
  endedNaturally,
  planReconcile,
  type PlannedSlot,
  type WindowSlot,
} from './window';

const songs = (n: number) => Array.from({ length: n }, (_, i) => `s${i}`);
const plan = (slots: WindowSlot[], variant = 'raw'): PlannedSlot[] => slots.map((s) => ({ ...s, variant }));
const same = (s: PlannedSlot) => ({ ...s });
const keys = (slots: PlannedSlot[]) => slots.map((s) => `${s.occurrenceId}|${s.variant}`);

function window(m: QueueModel, autoplay = [] as ReturnType<typeof makeItems>) {
  const w = desiredWindow(m, autoplay);
  if (!w) throw new Error('empty');
  return { slots: plan(w.slots), current: w.current };
}

describe('desiredWindow', () => {
  const gen = createIdGen('w');

  test('2 behind, current, 8 ahead', () => {
    const m = skipTo(createQueue(songs(20), {}, gen), 5);
    const w = desiredWindow(m, [])!;
    expect(w.current).toBe(2);
    expect(w.slots.map((s) => s.songId)).toEqual(['s3', 's4', 's5', 's6', 's7', 's8', 's9', 's10', 's11', 's12', 's13']);
  });

  test('near the end, autoplay items fill the window as virtual slots (repeat off only)', () => {
    const m = skipTo(createQueue(songs(4), {}, gen), 2);
    const auto = makeItems(['a1', 'a2'], gen);
    const w = desiredWindow(m, auto)!;
    expect(w.slots.map((s) => [s.songId, s.virtual])).toEqual([
      ['s0', false],
      ['s1', false],
      ['s2', false],
      ['s3', false],
      ['a1', true],
      ['a2', true],
    ]);
    const all = desiredWindow(setRepeat(m, 'all'), auto)!;
    expect(all.slots.some((s) => s.virtual)).toBe(false);
    expect(all.slots.slice(all.current + 1).map((s) => s.songId)).toEqual(['s3', 's0', 's1', 's2']);
  });

  test('F05 repeat one keeps only real neighbours for native Next', () => {
    const m = setRepeat(skipTo(createQueue(songs(5), {}, gen), 4), 'one');
    const w = desiredWindow(m, makeItems(['a1'], gen))!;
    const ahead = w.slots.slice(w.current + 1);
    expect(ahead.map((s) => s.occurrenceId)).toEqual([]);
    const mid = desiredWindow(skipTo(m, 1), [])!;
    expect(mid.slots.slice(mid.current + 1).map((s) => s.songId)).toEqual(['s2', 's3', 's4']);
    // Sleep "end of track" disables everything ahead.
    expect(desiredWindow(m, [], { ahead: 0 })!.slots.length).toBe(w.current + 1);
  });

  test('empty queue has no window', () => {
    expect(desiredWindow(createQueue([], {}, gen), [])).toBeNull();
  });
});

describe('planReconcile', () => {
  const gen = createIdGen('r');

  test('natural transition: drop one behind (android) and append one ahead', () => {
    const m = skipTo(createQueue(songs(20), {}, gen), 5);
    const before = window(m);
    // Native advanced by one item.
    const nativeCur = before.current + 1;
    const after = window(skipTo(m, 6));
    const p = planReconcile(before.slots, nativeCur, after.slots, after.current, { editBehind: true })!;
    expect(p.ops).toEqual([{ type: 'add', slot: after.slots[after.slots.length - 1] }, { type: 'remove', index: 0 }]);
    const res = applyOps(before.slots, nativeCur, p.ops, same);
    expect(keys(res.slots)).toEqual(keys(after.slots));
    expect(res.current).toBe(after.current);
  });

  test('iOS: behind items are never touched, excess is reported', () => {
    const m = skipTo(createQueue(songs(20), {}, gen), 5);
    const before = window(m);
    const after = window(skipTo(m, 6));
    const p = planReconcile(before.slots, before.current + 1, after.slots, after.current, { editBehind: false })!;
    expect(p.ops.every((op) => op.type === 'add' || (op.type === 'remove' && op.index > before.current + 1))).toBe(true);
    expect(p.behindExcess).toBe(1);
  });

  test('play next rewrites the ahead part only', () => {
    let m = skipTo(createQueue(songs(20), {}, gen), 5);
    const before = window(m);
    m = { ...m, items: [...m.items.slice(0, 6), ...makeItems(['pn'], gen), ...m.items.slice(6)] };
    const after = window(m);
    const p = planReconcile(before.slots, before.current, after.slots, after.current, { editBehind: false })!;
    const res = applyOps(before.slots, before.current, p.ops, same);
    expect(keys(res.slots)).toEqual(keys(after.slots));
    // Removals all happen strictly after the current item.
    for (const op of p.ops) if (op.type === 'remove') expect(op.index).toBeGreaterThan(before.current);
  });

  test('a variant change (download finished) replaces only that item and the ones after it', () => {
    const m = skipTo(createQueue(songs(20), {}, gen), 5);
    const before = window(m);
    const after = { ...before, slots: before.slots.map((s, i) => (i === 5 ? { ...s, variant: 'file' } : s)) };
    const p = planReconcile(before.slots, before.current, after.slots, after.current, { editBehind: true })!;
    const removed = p.ops.filter((op) => op.type === 'remove').map((op) => (op as { index: number }).index);
    expect(Math.min(...removed)).toBe(5);
    const res = applyOps(before.slots, before.current, p.ops, same);
    expect(keys(res.slots)).toEqual(keys(after.slots));
  });

  test('android behind rewrite after a reorder', () => {
    const m = skipTo(createQueue(songs(10), {}, gen), 5);
    const before = window(m);
    const reordered = { ...m, items: [m.items[9], ...m.items.slice(0, 9)], index: 6 };
    const after = window(reordered);
    const p = planReconcile(before.slots, before.current, after.slots, after.current, { editBehind: true })!;
    const res = applyOps(before.slots, before.current, p.ops, same);
    expect(keys(res.slots)).toEqual(keys(after.slots));
    expect(res.current).toBe(after.current);
  });

  test('a different current item requires a rebuild', () => {
    const m = skipTo(createQueue(songs(10), {}, gen), 5);
    const before = window(m);
    const after = window(skipTo(m, 8));
    expect(planReconcile(before.slots, before.current, after.slots, after.current, { editBehind: true })).toBeNull();
  });

  test('repeat all wrap-around at the end of the queue', () => {
    const m = setRepeat(skipTo(createQueue(songs(5), {}, gen), 4), 'all');
    const before = window(m);
    const nativeCur = before.current + 1; // native moved into the wrapped item (queue index 0)
    expect(before.slots[nativeCur].songId).toBe('s0');
    const after = window(skipTo(m, 0));
    const p = planReconcile(before.slots, nativeCur, after.slots, after.current, { editBehind: true })!;
    const res = applyOps(before.slots, nativeCur, p.ops, same);
    expect(res.slots[res.current].songId).toBe('s0');
    expect(res.slots.slice(res.current + 1).map((s) => s.songId)).toEqual(['s1', 's2', 's3', 's4', 's0']);
  });

  test('randomised: android plans always converge to the desired window', () => {
    let seed = 7;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (let trial = 0; trial < 300; trial++) {
      const m = skipTo(createQueue(songs(30), {}, gen), Math.floor(rnd() * 30));
      const before = window(m);
      const shuffledTail = [...m.items.slice(m.index + 1)].sort(() => rnd() - 0.5);
      const shuffledHead = [...m.items.slice(0, m.index)].sort(() => rnd() - 0.5);
      const next = { ...m, items: [...shuffledHead, m.items[m.index], ...shuffledTail] };
      const after = window(next);
      const p = planReconcile(before.slots, before.current, after.slots, after.current, { editBehind: true })!;
      const res = applyOps(before.slots, before.current, p.ops, same);
      expect(keys(res.slots)).toEqual(keys(after.slots));
      expect(res.current).toBe(after.current);
      const ios = planReconcile(before.slots, before.current, after.slots, after.current, { editBehind: false })!;
      const resIos = applyOps(before.slots, before.current, ios.ops, same);
      expect(keys(resIos.slots.slice(resIos.current))).toEqual(keys(after.slots.slice(after.current)));
    }
  });
});

describe('transition heuristics', () => {
  test('endedNaturally', () => {
    expect(endedNaturally(179.2, 180)).toBe(true);
    expect(endedNaturally(60, 180)).toBe(false);
    expect(endedNaturally(10, 0)).toBe(true);
  });
});
