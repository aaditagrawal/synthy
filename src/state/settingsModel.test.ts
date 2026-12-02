import { describe, expect, test } from 'bun:test';

import {
  DEFAULT_SETTINGS,
  LIMITS,
  QUALITY_OPTIONS,
  addRecent,
  pickSettings,
  qualityFor,
  qualityLabel,
  recentKey,
  removeRecent,
  sanitizeSettings,
  sanitizeValue,
  streamPresetFor,
  type RecentSearch,
} from './settingsModel';

describe('defaults (ARCHITECTURE.md Settings)', () => {
  test('exact values', () => {
    expect(DEFAULT_SETTINGS).toEqual({
      colorTheme: 'graphite',
      surfaceBlur: true,
      streamQualityWifi: 'original',
      streamQualityCellular: 'original',
      downloadQuality: 'original',
      downloadOverCellular: true,
      preloadNext: true,
      autoplaySimilar: true,
      gapless: true,
      crossfadeSec: 0,
      replayGain: 'off',
      playbackRate: 1,
      sendPlayReports: true,
      personalizedMixes: true,
      offlineMode: false,
      syncPlayQueue: true,
      haptics: true,
      showExplicitBadge: true,
      musicFolderId: null,
      maxCacheMB: 512,
      autoDownloadLiked: false,
      recentSearches: [],
    });
  });

  test('sanitize of garbage yields defaults', () => {
    expect(sanitizeSettings(null)).toEqual({ ...DEFAULT_SETTINGS, recentSearches: [] });
    expect(sanitizeSettings('x')).toEqual({ ...DEFAULT_SETTINGS, recentSearches: [] });
  });
});

describe('sanitizeSettings', () => {
  test('keeps valid values, drops invalid ones field by field', () => {
    const s = sanitizeSettings({
      streamQualityWifi: 'opus160',
      streamQualityCellular: 'flac9000',
      downloadOverCellular: false,
      crossfadeSec: 99,
      playbackRate: 'fast',
      replayGain: 'album',
      musicFolderId: 2,
      maxCacheMB: 1,
      unknownKey: true,
      recentSearches: [{ kind: 'query', query: 'abba', at: 1 }, { kind: 'song' }, 'x'],
    });
    expect(s.streamQualityWifi).toBe('opus160');
    expect(s.streamQualityCellular).toBe('original');
    expect(s.downloadOverCellular).toBe(false);
    expect(s.crossfadeSec).toBe(LIMITS.crossfadeSec.max);
    expect(s.playbackRate).toBe(1);
    expect(s.replayGain).toBe('album');
    expect(s.musicFolderId).toBe(2);
    expect(s.maxCacheMB).toBe(LIMITS.maxCacheMB.min);
    expect(s.recentSearches).toEqual([{ kind: 'query', query: 'abba', at: 1 }]);
    expect('unknownKey' in s).toBe(false);
  });

  test('sanitizeValue', () => {
    expect(sanitizeValue('playbackRate', 10)).toBe(LIMITS.playbackRate.max);
    expect(sanitizeValue('musicFolderId', 1.5 as number)).toBeNull();
    expect(sanitizeValue('gapless', false)).toBe(false);
  });

  test('pickSettings drops non-setting keys (store actions)', () => {
    const withActions = { ...DEFAULT_SETTINGS, recentSearches: [], set: () => undefined } as never;
    expect(Object.keys(pickSettings(withActions))).not.toContain('set');
  });
});

describe('quality presets', () => {
  test('mapping', () => {
    expect(qualityFor('original')).toEqual({ kind: 'original' });
    expect(qualityFor('opus160')).toEqual({ kind: 'transcode', format: 'opus', maxBitRate: 160 });
    expect(qualityFor('mp3_320')).toEqual({ kind: 'transcode', format: 'mp3', maxBitRate: 320 });
    expect(qualityFor('mp3_128')).toEqual({ kind: 'transcode', format: 'mp3', maxBitRate: 128 });
  });

  test('Opus falls back to MP3 where Ogg Opus cannot be decoded', () => {
    expect(qualityFor('opus160', { opusSupported: false })).toEqual({ kind: 'transcode', format: 'mp3', maxBitRate: 256 });
    expect(qualityFor('opus128', { opusSupported: false })).toEqual({ kind: 'transcode', format: 'mp3', maxBitRate: 192 });
    expect(qualityFor('mp3_192', { opusSupported: false })).toEqual({ kind: 'transcode', format: 'mp3', maxBitRate: 192 });
  });

  test('returned qualities are copies', () => {
    const q = qualityFor('opus128');
    if (q.kind === 'transcode') q.maxBitRate = 1;
    expect(qualityFor('opus128')).toEqual({ kind: 'transcode', format: 'opus', maxBitRate: 128 });
  });

  test('labels and connection choice', () => {
    expect(QUALITY_OPTIONS.map((o) => o.label)).toEqual([
      'Original',
      'Opus 160 kbps',
      'Opus 128 kbps',
      'MP3 320 kbps',
      'MP3 192 kbps',
      'MP3 128 kbps',
    ]);
    expect(qualityLabel('mp3_192')).toBe('MP3 192 kbps');
    const s = { streamQualityWifi: 'original', streamQualityCellular: 'opus128' } as const;
    expect(streamPresetFor(s, true)).toBe('opus128');
    expect(streamPresetFor(s, false)).toBe('original');
  });
});

describe('recent searches', () => {
  test('add dedupes (case/space-insensitive for queries), newest first, capped', () => {
    let list: RecentSearch[] = [];
    list = addRecent(list, { kind: 'query', query: ' Abba ', at: 1 });
    list = addRecent(list, { kind: 'album', id: 'al1', title: 'Arrival', at: 2 });
    list = addRecent(list, { kind: 'query', query: 'abba', at: 3 });
    expect(list).toEqual([
      { kind: 'query', query: 'abba', at: 3 },
      { kind: 'album', id: 'al1', title: 'Arrival', at: 2 },
    ]);
    for (let i = 0; i < 30; i++) list = addRecent(list, { kind: 'song', id: `s${i}`, title: `S${i}`, at: 10 + i });
    expect(list.length).toBe(LIMITS.recentSearches);
    expect(recentKey(list[0])).toBe('song:s29');
  });

  test('ignores invalid items; remove by key', () => {
    const list = addRecent([], { kind: 'query', query: '   ', at: 1 });
    expect(list).toEqual([]);
    const two = addRecent(addRecent([], { kind: 'artist', id: 'a', title: 'A', at: 1 }), { kind: 'query', query: 'x', at: 2 });
    expect(removeRecent(two, 'artist:a')).toEqual([{ kind: 'query', query: 'x', at: 2 }]);
  });
});
