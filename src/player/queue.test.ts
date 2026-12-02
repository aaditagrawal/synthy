import { describe, expect, test } from 'bun:test';

import {
  append,
  assertInvariants,
  behindIndices,
  clearUpcoming,
  createIdGen,
  createQueue,
  cycleRepeatMode,
  EMPTY_QUEUE,
  fisherYates,
  fromItems,
  insertNext,
  makeItems,
  move,
  nextIndex,
  previousIndex,
  removeAt,
  setRepeat,
  setShuffle,
  skipTo,
  snapshotForSave,
  upcomingIndices,
  type QueueModel,
} from './queue';

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const songs = (n: number) => Array.from({ length: n }, (_, i) => `s${i}`);
const ids = (m: QueueModel) => m.items.map((it) => it.songId);

describe('createQueue', () => {
  test('ordered queue starts at the requested index', () => {
    const m = createQueue(songs(5), { startIndex: 2 }, createIdGen('t'));
    assertInvariants(m);
    expect(ids(m)).toEqual(['s0', 's1', 's2', 's3', 's4']);
    expect(m.index).toBe(2);
    expect(m.shuffle).toBe(false);
  });

  test('empty input gives an empty queue with index -1', () => {
    const m = createQueue([], { repeat: 'all' }, createIdGen('t'));
    assertInvariants(m);
    expect(m.index).toBe(-1);
    expect(m.repeat).toBe('all');
  });

  test('whole-tape shuffle starts at the permutation head and keeps every occurrence', () => {
    const m = createQueue(songs(20), { shuffle: true }, createIdGen('t'), mulberry32(1));
    assertInvariants(m);
    expect(m.index).toBe(0);
    expect([...ids(m)].sort()).toEqual([...songs(20)].sort());
    // With repeat off, walking next from the head plays every occurrence exactly once.
    let cur: QueueModel = m;
    const played = [cur.items[cur.index].occurrenceId];
    for (;;) {
      const n = nextIndex(cur, true);
      if (n === null) break;
      cur = skipTo(cur, n);
      played.push(cur.items[cur.index].occurrenceId);
    }
    expect(new Set(played).size).toBe(20);
  });

  test('row tap with shuffle plays the tapped song first', () => {
    const m = createQueue(songs(10), { shuffle: true, startIndex: 7 }, createIdGen('t'), mulberry32(3));
    assertInvariants(m);
    expect(m.items[0].songId).toBe('s7');
    expect(m.index).toBe(0);
  });

  test('duplicate songs are distinct occurrences', () => {
    const m = createQueue(['a', 'a', 'b'], {}, createIdGen('t'));
    assertInvariants(m);
    expect(new Set(m.items.map((it) => it.occurrenceId)).size).toBe(3);
  });
});

describe('fisherYates', () => {
  test('is uniform enough over 3 elements', () => {
    const rng = mulberry32(42);
    const counts = new Map<string, number>();
    for (let i = 0; i < 60000; i++) {
      const k = fisherYates([1, 2, 3], rng).join('');
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    expect(counts.size).toBe(6);
    for (const c of counts.values()) expect(Math.abs(c - 10000)).toBeLessThan(500);
  });
});

describe('navigation and repeat', () => {
  const gen = createIdGen('n');
  const base = createQueue(songs(3), {}, gen);

  test('next and previous without repeat', () => {
    expect(nextIndex(base, true)).toBe(1);
    const last = skipTo(base, 2);
    expect(nextIndex(last, true)).toBeNull();
    expect(nextIndex(last, false)).toBeNull();
    expect(previousIndex(base)).toBe(0);
    expect(previousIndex(last)).toBe(1);
  });

  test('repeat all wraps both ways', () => {
    const m = setRepeat(skipTo(base, 2), 'all');
    expect(nextIndex(m, true)).toBe(0);
    expect(previousIndex(skipTo(m, 0))).toBe(2);
  });

  test('repeat one replays on natural end but user Next moves on', () => {
    const m = setRepeat(skipTo(base, 1), 'one');
    expect(nextIndex(m, true)).toBe(1);
    expect(nextIndex(m, false)).toBe(2);
    expect(nextIndex(skipTo(m, 2), false)).toBeNull();
  });

  test('cycleRepeatMode cycles off -> all -> one -> off', () => {
    expect(cycleRepeatMode('off')).toBe('all');
    expect(cycleRepeatMode('all')).toBe('one');
    expect(cycleRepeatMode('one')).toBe('off');
  });

  test('upcoming and behind windows', () => {
    const m = skipTo(createQueue(songs(12), {}, gen), 5);
    expect(upcomingIndices(m, 8)).toEqual([6, 7, 8, 9, 10, 11]);
    expect(behindIndices(m, 2)).toEqual([3, 4]);
    expect(behindIndices(skipTo(m, 0), 2)).toEqual([]);
    const all = setRepeat(skipTo(m, 10), 'all');
    expect(upcomingIndices(all, 8)).toEqual([11, 0, 1, 2, 3, 4, 5, 6]);
    // A tiny repeat-all queue only lists one lap.
    const tiny = setRepeat(createQueue(['x', 'y'], {}, gen), 'all');
    expect(upcomingIndices(tiny, 8)).toEqual([1, 0]);
  });
});

describe('shuffle toggling', () => {
  test('on keeps the current item first; off restores the original order', () => {
    const gen = createIdGen('s');
    const m0 = skipTo(createQueue(songs(8), {}, gen), 3);
    const on = setShuffle(m0, true, mulberry32(7));
    assertInvariants(on);
    expect(on.index).toBe(0);
    expect(on.items[0].songId).toBe('s3');
    expect([...ids(on)].sort()).toEqual([...songs(8)].sort());
    const moved = skipTo(on, 4);
    const off = setShuffle(moved, false);
    assertInvariants(off);
    expect(ids(off)).toEqual(songs(8));
    expect(off.items[off.index].occurrenceId).toBe(moved.items[4].occurrenceId);
  });

  test('items added while shuffled survive turning shuffle off', () => {
    const gen = createIdGen('s');
    const on = setShuffle(createQueue(songs(4), { startIndex: 1 }, gen), true, mulberry32(9));
    const withNext = insertNext(on, makeItems(['n1'], gen));
    const withAppend = append(withNext, makeItems(['z'], gen));
    assertInvariants(withAppend);
    const off = setShuffle(withAppend, false);
    assertInvariants(off);
    // Play next lands right after the song that was current in unshuffled order; append lands at the end.
    expect(ids(off)).toEqual(['s0', 's1', 'n1', 's2', 's3', 'z']);
  });
});

describe('play next', () => {
  test('successive play next keep the chosen order', () => {
    const gen = createIdGen('p');
    let m = createQueue(songs(4), { startIndex: 1 }, gen);
    m = insertNext(m, makeItems(['a'], gen));
    m = insertNext(m, makeItems(['b', 'c'], gen));
    m = insertNext(m, makeItems(['d'], gen));
    assertInvariants(m);
    expect(ids(m)).toEqual(['s0', 's1', 'a', 'b', 'c', 'd', 's2', 's3']);
  });

  test('the group resets once playback passes it', () => {
    const gen = createIdGen('p');
    let m = createQueue(songs(4), { startIndex: 0 }, gen);
    m = insertNext(m, makeItems(['a'], gen));
    m = skipTo(m, 2); // past 'a'
    m = insertNext(m, makeItems(['b'], gen));
    expect(ids(m)).toEqual(['s0', 'a', 's1', 'b', 's2', 's3']);
  });

  test('play next on an empty queue loads it', () => {
    const gen = createIdGen('p');
    const m = insertNext(EMPTY_QUEUE, makeItems(['a', 'b'], gen));
    assertInvariants(m);
    expect(ids(m)).toEqual(['a', 'b']);
    expect(m.index).toBe(0);
  });
});

describe('edits', () => {
  const gen = createIdGen('e');

  test('removing before the current item shifts the index', () => {
    const m = skipTo(createQueue(songs(5), {}, gen), 3);
    const r = removeAt(m, 1);
    assertInvariants(r.model);
    expect(r.currentRemoved).toBe(false);
    expect(r.model.index).toBe(2);
    expect(r.model.items[2].songId).toBe('s3');
  });

  test('removing the current item selects the next one, or the new last', () => {
    const m = skipTo(createQueue(songs(3), {}, gen), 1);
    const r = removeAt(m, 1);
    expect(r.currentRemoved).toBe(true);
    expect(r.model.items[r.model.index].songId).toBe('s2');
    const last = removeAt(skipTo(m, 2), 2);
    expect(last.model.items[last.model.index].songId).toBe('s1');
    const only = removeAt(createQueue(['x'], {}, gen), 0);
    assertInvariants(only.model);
    expect(only.model.index).toBe(-1);
  });

  test('removing a repeated song removes only that occurrence', () => {
    const m = createQueue(['a', 'b', 'a'], {}, gen);
    const r = removeAt(m, 2);
    expect(ids(r.model)).toEqual(['a', 'b']);
    expect(r.model.items[0].occurrenceId).toBe(m.items[0].occurrenceId);
  });

  test('move keeps the current occurrence current', () => {
    const m = skipTo(createQueue(songs(5), {}, gen), 2);
    const a = move(m, 4, 0);
    assertInvariants(a);
    expect(ids(a)).toEqual(['s4', 's0', 's1', 's2', 's3']);
    expect(a.items[a.index].songId).toBe('s2');
    const b = move(m, 2, 4);
    expect(b.index).toBe(4);
    expect(b.items[4].songId).toBe('s2');
  });

  test('clearUpcoming keeps history and the current item', () => {
    const m = setShuffle(skipTo(createQueue(songs(6), {}, gen), 2), true, mulberry32(5));
    const c = clearUpcoming(skipTo(m, 2));
    assertInvariants(c);
    expect(c.items.length).toBe(3);
  });

  test('snapshotForSave returns the complete traversal from its head', () => {
    const m = skipTo(createQueue(songs(4), {}, gen), 2);
    expect(snapshotForSave(m)).toEqual({ songIds: songs(4), index: 2 });
  });
});

describe('fromItems', () => {
  test('drops invalid and duplicate occurrences and clamps the index', () => {
    const m = fromItems(
      [
        { occurrenceId: 'a', songId: 's1' },
        { occurrenceId: 'a', songId: 's2' },
        { occurrenceId: '', songId: 's3' },
        { occurrenceId: 'b', songId: 's4' },
      ],
      9,
    );
    assertInvariants(m);
    expect(m.items.map((it) => it.occurrenceId)).toEqual(['a', 'b']);
    expect(m.index).toBe(1);
  });

  test('rejects an original order that is not a permutation', () => {
    const items = [
      { occurrenceId: 'a', songId: 's1' },
      { occurrenceId: 'b', songId: 's2' },
    ];
    const m = fromItems(items, 0, { shuffle: true, original: ['a', 'zz'] });
    assertInvariants(m);
    expect(m.original).toEqual(['a', 'b']);
    const ok = fromItems(items, 0, { shuffle: true, original: ['b', 'a'] });
    expect(ok.original).toEqual(['b', 'a']);
  });
});

describe('randomised invariants', () => {
  test('a long random edit sequence never breaks the model', () => {
    const rng = mulberry32(2024);
    const gen = createIdGen('r');
    let m: QueueModel = createQueue(songs(10), { startIndex: 3 }, gen);
    for (let step = 0; step < 4000; step++) {
      const op = Math.floor(rng() * 9);
      const n = m.items.length;
      const pick = () => Math.floor(rng() * Math.max(1, n));
      switch (op) {
        case 0:
          m = insertNext(m, makeItems([`x${step}`], gen));
          break;
        case 1:
          m = append(m, makeItems([`y${step}`, `y${step}b`], gen));
          break;
        case 2:
          if (n > 0) m = removeAt(m, pick()).model;
          break;
        case 3:
          if (n > 0) m = move(m, pick(), pick());
          break;
        case 4:
          m = setShuffle(m, !m.shuffle, rng);
          break;
        case 5:
          if (n > 0) m = skipTo(m, pick());
          break;
        case 6:
          m = setRepeat(m, cycleRepeatMode(m.repeat));
          break;
        case 7: {
          const nx = nextIndex(m, rng() < 0.5);
          if (nx !== null) m = skipTo(m, nx);
          break;
        }
        case 8:
          if (rng() < 0.1) m = clearUpcoming(m);
          break;
      }
      assertInvariants(m);
    }
  });
});
