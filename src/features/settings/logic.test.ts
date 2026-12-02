import { describe, expect, test } from 'bun:test';

import { QUALITY_OPTIONS } from '@/state/settingsModel';

import {
  CACHE_SIZE_OPTIONS,
  DOWNLOAD_OVER_OPTIONS,
  LICENSES,
  QUALITY_CHOICES,
  REPLAY_GAIN_OPTIONS,
  SETTINGS_SECTIONS,
  SLEEP_OPTIONS,
  accountEntries,
  appVersionLabel,
  cacheSizeLabel,
  directoryValue,
  downloadOverLabel,
  extensionEntries,
  extensionLines,
  lastSyncLabel,
  optionKey,
  optionLabel,
  parseSection,
  rateLabel,
  replayGainLabel,
  sectionTitle,
  serverHost,
  serverLabelFor,
  sleepTimerLabel,
  syncPhaseLabel,
  type DirectoryInputs,
} from './logic';

const NOW = new Date(2026, 9, 25, 15, 0, 0).getTime();

describe('sections', () => {
  test('directory lists the seven sections once each', () => {
    expect(SETTINGS_SECTIONS.map((s) => s.key)).toEqual(['account', 'playback', 'downloads', 'listening', 'library', 'storage', 'appearance', 'about']);
    expect(new Set(SETTINGS_SECTIONS.map((s) => s.icon)).size).toBe(SETTINGS_SECTIONS.length);
  });

  test('parseSection accepts known keys, case and whitespace insensitive', () => {
    expect(parseSection('account')).toBe('account');
    expect(parseSection(' Playback ')).toBe('playback');
    expect(parseSection(['storage', 'about'])).toBe('storage');
  });

  test('parseSection rejects unknown and empty input', () => {
    expect(parseSection('appearance')).toBe('appearance');
    expect(parseSection('unknown')).toBeNull();
    expect(parseSection('')).toBeNull();
    expect(parseSection(undefined)).toBeNull();
    expect(parseSection(null)).toBeNull();
    expect(parseSection([])).toBeNull();
    expect(parseSection('constructor')).toBeNull();
  });

  test('sectionTitle is sentence case', () => {
    for (const s of SETTINGS_SECTIONS) {
      expect(sectionTitle(s.key)).toBe(s.title);
      expect(s.title.charAt(0)).toBe(s.title.charAt(0).toUpperCase());
    }
  });
});

describe('options', () => {
  test('optionKey is stable for every value kind', () => {
    expect(optionKey(null)).toBe('null');
    expect(optionKey(undefined)).toBe('undefined');
    expect(optionKey(15)).toBe('15');
    expect(optionKey(true)).toBe('true');
    expect(optionKey('endOfTrack')).toBe('endOfTrack');
  });

  test('option keys are unique within each option list', () => {
    for (const list of [QUALITY_CHOICES, REPLAY_GAIN_OPTIONS, DOWNLOAD_OVER_OPTIONS, SLEEP_OPTIONS, CACHE_SIZE_OPTIONS]) {
      const keys = list.map((o) => optionKey(o.value));
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  test('optionLabel finds the matching option or the fallback', () => {
    expect(optionLabel(SLEEP_OPTIONS, null)).toBe('Off');
    expect(optionLabel(SLEEP_OPTIONS, 60)).toBe('1 hour');
    expect(optionLabel(SLEEP_OPTIONS, 'endOfTrack')).toBe('End of song');
    expect(optionLabel(SLEEP_OPTIONS, 7, 'Custom')).toBe('Custom');
    expect(optionLabel(DOWNLOAD_OVER_OPTIONS, false)).toBe('Wi-Fi only');
  });

  test('quality choices mirror the persisted model presets', () => {
    expect(QUALITY_CHOICES.map((o) => o.value)).toEqual(QUALITY_OPTIONS.map((o) => o.id));
    expect(QUALITY_CHOICES.map((o) => o.label)).toEqual(QUALITY_OPTIONS.map((o) => o.label));
    expect(QUALITY_CHOICES.find((o) => o.value === 'original')?.description).toBeTruthy();
  });

  test('replay gain labels', () => {
    expect(replayGainLabel('track')).toBe('Track');
    expect(replayGainLabel('album')).toBe('Album');
    expect(replayGainLabel('off')).toBe('Off');
    expect(replayGainLabel('bogus')).toBe('Off');
    expect(replayGainLabel(undefined)).toBe('Off');
    expect(REPLAY_GAIN_OPTIONS.find((o) => o.value === 'track')?.description).toBe("Use the track's ReplayGain tags.");
  });

  test('rate labels', () => {
    expect(rateLabel(1)).toBe('Normal');
    expect(rateLabel(1.25)).toBe('1.25×');
    expect(rateLabel(2)).toBe('2×');
    expect(rateLabel(0)).toBe('Normal');
    expect(rateLabel(Number.NaN)).toBe('Normal');
    expect(rateLabel(null)).toBe('Normal');
  });

  test('download over copy matches the copy bank', () => {
    expect(downloadOverLabel(true)).toBe('Wi-Fi & mobile data');
    expect(downloadOverLabel(false)).toBe('Wi-Fi only');
  });

  test('sleep timer label shows the remaining minutes, rounded up', () => {
    expect(sleepTimerLabel(null, NOW)).toBe('Off');
    expect(sleepTimerLabel({ endsAt: null, endOfTrack: true }, NOW)).toBe('End of song');
    expect(sleepTimerLabel({ endsAt: NOW + 14 * 60_000 + 1, endOfTrack: false }, NOW)).toBe('15 min left');
    expect(sleepTimerLabel({ endsAt: NOW + 5_000, endOfTrack: false }, NOW)).toBe('1 min left');
    expect(sleepTimerLabel({ endsAt: NOW - 1, endOfTrack: false }, NOW)).toBe('Off');
    expect(sleepTimerLabel({ endsAt: null, endOfTrack: false }, NOW)).toBe('Off');
  });

  test('cache size labels', () => {
    expect(cacheSizeLabel(512)).toBe('512 MB');
    expect(cacheSizeLabel(1024)).toBe('1 GB');
    expect(cacheSizeLabel(3072)).toBe('3 GB');
    expect(cacheSizeLabel(1536)).toBe('1.5 GB');
    expect(cacheSizeLabel(300.4)).toBe('300 MB');
  });
});

describe('sync labels', () => {
  test('phase labels with progress', () => {
    expect(syncPhaseLabel('checking', 0)).toBe('Checking for changes');
    expect(syncPhaseLabel('songs', 500, 2044)).toBe('Syncing songs 500/2,044');
    expect(syncPhaseLabel('songs', 3000, 2044)).toBe('Syncing songs 2,044/2,044');
    expect(syncPhaseLabel('albums', 120)).toBe('Syncing albums 120');
    expect(syncPhaseLabel('artists', 0)).toBe('Syncing artists');
    expect(syncPhaseLabel('starred', 4, 10)).toBe('Syncing likes');
    expect(syncPhaseLabel('done', 0)).toBe('Up to date');
    expect(syncPhaseLabel('error', 0)).toBe('Sync failed');
    expect(syncPhaseLabel('idle', 0)).toBe('');
  });

  test('last sync label', () => {
    expect(lastSyncLabel(undefined, NOW)).toBe('Not synced yet');
    expect(lastSyncLabel('', NOW)).toBe('Not synced yet');
    expect(lastSyncLabel('not a date', NOW)).toBe('Not synced yet');
    expect(lastSyncLabel(NOW - 10_000, NOW)).toBe('Synced just now');
    expect(lastSyncLabel(new Date(NOW - 5 * 60_000).toISOString(), NOW)).toBe('Synced 5 min ago');
    expect(lastSyncLabel(new Date(2026, 9, 24, 20, 0).getTime(), NOW)).toBe('Synced yesterday');
    expect(lastSyncLabel(new Date(2026, 2, 4, 12, 0).getTime(), NOW)).toBe('Synced Mar 4');
  });
});

describe('retained accounts (W22)', () => {
  const a = { id: 'a1', baseUrl: 'http://music.example:4533', username: 'sam', lastUsedAt: 100 };
  const b = { id: 'b2', baseUrl: 'https://other.example/nd', username: 'kit', displayName: ' Kit R ', lastUsedAt: 300 };
  const c = { id: 'c3', baseUrl: 'http://music.example:4533', username: 'jo', displayName: '', lastUsedAt: 200 };

  test('current first, then most recently used', () => {
    expect(accountEntries([a, b, c], 'a1').map((e) => e.id)).toEqual(['a1', 'b2', 'c3']);
    expect(accountEntries([a, b, c], 'c3').map((e) => [e.id, e.current])).toEqual([
      ['c3', true],
      ['b2', false],
      ['a1', false],
    ]);
  });

  test('signed out: nothing is current, order by last use', () => {
    expect(accountEntries([a, b, c], null).map((e) => e.id)).toEqual(['b2', 'c3', 'a1']);
    expect(accountEntries([a, b], null).some((e) => e.current)).toBe(false);
  });

  test('labels prefer a non-blank display name; detail names user and host', () => {
    const [kit, jo] = accountEntries([b, c], null);
    expect(kit).toMatchObject({ label: 'Kit R', detail: '@kit · other.example' });
    expect(jo).toMatchObject({ label: 'jo', detail: '@jo · music.example:4533' });
  });

  test('a duplicated id is listed once', () => {
    expect(accountEntries([a, { ...a, lastUsedAt: 999 }], null)).toHaveLength(1);
    expect(accountEntries([], 'a1')).toEqual([]);
  });
});

describe('server and app info', () => {
  test('server host drops scheme and path, keeps the port', () => {
    expect(serverHost('http://127.0.0.1:4545')).toBe('127.0.0.1:4545');
    expect(serverHost('https://music.example.com/navidrome')).toBe('music.example.com');
    expect(serverHost('https://music.example.com:8443/nd/')).toBe('music.example.com:8443');
    expect(serverHost('music.example.com/nd')).toBe('music.example.com');
  });

  test('server label', () => {
    expect(serverLabelFor('navidrome', '0.64.2 (abc123)')).toBe('Navidrome 0.64.2 (abc123)');
    expect(serverLabelFor('', '1.16.1')).toBe('1.16.1');
    expect(serverLabelFor('gonic', '')).toBe('Gonic');
    expect(serverLabelFor(null, undefined)).toBe('Unknown server');
  });

  test('extension entries are sorted, deduped and skip bad versions', () => {
    const ext = { transcodeOffset: [1], formPost: [1], songLyrics: [2, 1, 1], apiKeyAuthentication: [], '': [1] };
    expect(extensionEntries(ext)).toEqual([
      { name: 'apiKeyAuthentication', versions: '' },
      { name: 'formPost', versions: 'v1' },
      { name: 'songLyrics', versions: 'v1, v2' },
      { name: 'transcodeOffset', versions: 'v1' },
    ]);
    expect(extensionEntries({ x: [Number.NaN, 3] as number[] })).toEqual([{ name: 'x', versions: 'v3' }]);
    expect(extensionEntries(null)).toEqual([]);
    expect(extensionLines({ songLyrics: [1], formPost: [] })).toEqual(['formPost', 'songLyrics v1']);
  });

  test('app version label', () => {
    expect(appVersionLabel('1.0.0', '3')).toBe('1.0.0 (3)');
    expect(appVersionLabel('1.0.0', '1.0.0')).toBe('1.0.0');
    expect(appVersionLabel('1.0.0', null)).toBe('1.0.0');
    expect(appVersionLabel(null, '7')).toBe('Build 7');
    expect(appVersionLabel(' ', undefined)).toBe('Unknown');
  });

  test('licenses include DM Sans under the OFL', () => {
    const inter = LICENSES.find((l) => l.name.startsWith('DM Sans'));
    expect(inter?.license).toContain('Open Font License');
    for (const l of LICENSES) expect(l.url.startsWith('https://')).toBe(true);
  });
});

describe('directory values', () => {
  const base: DirectoryInputs = {
    baseUrl: 'http://127.0.0.1:4545',
    settings: { streamQualityWifi: 'original', personalizedMixes: true, sendPlayReports: true, offlineMode: false },
    downloads: { supported: true, readyCount: 0, readyBytes: 0 },
    historyCount: 0,
    sync: { running: false, phase: 'idle', done: 0 },
    storageBytes: null,
    appVersion: '1.0.0 (1)',
  };
  const v = (key: Parameters<typeof directoryValue>[0], patch: Partial<DirectoryInputs> = {}) => directoryValue(key, { ...base, ...patch }, NOW);

  test('account shows the server host', () => {
    expect(v('account')).toBe('127.0.0.1:4545');
    expect(v('account', { baseUrl: null })).toBe('Signed out');
    expect(v('account', { authRejected: true })).toBe('Sign in again');
  });

  test('playback shows the Wi-Fi stream quality', () => {
    expect(v('playback')).toBe('Original');
    expect(v('playback', { settings: { ...base.settings, streamQualityWifi: 'opus128' } })).toBe('Opus 128 kbps');
  });

  test('downloads shows confirmed saved size only', () => {
    expect(v('downloads')).toBe('No saved music yet');
    expect(v('downloads', { downloads: { supported: true, readyCount: 12, readyBytes: 1.5 * 1024 ** 3 } })).toBe('1.5 GB saved');
    expect(v('downloads', { downloads: { supported: false, readyCount: 3, readyBytes: 100 } })).toBe('Not available here');
  });

  test('listening shows play count or the switch that is off', () => {
    expect(v('listening')).toBe('No plays yet');
    expect(v('listening', { historyCount: 1 })).toBe('1 play');
    expect(v('listening', { historyCount: 2044 })).toBe('2,044 plays');
    expect(v('listening', { historyCount: undefined })).toBe('');
    expect(v('listening', { settings: { ...base.settings, sendPlayReports: false } })).toBe('Play reports off');
    expect(v('listening', { settings: { ...base.settings, personalizedMixes: false } })).toBe('Personalized mixes off');
  });

  test('library shows sync progress, offline mode, failure or last sync', () => {
    expect(v('library')).toBe('Not synced yet');
    expect(v('library', { sync: { running: false, phase: 'done', done: 0, lastSyncedAt: new Date(NOW - 5 * 60_000).toISOString() } })).toBe(
      'Synced 5 min ago',
    );
    expect(v('library', { sync: { running: true, phase: 'songs', done: 500, total: 1000 } })).toBe('Syncing songs 500/1,000');
    expect(v('library', { sync: { running: true, phase: 'idle', done: 0 } })).toBe('Syncing');
    expect(v('library', { sync: { running: false, phase: 'error', done: 0, lastSyncedAt: new Date(NOW).toISOString() } })).toBe('Sync failed');
    expect(v('library', { settings: { ...base.settings, offlineMode: true } })).toBe('Offline mode');
  });

  test('storage stays blank until measured', () => {
    expect(v('storage')).toBe('');
    expect(v('storage', { storageBytes: 0 })).toBe('0 B used');
    expect(v('storage', { storageBytes: 12.3 * 1024 ** 2 })).toBe('12.3 MB used');
  });

  test('about shows the app version', () => {
    expect(v('about')).toBe('1.0.0 (1)');
  });
});
