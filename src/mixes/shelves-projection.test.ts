import { expect, test } from 'bun:test';
import { discoverShelves, notPlayedLately } from './shelves';
import { syntheticHistory, syntheticLibrary } from './synthetic';
import { DAY, type ListenEvent } from './types';

test('Home Rediscover projection matches full Discover across deterministic libraries and histories', () => {
  const now = Date.UTC(2026, 9, 26);
  for (let seed = 1; seed <= 20; seed++) {
    const tracks = syntheticLibrary(seed % 2 ? 1000 : 10000, { seed });
    const history = syntheticHistory(tracks, 2000, now, { seed, days: 180 });
    expect(notPlayedLately(tracks, history, now)).toEqual(discoverShelves(tracks, history, now).notLately);
  }
});

test('Rediscover preserves heard-play threshold, the 30-day boundary and stable ties', () => {
  const now = 200 * DAY;
  const tracks = syntheticLibrary(5).map((track, i) => ({ ...track, id: String(i), albumId: `album-${i}` }));
  const event = (trackId: string, playedAt: number, listenedMs = 30_000, completed = false): ListenEvent =>
    ({ trackId, playedAt, listenedMs, completed, skipped: false, endReason: '' });
  const history = [event('2', now - 31 * DAY), event('1', now - 31 * DAY),
    event('0', now - 30 * DAY), event('3', now - 31 * DAY, 29_999), event('4', now - 31 * DAY, 1, true),
    event('missing-track', now - 90 * DAY)];
  expect(notPlayedLately(tracks, history, now)).toEqual(['album-2', 'album-1', 'album-4']);
  expect(notPlayedLately(tracks, history, now)).toEqual(discoverShelves(tracks, history, now).notLately);
  expect(notPlayedLately(tracks, [], now)).toEqual([]);
});
