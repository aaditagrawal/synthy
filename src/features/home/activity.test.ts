import { describe, expect, test } from 'bun:test';

import {
  buildActivity,
  hasUnseenActivity,
  otherDeviceSessions,
  parseServerTime,
  relativeTime,
  type ActivityInput,
  type NowPlayingInput,
} from './activity';

const NOW = Date.parse('2026-10-25T12:00:00Z');

function input(overrides: Partial<ActivityInput> = {}): ActivityInput {
  return {
    now: NOW,
    nowPlaying: [],
    scan: null,
    newestAlbums: [],
    newSince: null,
    downloads: [],
    syncError: null,
    ...overrides,
  };
}

describe('parseServerTime', () => {
  test('handles nanosecond fractions and zero time', () => {
    expect(parseServerTime('2026-10-25T10:44:05.61180503Z')).toBe(Date.parse('2026-10-25T10:44:05.611Z'));
    expect(parseServerTime('0001-01-01T00:00:00Z')).toBeNull();
    expect(parseServerTime('nope')).toBeNull();
    expect(parseServerTime(undefined)).toBeNull();
  });
});

describe('otherDeviceSessions', () => {
  const entry = (over: Partial<NowPlayingInput>): NowPlayingInput => ({
    songId: 's1',
    title: 'T',
    username: 'me',
    playerName: 'beatly',
    minutesAgo: 0,
    ...over,
  });
  test('drops other users and exactly one self match', () => {
    const list = [entry({}), entry({ username: 'other' }), entry({ playerName: 'feishin' }), entry({})];
    const out = otherDeviceSessions(list, { username: 'me', clientName: 'beatly', currentSongId: 's1' });
    expect(out.map((e) => e.playerName)).toEqual(['feishin', 'beatly']);
  });
  test('keeps everything when nothing is loaded on this device', () => {
    const out = otherDeviceSessions([entry({})], { username: 'me', clientName: 'beatly', currentSongId: null });
    expect(out).toHaveLength(1);
  });
  test('a paused song on this device is still this device', () => {
    const out = otherDeviceSessions([entry({ state: 'paused' })], { username: 'me', clientName: 'beatly', currentSongId: 's1' });
    expect(out).toHaveLength(0);
  });
});

describe('buildActivity', () => {
  test('orders newest first and only reports albums newer than the last visit', () => {
    const items = buildActivity(
      input({
        nowPlaying: [{ songId: 's', title: 'Song', username: 'me', playerName: 'feishin', minutesAgo: 2, state: 'playing' }],
        scan: { scanning: false, count: 100, lastScan: '2026-10-25T08:00:00Z' },
        newSince: Date.parse('2026-10-24T00:00:00Z'),
        newestAlbums: [
          { id: 'old', name: 'Old', created: '2026-10-20T00:00:00Z' },
          { id: 'new1', name: 'New1', created: '2026-10-25T09:00:00Z' },
          { id: 'new2', name: 'New2', created: '2026-10-25T10:00:00Z' },
        ],
        downloads: [
          { songId: 'a', title: 'A', status: 'ready', updatedAt: NOW - 60_000 },
          { songId: 'b', title: 'B', status: 'ready', updatedAt: NOW - 30_000 },
          { songId: 'c', title: 'C', status: 'failed', error: 'Storage low', updatedAt: NOW - 10_000 },
        ],
        syncError: { message: 'Unable to reach x.', at: NOW - 5 * 3_600_000 },
      }),
    );
    expect(items.map((i) => i.kind)).toEqual([
      'downloadFailed',
      'downloadsSaved',
      'nowPlaying',
      'newAlbums',
      'scanned',
      'syncError',
    ]);
    const newAlbums = items.find((i) => i.kind === 'newAlbums');
    expect(newAlbums?.kind === 'newAlbums' && newAlbums.albums.map((a) => a.id)).toEqual(['new2', 'new1']);
    const saved = items.find((i) => i.kind === 'downloadsSaved');
    expect(saved?.kind === 'downloadsSaved' && saved.count).toBe(2);
  });

  test('first visit does not flood new albums', () => {
    const items = buildActivity(input({ newestAlbums: [{ id: 'x', name: 'X', created: '2026-10-25T09:00:00Z' }] }));
    expect(items).toEqual([]);
  });

  test('scan states', () => {
    expect(buildActivity(input({ scan: { scanning: true, count: 5 } }))[0].kind).toBe('scanning');
    expect(buildActivity(input({ scan: { scanning: false, count: 5, error: 'boom' } }))[0].kind).toBe('scanError');
    expect(buildActivity(input({ scan: { scanning: false, count: 5, lastScan: '0001-01-01T00:00:00Z' } }))).toEqual([]);
  });
});

describe('hasUnseenActivity', () => {
  test('live playback is always unseen; others compare with lastSeen', () => {
    const items = buildActivity(
      input({ downloads: [{ songId: 'a', title: 'A', status: 'ready', updatedAt: NOW - 1000 }] }),
    );
    expect(hasUnseenActivity(items, NOW - 2000)).toBe(true);
    expect(hasUnseenActivity(items, NOW)).toBe(false);
    const live = buildActivity(
      input({ nowPlaying: [{ songId: 's', title: 'S', username: 'me', minutesAgo: 0, state: 'playing' }] }),
    );
    expect(hasUnseenActivity(live, NOW + 1)).toBe(true);
  });
  test('scan completion alone does not light the dot on first visit', () => {
    const items = buildActivity(input({ scan: { scanning: false, count: 1, lastScan: '2026-10-25T08:00:00Z' } }));
    expect(hasUnseenActivity(items, null)).toBe(false);
  });
});

describe('relativeTime', () => {
  test('buckets', () => {
    expect(relativeTime(NOW - 10_000, NOW)).toBe('Just now');
    expect(relativeTime(NOW - 5 * 60_000, NOW)).toBe('5 min ago');
    expect(relativeTime(NOW - 3 * 3_600_000, NOW)).toBe('3 h ago');
    expect(relativeTime(NOW - 30 * 3_600_000, NOW)).toBe('Yesterday');
    expect(relativeTime(NOW - 3 * 86_400_000, NOW)).toBe('3 days ago');
  });
});
