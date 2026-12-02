import { describe, expect, test } from 'bun:test';

import type { Playlist } from '@/api/types';

import {
  albumMetaParts,
  buildTrackList,
  cleanBiography,
  collectionDownloadLabel,
  formatTotalDuration,
  formatTrackTime,
  joinMeta,
  localTopSongs,
  mixScopeCaption,
  releaseTypeLabel,
  resolveServerTopSongs,
  sortAlbumsByYear,
} from './logic';
import {
  MSG_CHANGED,
  MSG_TOO_LARGE,
  MSG_UNCERTAIN,
  MSG_UNCONFIRMED,
  applyOp,
  canEditPlaylist,
  checkedPlaylistWrite,
  isPermutation,
  playlistBadges,
  revisionOf,
  type PlaylistWriteApi,
} from './playlistEdit';

describe('formatting', () => {
  test('track time', () => {
    expect(formatTrackTime(230)).toBe('3:50');
    expect(formatTrackTime(3727)).toBe('1:02:07');
    expect(formatTrackTime(undefined)).toBe('0:00');
  });
  test('total duration', () => {
    expect(formatTotalDuration(0)).toBe('');
    expect(formatTotalDuration(20)).toBe('1 min');
    expect(formatTotalDuration(2520)).toBe('42 min');
    expect(formatTotalDuration(4320)).toBe('1 hr 12 min');
    expect(formatTotalDuration(10800)).toBe('3 hr');
  });
  test('release types never invent', () => {
    expect(releaseTypeLabel([])).toBe('');
    expect(releaseTypeLabel(['album'])).toBe('Album');
    expect(releaseTypeLabel(['album', 'live'])).toBe('Live');
    expect(releaseTypeLabel(['EP'])).toBe('EP');
    expect(releaseTypeLabel([], true)).toBe('Compilation');
  });
  test('album meta line omits unknowns', () => {
    expect(joinMeta(albumMetaParts({ year: 2016, songCount: 18, duration: 4080, genre: 'R&B', releaseTypes: ['album'] }))).toBe(
      '2016 · 18 songs · 1 hr 8 min · R&B · Album',
    );
    expect(joinMeta(albumMetaParts({ year: 0, songCount: 1, duration: 0, genres: ['', 'Pop'] }))).toBe('1 song · Pop');
  });
});

describe('track list', () => {
  const s = (id: string, disc: number | null, track: number | null) => ({ id, disc, track });
  test('single disc without titles has no headers', () => {
    const items = buildTrackList([s('a', 1, 1), s('b', 1, 2)], []);
    expect(items.every((i) => i.type === 'track')).toBe(true);
    expect(items.map((i) => (i.type === 'track' ? i.number : -1))).toEqual([1, 2]);
  });
  test('multi disc headers use supplied titles verbatim', () => {
    const items = buildTrackList([s('a', 1, 1), s('b', 2, 1), s('c', 2, 0)], [{ disc: 2, title: '  The B-Sides ' }]);
    expect(items.map((i) => (i.type === 'disc' ? `D${i.disc}:${i.title}` : i.key))).toEqual(['D1:null', 'a:0', 'D2:The B-Sides', 'b:1', 'c:2']);
    const last = items[items.length - 1];
    expect(last.type === 'track' && last.number).toBeNull();
    expect(last.type === 'track' && last.index).toBe(2);
  });
  test('a single disc with a title still shows its header', () => {
    const items = buildTrackList([s('a', 1, 1)], [{ disc: 1, title: 'Live at Wembley' }]);
    expect(items[0]).toMatchObject({ type: 'disc', title: 'Live at Wembley' });
  });
});

describe('artist helpers', () => {
  test('albums by year, newest first, unknown last', () => {
    const rows = [
      { name: 'B', year: 2010 },
      { name: 'A', year: null },
      { name: 'C', year: 2020 },
    ];
    expect(sortAlbumsByYear(rows).map((r) => r.name)).toEqual(['C', 'B', 'A']);
  });
  test('local top songs', () => {
    const rows = [
      { id: 'a', playCount: 1, starredAt: null, userRating: 0 },
      { id: 'b', playCount: 5, starredAt: null, userRating: 0 },
      { id: 'c', playCount: 1, starredAt: '2026', userRating: 0 },
    ];
    expect(localTopSongs(rows, 2).map((r) => r.id)).toEqual(['b', 'c']);
  });
  test('server top songs filtered to local library', () => {
    expect(resolveServerTopSongs(['x', 'a', 'a', 'b'], new Set(['a', 'b']), 5)).toEqual(['a', 'b']);
    expect(resolveServerTopSongs(['x', 'y'], new Set(), 1)).toEqual(['x']);
  });
  test('biography cleanup', () => {
    const bio = 'Abel &amp; co.<br/>Second line. <a href="https://last.fm/x">Read more on Last.fm</a>.';
    expect(cleanBiography(bio)).toBe('Abel & co.\nSecond line.');
    expect(cleanBiography('<a href="x">Read more on Last.fm</a>')).toBe('');
    expect(cleanBiography('Caf&#233; &#x27;x&#x27;')).toBe("Café 'x'");
  });
  test('download labels', () => {
    expect(collectionDownloadLabel({ pinned: false, ready: 0, total: 10, downloading: false })).toBe('Download');
    expect(collectionDownloadLabel({ pinned: true, ready: 3, total: 10, downloading: true })).toBe('Downloading 3/10');
    expect(collectionDownloadLabel({ pinned: true, ready: 10, total: 10, downloading: false })).toBe('Saved');
    expect(collectionDownloadLabel({ pinned: true, ready: 4, total: 10, downloading: false })).toBe('4/10 saved');
  });
});

describe('playlist rules', () => {
  test('editability is conservative', () => {
    expect(canEditPlaylist({ owner: 'mav', readonly: false }, 'mav')).toBe(true);
    expect(canEditPlaylist({ owner: 'mav', readonly: undefined }, 'mav')).toBe(true);
    expect(canEditPlaylist({ owner: 'mav', readonly: 'false' }, 'mav')).toBe(false);
    expect(canEditPlaylist({ owner: 'other', readonly: false }, 'mav')).toBe(false);
    expect(canEditPlaylist({ owner: undefined, readonly: false }, 'mav')).toBe(false);
  });
  test('badges', () => {
    expect(playlistBadges({ readonly: true, validUntil: '2026-01-01' })).toEqual(['Smart']);
    expect(playlistBadges({ readonly: true })).toEqual(['Read-only']);
    expect(playlistBadges({ readonly: false, isPublic: true })).toEqual(['Public']);
  });
  test('applyOp', () => {
    expect(applyOp(['a', 'b', 'a'], { kind: 'remove', index: 2 })).toEqual(['a', 'b']);
    expect(applyOp(['a'], { kind: 'remove', index: 3 })).toBeNull();
    expect(applyOp(['a', 'b', 'c'], { kind: 'move', from: 0, to: 2 })).toEqual(['b', 'c', 'a']);
    expect(applyOp(['a'], { kind: 'add', songIds: ['a', 'b'] })).toEqual(['a', 'a', 'b']);
  });
  test('isPermutation respects duplicates', () => {
    expect(isPermutation(['a', 'a', 'b'], ['a', 'b', 'a'])).toBe(true);
    expect(isPermutation(['a', 'a', 'b'], ['a', 'b', 'b'])).toBe(false);
  });
});

describe('checkedPlaylistWrite', () => {
  const pl = (ids: string[], over: Partial<Playlist> = {}): Playlist => ({
    id: 'p1',
    name: 'Road trip',
    owner: 'mav',
    readonly: false,
    songCount: ids.length,
    duration: 0,
    created: '2026-01-01T00:00:00Z',
    changed: '2026-01-02T00:00:00Z',
    entry: ids.map((id) => ({ id, title: id })),
    ...over,
  });
  const errors = {
    isUncertain: (e: unknown) => (e as { kind?: string }).kind === 'network',
    message: (e: unknown) => (e as Error).message,
  };

  function fakeApi(server: { current: Playlist }, opts: { failWrite?: unknown; ignoreWrite?: boolean } = {}) {
    const calls: string[] = [];
    const api: PlaylistWriteApi = {
      async getPlaylist() {
        calls.push('get');
        return structuredClone(server.current);
      },
      async updatePlaylist(_id, changes) {
        calls.push(`update:${JSON.stringify(changes)}`);
        if (opts.failWrite) throw opts.failWrite;
        if (opts.ignoreWrite) return;
        let ids = (server.current.entry ?? []).map((e) => e.id);
        if (changes.songIndexesToRemove) ids = ids.filter((_, i) => !changes.songIndexesToRemove!.includes(i));
        if (changes.songIdsToAdd) ids = [...ids, ...changes.songIdsToAdd];
        server.current = pl(ids, { name: changes.name ?? server.current.name, changed: 'later' });
      },
      async replacePlaylistSongs(_id, songIds) {
        calls.push(`replace:${songIds.join(',')}`);
        if (opts.failWrite) throw opts.failWrite;
        server.current = pl(songIds, { changed: 'later' });
      },
    };
    return { api, calls };
  }

  test('remove: preflight, write, verify', async () => {
    const server = { current: pl(['a', 'b', 'a']) };
    const { api, calls } = fakeApi(server);
    const r = await checkedPlaylistWrite(api, revisionOf(server.current), { kind: 'remove', index: 2 }, errors);
    expect(r.ok).toBe(true);
    expect(calls).toEqual(['get', 'update:{"songIndexesToRemove":[2]}', 'get']);
  });

  test('stale revision sends nothing', async () => {
    const server = { current: pl(['a', 'b']) };
    const expected = revisionOf(pl(['a']));
    const { api, calls } = fakeApi(server);
    const r = await checkedPlaylistWrite(api, expected, { kind: 'add', songIds: ['c'] }, errors);
    expect(r).toMatchObject({ ok: false, reason: 'changed', message: MSG_CHANGED });
    expect(calls).toEqual(['get']);
  });

  test('reorder uses replace with the full order', async () => {
    const server = { current: pl(['a', 'b', 'c']) };
    const { api, calls } = fakeApi(server);
    const r = await checkedPlaylistWrite(api, revisionOf(server.current), { kind: 'move', from: 2, to: 0 }, errors);
    expect(r.ok).toBe(true);
    expect(calls[1]).toBe('replace:c,a,b');
  });

  test('uncertain write reports without retrying', async () => {
    const server = { current: pl(['a']) };
    const { api, calls } = fakeApi(server, { failWrite: { kind: 'network', message: 'timeout' } });
    const r = await checkedPlaylistWrite(api, revisionOf(server.current), { kind: 'rename', name: 'New' }, errors);
    expect(r).toMatchObject({ ok: false, reason: 'uncertain', message: MSG_UNCERTAIN });
    expect(calls.filter((c) => c.startsWith('update'))).toHaveLength(1);
  });

  test('server that ignores the write is reported unconfirmed', async () => {
    const server = { current: pl(['a']) };
    const { api } = fakeApi(server, { ignoreWrite: true });
    const r = await checkedPlaylistWrite(api, revisionOf(server.current), { kind: 'add', songIds: ['b'] }, errors);
    expect(r).toMatchObject({ ok: false, reason: 'unconfirmed', message: MSG_UNCONFIRMED });
  });

  test('size cap and read-only are refused before any request', async () => {
    const server = { current: pl(['a']) };
    const { api, calls } = fakeApi(server);
    const big = Array.from({ length: 2000 }, (_, i) => `s${i}`);
    const r = await checkedPlaylistWrite(api, revisionOf(server.current), { kind: 'add', songIds: big }, errors);
    expect(r).toMatchObject({ ok: false, message: MSG_TOO_LARGE });
    // Read-only (synced/smart) playlists refuse song changes up front; renames are allowed (W09).
    const ro = await checkedPlaylistWrite(api, revisionOf(pl(['a'], { readonly: true })), { kind: 'add', songIds: ['b'] }, errors);
    expect(ro.ok).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe('mix scope caption (parity W13)', () => {
  test('names the scope honestly', () => {
    expect(mixScopeCaption({ offline: true, musicFolderId: 2, folderName: 'Vinyl rips' })).toBe('Offline: mixes use downloaded songs only.');
    expect(mixScopeCaption({ offline: false, musicFolderId: null, folderName: null })).toBe('From all your libraries.');
    expect(mixScopeCaption({ offline: false, musicFolderId: 2, folderName: 'Vinyl rips' })).toBe('From Vinyl rips.');
    expect(mixScopeCaption({ offline: false, musicFolderId: 2, folderName: null })).toBe('From your selected library.');
  });
});
