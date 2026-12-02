import { describe, expect, test } from 'bun:test';

import {
  dailyStoreKey,
  emptyScopeMessage,
  engineScope,
  isDownloadedTrack,
  mixScopeLabel,
  OFFLINE_NO_DOWNLOADS,
  playableDaily,
  SCOPE_EMPTY,
  scopeTracks,
} from './mixScope';

const tracks = [
  { id: 'a', accountId: 'A', musicFolderId: null, sources: ['server'] },
  { id: 'b', accountId: 'A', musicFolderId: null, sources: ['server', 'downloaded'] },
  { id: 'c', accountId: 'A', musicFolderId: null },
  { id: 'd', accountId: 'A', musicFolderId: null, sources: ['downloaded'] },
];

const ids = (list: readonly { id: string }[]) => list.map((t) => t.id);

describe('scopeTracks', () => {
  test('online keeps every track of the account', () => {
    expect(ids(scopeTracks(tracks, engineScope('A', { offline: false, musicFolderId: null }, tracks)))).toEqual(['a', 'b', 'c', 'd']);
  });

  test('offline keeps only READY downloads', () => {
    expect(ids(scopeTracks(tracks, engineScope('A', { offline: true, musicFolderId: null }, tracks)))).toEqual(['b', 'd']);
  });

  test("another account's rows never qualify", () => {
    expect(scopeTracks(tracks, engineScope('B', { offline: false, musicFolderId: null }, tracks))).toEqual([]);
  });

  test('unknown origin fails closed', () => {
    const untagged = [{ id: 'x', sources: ['downloaded'] }];
    expect(scopeTracks(untagged, engineScope('A', { offline: false, musicFolderId: null }, untagged))).toEqual([]);
  });

  test('a selected library needs an index synced for that folder', () => {
    const synced = [
      { id: 'p', accountId: 'A', musicFolderId: '3' },
      { id: 'q', accountId: 'A', musicFolderId: '4' },
      { id: 'r', accountId: 'A', musicFolderId: null },
    ];
    expect(ids(scopeTracks(synced, engineScope('A', { offline: false, musicFolderId: 3 }, synced)))).toEqual(['p']);
  });

  test('missing sources are not treated as downloaded', () => {
    expect(isDownloadedTrack({ id: 'x' })).toBe(false);
  });
});

describe('emptyScopeMessage', () => {
  test('candidates mean no message', () => {
    expect(emptyScopeMessage(10, 3, true, 'empty')).toBeNull();
  });

  test('an empty library says so', () => {
    expect(emptyScopeMessage(0, 0, false, 'empty')).toBe('empty');
  });

  test('a fully excluded scope asks for an adjustment', () => {
    expect(emptyScopeMessage(10, 0, true, 'empty')).toBe(OFFLINE_NO_DOWNLOADS);
    expect(emptyScopeMessage(10, 0, false, 'empty')).toBe(SCOPE_EMPTY);
  });
});

describe('dailyStoreKey', () => {
  test('all libraries keeps the original key', () => {
    expect(dailyStoreKey('acc1', null)).toBe('beatly.daily.acc1');
  });

  test('a selected library gets its own key', () => {
    expect(dailyStoreKey('acc1', 3)).toBe('beatly.daily.acc1.folder.3');
    expect(dailyStoreKey('acc1', 3)).not.toBe(dailyStoreKey('acc1', 4));
  });
});

describe('playableDaily', () => {
  const songs = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  test('keeps the whole list while every song is in scope', () => {
    expect(ids(playableDaily(songs, new Set(['a', 'b', 'c'])))).toEqual(['a', 'b', 'c']);
  });

  test('keeps order and drops cached ids that left the scope', () => {
    expect(ids(playableDaily(songs, new Set(['c', 'a'])))).toEqual(['a', 'c']);
  });
});

describe('mixScopeLabel', () => {
  test('nothing to say for every library online', () => {
    expect(mixScopeLabel({ offline: false, musicFolderId: null })).toBeNull();
  });

  test('offline is always stated', () => {
    expect(mixScopeLabel({ offline: true, musicFolderId: null })).toBe('Offline: mixes use downloaded songs only.');
  });

  test('names the selected library when known', () => {
    expect(mixScopeLabel({ offline: false, musicFolderId: 2 }, ' Jazz shelf ')).toBe('From “Jazz shelf”. Change it in Settings › Library.');
    expect(mixScopeLabel({ offline: false, musicFolderId: 2 }, null)).toBe('From your selected library. Change it in Settings › Library.');
    expect(mixScopeLabel({ offline: true, musicFolderId: 2 }, 'Lab')).toBe('Offline: downloaded songs from “Lab” only.');
  });
});
