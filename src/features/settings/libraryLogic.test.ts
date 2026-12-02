import { describe, expect, test } from 'bun:test';

import {
  scanFinished,
  scanStatusValue,
  storageSegments,
  ALL_LIBRARIES,
  asSentence,
  beatlyBytes,
  beatlyUsageNote,
  freeSpaceValue,
  hasAnyDownloads,
  imageCacheValue,
  lastFullSyncLabel,
  musicFolderLabel,
  musicFolderOptions,
  removeAllMessage,
  savedMusicDetail,
  savedMusicValue,
  syncProgress,
  syncView,
  type SavedCounts,
} from './libraryLogic';

const MB = 1024 * 1024;
const GB = 1024 * MB;
const none: SavedCounts = { readyCount: 0, readyBytes: 0, activeCount: 0, queuedCount: 0, failedCount: 0 };

describe('downloads values', () => {
  test('hasAnyDownloads counts every tracked state', () => {
    expect(hasAnyDownloads(none)).toBe(false);
    expect(hasAnyDownloads({ ...none, failedCount: 1 })).toBe(true);
    expect(hasAnyDownloads({ ...none, queuedCount: 2 })).toBe(true);
  });

  test('saved music value only counts finished files', () => {
    expect(savedMusicValue(none)).toBe('None');
    expect(savedMusicValue({ ...none, activeCount: 3, queuedCount: 2 })).toBe('None');
    expect(savedMusicValue({ ...none, readyCount: 2, readyBytes: 10 * MB })).toBe('10 MB');
    // Sizes unknown (legacy rows): fall back to the count rather than "0 B".
    expect(savedMusicValue({ ...none, readyCount: 2, readyBytes: 0 })).toBe('2 songs');
  });

  test('saved music detail', () => {
    expect(savedMusicDetail(none)).toBe('Download an album or playlist to listen offline.');
    expect(savedMusicDetail(none)).not.toContain('None');
    expect(savedMusicDetail({ ...none, readyCount: 1 })).toBe('1 song');
    expect(savedMusicDetail({ readyCount: 1200, readyBytes: 0, activeCount: 2, queuedCount: 1, failedCount: 1 })).toBe(
      '1,200 songs, 3 in progress, 1 failed',
    );
    expect(savedMusicDetail({ ...none, queuedCount: 4 })).toBe('4 in progress');
  });

  test('remove-all message names what is lost', () => {
    const msg = removeAllMessage({ ...none, readyCount: 3, readyBytes: 30 * MB, queuedCount: 1 }, true);
    expect(msg).toBe(
      '3 saved songs (30 MB) and their artwork will be deleted from this device. Unfinished downloads are cancelled. ' +
        'Downloading liked songs turns off. Your library on the server is not changed.',
    );
    expect(removeAllMessage({ ...none, queuedCount: 2 }, false)).toBe(
      'Unfinished downloads are cancelled. Your library on the server is not changed.',
    );
    // Failed rows are not "unfinished downloads" and are named separately.
    expect(removeAllMessage({ ...none, failedCount: 2 }, false)).toBe(
      'Failed downloads are cleared. Your library on the server is not changed.',
    );
    expect(removeAllMessage({ ...none, readyCount: 1, readyBytes: 0 }, false)).toBe(
      '1 saved song and its artwork will be deleted from this device. Your library on the server is not changed.',
    );
    expect(msg).not.toContain('!');
  });
});

describe('storage values', () => {
  test('image cache value', () => {
    expect(imageCacheValue(null)).toBe('Size unknown');
    expect(imageCacheValue(0)).toBe('Empty');
    expect(imageCacheValue(5 * MB)).toBe('5 MB');
  });

  test('free space value', () => {
    expect(freeSpaceValue(null, 64 * GB)).toBeNull();
    expect(freeSpaceValue(Number.NaN, 64 * GB)).toBeNull();
    expect(freeSpaceValue(12 * GB, null)).toBe('12 GB');
    expect(freeSpaceValue(12 * GB, 64 * GB)).toBe('12 GB of 64 GB');
  });

  test('beatly bytes ignores unknown cache', () => {
    expect(beatlyBytes({ musicBytes: 10, artBytes: 5, imageCacheBytes: null, freeBytes: null, totalBytes: null })).toBe(15);
    expect(beatlyBytes({ musicBytes: 10, artBytes: 5, imageCacheBytes: 5, freeBytes: null, totalBytes: null })).toBe(20);
  });

  test('storage segments split the device and sum to 1', () => {
    const GB = 1024 * MB;
    expect(storageSegments({ musicBytes: 1, artBytes: 0, imageCacheBytes: 0, freeBytes: null, totalBytes: 100 })).toBeNull();
    expect(storageSegments({ musicBytes: 1, artBytes: 0, imageCacheBytes: 0, freeBytes: 10, totalBytes: null })).toBeNull();
    const s = storageSegments({ musicBytes: 10 * GB, artBytes: 0, imageCacheBytes: null, freeBytes: 40 * GB, totalBytes: 100 * GB })!;
    expect(s.map((x) => x.key)).toEqual(['music', 'other', 'free']);
    expect(s.reduce((sum, x) => sum + x.fraction, 0)).toBeCloseTo(1, 6);
    expect(s.find((x) => x.key === 'free')!.fraction).toBeCloseTo(0.4, 2);
    // A tiny cache still shows as a visible sliver.
    const tiny = storageSegments({ musicBytes: 0, artBytes: 0, imageCacheBytes: 1, freeBytes: 50 * GB, totalBytes: 100 * GB })!;
    expect(tiny.find((x) => x.key === 'cache')!.fraction).toBeGreaterThan(0.01);
  });

  test('usage note is one total', () => {
    expect(beatlyUsageNote(null)).toBeNull();
    expect(beatlyUsageNote({ musicBytes: 0, artBytes: 0, imageCacheBytes: null, freeBytes: 1, totalBytes: 2 })).toBe(
      'Synthy keeps nothing on this device yet.',
    );
    expect(beatlyUsageNote({ musicBytes: 10 * MB, artBytes: 0, imageCacheBytes: 5 * MB, freeBytes: null, totalBytes: null })).toBe(
      'Synthy uses 15 MB on this device.',
    );
  });
});

describe('music folders', () => {
  const folders = [
    { id: 1, name: 'Music' },
    { id: 2, name: '  Audiobooks ' },
    { id: 1, name: 'Duplicate' },
    { id: 3, name: '' },
  ];

  test('options start with All libraries and clean the server list', () => {
    const opts = musicFolderOptions(folders, null);
    expect(opts.map((o) => o.value)).toEqual([null, 1, 2, 3]);
    expect(opts.map((o) => o.label)).toEqual([ALL_LIBRARIES, 'Music', 'Audiobooks', 'Library 3']);
  });

  test('a selected folder the server no longer lists stays visible', () => {
    const opts = musicFolderOptions(folders, 9);
    expect(opts.at(-1)).toEqual({ value: 9, label: 'Library 9', description: 'The server no longer lists this library.' });
    // While the list has not loaded there is no claim about the server.
    expect(musicFolderOptions(null, 9).at(-1)?.description).toBeUndefined();
  });

  test('label', () => {
    expect(musicFolderLabel(folders, null)).toBe(ALL_LIBRARIES);
    expect(musicFolderLabel([{ id: 2, name: 'Audiobooks' }], null)).toBe('Audiobooks');
    expect(musicFolderLabel(folders, 2)).toBe('Audiobooks');
    expect(musicFolderLabel(null, 2)).toBe('Library 2');
    expect(musicFolderLabel(folders, 3)).toBe('Library 3');
  });
});

describe('sync view', () => {
  const now = Date.parse('2026-10-25T12:00:00Z');

  test('progress fraction', () => {
    expect(syncProgress(5, undefined)).toBeNull();
    expect(syncProgress(5, 0)).toBeNull();
    expect(syncProgress(50, 200)).toBe(0.25);
    expect(syncProgress(300, 200)).toBe(1);
    expect(syncProgress(-1, 200)).toBe(0);
  });

  test('running shows the phase with counts', () => {
    const v = syncView({ running: true, phase: 'songs', done: 1500, total: 12000 }, now);
    expect(v.value).toBe('Syncing songs 1,500/12,000');
    expect(v.progress).toBe(0.125);
    expect(v.error).toBeNull();
    expect(syncView({ running: true, phase: 'idle', done: 0 }, now).value).toBe('Syncing');
  });

  test('idle shows the last sync time', () => {
    expect(syncView({ running: false, phase: 'idle', done: 0 }, now).value).toBe('Not synced yet');
    const fiveMin = new Date(now - 5 * 60_000).toISOString();
    expect(syncView({ running: false, phase: 'done', done: 0, lastSyncedAt: fiveMin }, now).value).toBe('Synced 5 min ago');
  });

  test('a failed sync keeps its message', () => {
    const v = syncView({ running: false, phase: 'error', done: 0, error: ' Could not reach the server. ' }, now);
    expect(v).toEqual({ value: 'Sync failed', progress: null, error: 'Could not reach the server.' });
    // Raw engine text (e.g. SQLite) is shown as a sentence.
    expect(syncView({ running: false, phase: 'error', done: 0, error: 'database table is locked' }, now).error).toBe(
      'Database table is locked.',
    );
    expect(syncView({ running: false, phase: 'error', done: 0 }, now).error).toBe('The last sync did not finish.');
  });

  test('asSentence', () => {
    expect(asSentence('  hello world ')).toBe('Hello world.');
    expect(asSentence('Already done.')).toBe('Already done.');
    expect(asSentence('Why?')).toBe('Why?');
    expect(asSentence('')).toBe('');
  });

  test('last full sync label', () => {
    expect(lastFullSyncLabel(undefined, now)).toBe('No full sync yet');
    expect(lastFullSyncLabel(new Date(now - 10 * 60_000).toISOString(), now)).toBe('Last full sync 10 min ago');
    expect(lastFullSyncLabel(new Date(now - 10_000).toISOString(), now)).toBe('Last full sync just now');
  });
});

describe('server scan (parity W19)', () => {
  const now = Date.parse('2026-10-25T12:00:00Z');
  test('status value', () => {
    expect(scanStatusValue(null, now)).toBe('');
    expect(scanStatusValue({ scanning: true, count: 1204 }, now)).toBe('Scanning · 1,204 files');
    expect(scanStatusValue({ scanning: true, count: 0, scanType: 'full' }, now)).toBe('Full scan running');
    expect(scanStatusValue({ scanning: false, count: 5, error: 'boom' }, now)).toBe('Last scan failed');
    expect(scanStatusValue({ scanning: false, count: 0 }, now)).toBe('Not scanned yet');
    expect(scanStatusValue({ scanning: false, count: 2044, lastScan: '2026-10-25T10:00:00Z' }, now)).toMatch(/^Last scan .+ · 2,044 files$/);
  });
  test('finished only after a running scan stops', () => {
    expect(scanFinished({ scanning: true, count: 1 }, { scanning: false, count: 2 })).toBe(true);
    expect(scanFinished({ scanning: false, count: 1 }, { scanning: false, count: 2 })).toBe(false);
    expect(scanFinished(null, { scanning: false, count: 2 })).toBe(false);
  });
});
