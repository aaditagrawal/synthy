import { describe, expect, test } from 'bun:test';

import { dayKey, dayLabel, groupByDay, historyQueue, historySubtitle, indexOfEntry, playsLabel, timeOfDay } from './history';

const now = new Date(2026, 9, 25, 15, 30).getTime(); // Sun Oct 25 2026, 15:30 local

describe('day labels', () => {
  test('today, yesterday, weekday, date, date with year', () => {
    expect(dayLabel(new Date(2026, 9, 25, 0, 1).getTime(), now)).toBe('Today');
    expect(dayLabel(new Date(2026, 9, 24, 23, 59).getTime(), now)).toBe('Yesterday');
    expect(dayLabel(new Date(2026, 9, 19, 12).getTime(), now)).toBe('Monday');
    expect(dayLabel(new Date(2026, 9, 18, 12).getTime(), now)).toBe('Sun, Oct 18');
    expect(dayLabel(new Date(2025, 11, 31, 12).getTime(), now)).toBe('Wed, Dec 31, 2025');
  });
  test('a timestamp in the future still reads Today', () => {
    expect(dayLabel(now + 60_000, now)).toBe('Today');
  });
  test('dayKey is the local calendar day', () => {
    expect(dayKey(new Date(2026, 0, 5, 23, 59).getTime())).toBe('2026-01-05');
  });
});

describe('time of day', () => {
  test('24 h', () => {
    expect(timeOfDay(new Date(2026, 9, 25, 9, 5).getTime())).toBe('09:05');
    expect(timeOfDay(new Date(2026, 9, 25, 23, 59).getTime())).toBe('23:59');
  });
  test('12 h', () => {
    expect(timeOfDay(new Date(2026, 9, 25, 0, 7).getTime(), true)).toBe('12:07 AM');
    expect(timeOfDay(new Date(2026, 9, 25, 12, 0).getTime(), true)).toBe('12:00 PM');
    expect(timeOfDay(new Date(2026, 9, 25, 14, 5).getTime(), true)).toBe('2:05 PM');
  });
});

describe('groupByDay', () => {
  const at = (d: number, h: number) => new Date(2026, 9, d, h).getTime();
  const entries = [
    { id: 1, playedAt: at(25, 14) },
    { id: 2, playedAt: at(25, 9) },
    { id: 3, playedAt: at(24, 22) },
    { id: 4, playedAt: at(20, 8) },
  ];
  const key = (e: { id: number }) => `h:${e.id}`;

  test('headers per local day with counts and running entry indexes', () => {
    const items = groupByDay(entries, (e) => e.playedAt, key, now);
    expect(items.map((i) => (i.type === 'day' ? `${i.label}:${i.count}` : `${i.key}@${i.index}`))).toEqual([
      'Today:2',
      'h:1@0',
      'h:2@1',
      'Yesterday:1',
      'h:3@2',
      'Tuesday:1',
      'h:4@3',
    ]);
    expect(items.filter((i) => i.type === 'day').every((i) => i.type === 'day' && !i.partial)).toBe(true);
  });

  test('partialTail flags only the last header', () => {
    const items = groupByDay(entries, (e) => e.playedAt, key, now, { partialTail: true });
    const headers = items.filter((i) => i.type === 'day');
    expect(headers.map((h) => h.type === 'day' && h.partial)).toEqual([false, false, true]);
  });

  test('drops repeated keys from overlapping pages and unparseable times', () => {
    const items = groupByDay([...entries.slice(0, 2), entries[1], { id: 9, playedAt: Number.NaN }], (e) => e.playedAt, key, now);
    expect(items.map((i) => i.key)).toEqual(['day:2026-10-25', 'h:1', 'h:2']);
    const head = items[0];
    expect(head.type === 'day' && head.count).toBe(2);
  });

  test('empty input gives no headers', () => {
    expect(groupByDay([], (e: { t: number }) => e.t, () => 'x', now, { partialTail: true })).toEqual([]);
  });
});

describe('copy', () => {
  test('playsLabel', () => {
    expect(playsLabel(1)).toBe('1 play');
    expect(playsLabel(0)).toBe('0 plays');
    expect(playsLabel(2000)).toBe('2,000 plays');
  });
  test('historySubtitle marks deliberate skips', () => {
    expect(historySubtitle({ skipped: false }, 'The Weeknd')).toBe('The Weeknd');
    expect(historySubtitle({ skipped: true }, 'The Weeknd')).toBe('Skipped · The Weeknd');
    expect(historySubtitle({ skipped: true }, '')).toBe('Skipped');
  });
  test('historySubtitle leads with the time played', () => {
    expect(historySubtitle({ skipped: false }, 'Low', '14:05')).toBe('14:05 · Low');
    expect(historySubtitle({ skipped: true }, 'Low', '2:05 PM')).toBe('2:05 PM · Skipped · Low');
    expect(historySubtitle({ skipped: false }, '', '09:00')).toBe('09:00');
  });
});

describe('historyQueue', () => {
  test('collapses back-to-back repeats and remaps the start', () => {
    expect(historyQueue(['a', 'a', 'b', 'a', 'c', 'c'], 4)).toEqual({ ids: ['a', 'b', 'a', 'c'], index: 3 });
    expect(historyQueue(['a', 'a', 'b'], 1)).toEqual({ ids: ['a', 'b'], index: 0 });
    expect(historyQueue(['a', 'b'], 0)).toEqual({ ids: ['a', 'b'], index: 0 });
  });
  test('out-of-range start clamps', () => {
    expect(historyQueue(['a', 'b'], 7).index).toBe(0);
    expect(historyQueue([], 0)).toEqual({ ids: [], index: 0 });
  });
  test('indexOfEntry', () => {
    expect(indexOfEntry([{ id: 5 }, { id: 3 }], 3)).toBe(1);
    expect(indexOfEntry([{ id: 5 }], 4)).toBe(-1);
  });
});
