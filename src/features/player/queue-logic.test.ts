import { describe, expect, test } from 'bun:test';

import { PLAYLIST_MAX_SONGS } from '@/features/detail/playlistEdit';

import { autoplayHeader } from './np-logic';
import {
  autoScrollStep,
  autoSubtitleText,
  continuationOrigin,
  formatCountdown,
  moveItem,
  nearestSpeedStep,
  occurrenceIndex,
  planDrag,
  PLAYLIST_WRITE_CAP,
  repeatLabel,
  resolveDragMove,
  shiftForRow,
  sleepPresetLabel,
  SPEED_STEPS,
  stepMove,
  upcoming,
} from './queueOps';

/** Mirrors src/player/queue.ts `move` (array move, clamped) so tests check the final order. */
function applyMove(ids: string[], m: { from: number; to: number } | null): string[] {
  return m ? moveItem(ids, m.from, m.to) : ids;
}

const ids = (n: number) => Array.from({ length: n }, (_, i) => `o${i}`);

describe('drag plan → player.move', () => {
  test('down and up within upcoming map to absolute indexes', () => {
    const q = ids(8); // current = 2, upcoming o3..o7
    const snap = q.slice(3);
    const down = planDrag(snap, 0, 3)!; // o3 after o6
    const m = resolveDragMove(q, 2, down);
    expect(m).toEqual({ from: 3, to: 6 });
    expect(applyMove(q, m)).toEqual(['o0', 'o1', 'o2', 'o4', 'o5', 'o6', 'o3', 'o7']);

    const up = planDrag(snap, 4, 0)!; // o7 to the top of upcoming
    const m2 = resolveDragMove(q, 2, up);
    expect(m2).toEqual({ from: 7, to: 3 });
    expect(applyMove(q, m2)).toEqual(['o0', 'o1', 'o2', 'o7', 'o3', 'o4', 'o5', 'o6']);
  });

  test('every from/to pair yields the same order as moving the snapshot', () => {
    const q = ids(7);
    const current = 1;
    const snap = q.slice(current + 1);
    for (let f = 0; f < snap.length; f++) {
      for (let t = 0; t < snap.length; t++) {
        const plan = planDrag(snap, f, t);
        if (f === t) {
          expect(plan).toBeNull();
          continue;
        }
        const out = applyMove(q, resolveDragMove(q, current, plan!));
        expect(out).toEqual([...q.slice(0, current + 1), ...moveItem(snap, f, t)]);
      }
    }
  });

  test('duplicate songs are distinct occurrences', () => {
    const q = [
      { occurrenceId: 'a1', songId: 'A' },
      { occurrenceId: 'b1', songId: 'B' },
      { occurrenceId: 'a2', songId: 'A' },
      { occurrenceId: 'a3', songId: 'A' },
    ];
    const occ = q.map((x) => x.occurrenceId);
    const plan = planDrag(occ.slice(1), 2, 0)!; // a3 right after the current a1
    expect(applyMove(occ, resolveDragMove(occ, 0, plan))).toEqual(['a1', 'a3', 'b1', 'a2']);
    expect(occurrenceIndex(q, 'a2')).toBe(2);
    expect(occurrenceIndex(q, 'zz')).toBe(-1);
  });

  test('track advanced during the drag: resolved by occurrence, stays in upcoming', () => {
    const q = ids(6);
    const snap = q.slice(1); // started with current 0
    const plan = planDrag(snap, 4, 1)!; // o5 between o2 and o3 (before = o2)
    // Now o2 is playing (index 2): placing after o2 still means "next".
    const m = resolveDragMove(q, 2, plan);
    expect(applyMove(q, m)).toEqual(['o0', 'o1', 'o2', 'o5', 'o3', 'o4']);
    // The dragged item itself became current → nothing happens.
    expect(resolveDragMove(q, 5, plan)).toBeNull();
  });

  test('anchor removed during the drag falls back to the other neighbour', () => {
    const snap = ['o1', 'o2', 'o3', 'o4'];
    const plan = planDrag(snap, 3, 1)!; // o4 between o1 and o2
    const live = ['o0', 'o2', 'o3', 'o4']; // o1 removed
    expect(applyMove(live, resolveDragMove(live, 0, plan))).toEqual(['o0', 'o4', 'o2', 'o3']);
    expect(resolveDragMove(['o0', 'o3', 'o4'], 0, { dragged: 'o4', before: 'o1', after: 'o2' })).toBeNull();
    expect(resolveDragMove(['o0', 'o1'], 0, { dragged: 'gone', before: null, after: 'o1' })).toBeNull();
  });

  test('shuffle mode: indexes are traversal positions', () => {
    // In shuffle the store queue is the shuffled traversal; moving uses those positions directly.
    const traversal = ['o4', 'o0', 'o3', 'o1', 'o2'];
    const plan = planDrag(traversal.slice(1), 3, 0)!; // o2 next
    expect(applyMove(traversal, resolveDragMove(traversal, 0, plan))).toEqual(['o4', 'o2', 'o0', 'o3', 'o1']);
  });

  test('invalid plans', () => {
    expect(planDrag([], 0, 0)).toBeNull();
    expect(planDrag(['a'], 1, 0)).toBeNull();
    expect(planDrag(['a', 'b'], 0, 9)).toEqual({ dragged: 'a', before: 'b', after: null });
  });
});

describe('row shifting', () => {
  test('idle and dragged rows do not shift', () => {
    expect(shiftForRow(1, -1, 3)).toBe(0);
    expect(shiftForRow(2, 2, 4)).toBe(0);
  });
  test('rows between source and target shift toward the gap', () => {
    expect([0, 1, 2, 3, 4].map((i) => shiftForRow(i, 1, 3))).toEqual([0, 0, -1, -1, 0]);
    expect([0, 1, 2, 3, 4].map((i) => shiftForRow(i, 3, 1))).toEqual([0, 1, 1, 0, 0]);
  });
});

describe('a11y step moves', () => {
  test('bounded to upcoming', () => {
    expect(stepMove(5, 1, 2, -1)).toBeNull(); // would go onto the current item
    expect(stepMove(5, 1, 3, -1)).toEqual({ from: 3, to: 2 });
    expect(stepMove(5, 1, 4, 1)).toBeNull();
    expect(stepMove(5, 1, 2, 1)).toEqual({ from: 2, to: 3 });
    expect(stepMove(5, 1, 1, 1)).toBeNull(); // current item is not movable
  });
});

describe('auto-scroll', () => {
  test('zero in the middle, signed near edges, capped', () => {
    expect(autoScrollStep(300, 600, 80, 12)).toBe(0);
    expect(autoScrollStep(0, 600, 80, 12)).toBe(-12);
    expect(autoScrollStep(600, 600, 80, 12)).toBe(12);
    expect(autoScrollStep(560, 600, 80, 12)).toBeCloseTo(6);
    expect(autoScrollStep(-50, 600, 80, 12)).toBe(-12);
    expect(autoScrollStep(10, 0, 80, 12)).toBe(0);
  });
});

describe('labels and constants', () => {
  test('cap matches the playlist write limit', () => {
    expect(PLAYLIST_WRITE_CAP).toBe(PLAYLIST_MAX_SONGS);
  });
  test('countdown', () => {
    expect(formatCountdown(750)).toBe('12:30');
    expect(formatCountdown(5)).toBe('0:05');
    expect(formatCountdown(3725)).toBe('1:02:05');
    expect(formatCountdown(-3)).toBe('0:00');
  });
  test('speed steps', () => {
    expect(SPEED_STEPS[nearestSpeedStep(1)]).toBe(1);
    expect(SPEED_STEPS[nearestSpeedStep(1.3)]).toBe(1.25);
    expect(SPEED_STEPS[nearestSpeedStep(9)]).toBe(2);
  });
  test('repeat and sleep presets', () => {
    expect(repeatLabel('off')).toBe('Repeat off');
    expect(repeatLabel('one')).toBe('Repeat one');
    expect(sleepPresetLabel(45)).toBe('45 minutes');
    expect(sleepPresetLabel(60)).toBe('1 hour');
    expect(sleepPresetLabel(90)).toBe('1 hr 30 min');
    expect(sleepPresetLabel(120)).toBe('2 hours');
  });
  test('upcoming indexes are absolute', () => {
    const q = ids(4).map((o) => ({ occurrenceId: o, songId: o }));
    expect(upcoming(q, 1).map((x) => x.index)).toEqual([2, 3]);
  });
});

describe('continuation provenance (W24)', () => {
  test('rows name their real origin and never invent one', () => {
    expect(autoSubtitleText({ provenance: 'server-similar' }, 'Band')).toBe('Band · Similar, from your server');
    expect(autoSubtitleText({ provenance: 'library-fill' }, null)).toBe('From your library');
    expect(autoSubtitleText({ source: 'server' }, 'Band')).toBe('Band · Suggested by your server');
    expect(autoSubtitleText({}, 'Band')).toBe('Band');
    expect(autoSubtitleText({}, '')).toBeUndefined();
    expect(continuationOrigin({ label: '  Custom  ' })).toBe('Custom');
  });
  test('header claims similarity only when it is one', () => {
    expect(autoplayHeader('Seed', [{ provenance: 'library-fill' }, { provenance: 'library-fill' }])).toBe('Autoplay · from your library');
    expect(autoplayHeader('Seed', [{ provenance: 'library-fill' }, { provenance: 'server-similar' }])).toBe('Autoplay · similar to Seed');
    expect(autoplayHeader('Seed', [{}, { provenance: 'library-fill' }])).toBe('Autoplay · similar to Seed');
    expect(autoplayHeader(null)).toBe('Autoplay');
  });
});
