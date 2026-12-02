import { describe, expect, test } from 'bun:test';

import { downloadsValue, emptySectionNote, formatStat } from './format';

describe('formatStat', () => {
  test('exact below 10K, compact above', () => {
    expect(formatStat(0)).toBe('0');
    expect(formatStat(342)).toBe('342');
    expect(formatStat(9999)).toBe('9,999');
    expect(formatStat(12_345)).toBe('12K');
    expect(formatStat(1_500_000)).toBe('1.5M');
    expect(formatStat(-1)).toBe('0');
  });
});

describe('downloadsValue', () => {
  const base = { supported: true, readyCount: 0, readyBytes: 0, activeCount: 0, queuedCount: 0 };
  test('unsupported, in flight, empty, saved', () => {
    expect(downloadsValue({ ...base, supported: false })).toBe('Not on this device');
    expect(downloadsValue({ ...base, activeCount: 1, queuedCount: 2, readyCount: 5 })).toBe('Saving 3 songs');
    expect(downloadsValue(base)).toBe('None yet');
    expect(downloadsValue({ ...base, readyCount: 1, readyBytes: 0 })).toStartWith('1 song · ');
  });
});

describe('emptySectionNote', () => {
  const ok = { failed: false, synced: true, syncing: false };
  test('synced library gets the section copy', () => {
    expect(emptySectionNote('playlists', ok)).toBe('No playlists on your server yet.');
    expect(emptySectionNote('liked', ok)).toBe('Songs you like show up here.');
  });
  test('a failed read is never reported as empty', () => {
    expect(emptySectionNote('recent', { ...ok, failed: true })).toContain("Couldn't read");
  });
  test('unsynced library says so, except for local history', () => {
    expect(emptySectionNote('playlists', { failed: false, synced: false, syncing: true })).toBe('Your library is still syncing.');
    expect(emptySectionNote('liked', { failed: false, synced: false, syncing: false })).toContain("hasn't synced");
    expect(emptySectionNote('recent', { failed: false, synced: false, syncing: true })).toContain('Nothing played yet');
  });
});
