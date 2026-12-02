import { describe, expect, test } from 'bun:test';

import type { Playlist } from '@/api/types';

import { cleanBiography, downloadToggleAction, genreMixPreset } from './logic';
import {
  MSG_CHANGED,
  MSG_UNCERTAIN,
  MSG_UNCONFIRMED,
  MSG_READONLY_TRACKS,
  canEditPlaylist,
  canEditPlaylistMetadata,
  checkedPlaylistDelete,
  checkedPlaylistWrite,
  isTrackOp,
  editSuccessMessage,
  playlistBadges,
  revisionOf,
  type PlaylistDeleteApi,
  type PlaylistWriteApi,
} from './playlistEdit';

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

const notFound = { kind: 'notFound', message: 'Not found' };
const errors = {
  isUncertain: (e: unknown) => (e as { kind?: string }).kind === 'network',
  isNotFound: (e: unknown) => (e as { kind?: string }).kind === 'notFound',
  message: (e: unknown) => (e as Error).message,
};

function fakeDeleteApi(server: { current: Playlist | null }, opts: { failDelete?: unknown; ignoreDelete?: boolean } = {}) {
  const calls: string[] = [];
  const api: PlaylistDeleteApi = {
    async getPlaylist() {
      calls.push('get');
      if (!server.current) throw notFound;
      return structuredClone(server.current);
    },
    async deletePlaylist() {
      calls.push('delete');
      if (opts.failDelete) throw opts.failDelete;
      if (!opts.ignoreDelete) server.current = null;
    },
  };
  return { api, calls };
}

describe('checkedPlaylistDelete', () => {
  test('preflight, delete, verify gone', async () => {
    const server = { current: pl(['a', 'b']) as Playlist | null };
    const { api, calls } = fakeDeleteApi(server);
    const r = await checkedPlaylistDelete(api, revisionOf(server.current!), errors);
    expect(r.ok).toBe(true);
    expect(calls).toEqual(['get', 'delete', 'get']);
  });

  test('changed playlist sends nothing', async () => {
    const server = { current: pl(['a', 'b', 'c']) as Playlist | null };
    const { api, calls } = fakeDeleteApi(server);
    const r = await checkedPlaylistDelete(api, revisionOf(pl(['a', 'b'])), errors);
    expect(r).toMatchObject({ ok: false, reason: 'changed', message: MSG_CHANGED });
    expect(calls).toEqual(['get']);
  });

  test('already gone counts as deleted without a request', async () => {
    const server = { current: null as Playlist | null };
    const { api, calls } = fakeDeleteApi(server);
    const r = await checkedPlaylistDelete(api, revisionOf(pl(['a'])), errors);
    expect(r.ok).toBe(true);
    expect(calls).toEqual(['get']);
  });

  test('uncertain delete is reported, never retried', async () => {
    const server = { current: pl(['a']) as Playlist | null };
    const { api, calls } = fakeDeleteApi(server, { failDelete: { kind: 'network', message: 'timeout' } });
    const r = await checkedPlaylistDelete(api, revisionOf(server.current!), errors);
    expect(r).toMatchObject({ ok: false, reason: 'uncertain', message: MSG_UNCERTAIN });
    expect(calls.filter((c) => c === 'delete')).toHaveLength(1);
  });

  test('playlist still present after delete is unconfirmed', async () => {
    const server = { current: pl(['a']) as Playlist | null };
    const { api } = fakeDeleteApi(server, { ignoreDelete: true });
    const r = await checkedPlaylistDelete(api, revisionOf(server.current!), errors);
    expect(r).toMatchObject({ ok: false, reason: 'unconfirmed', message: MSG_UNCONFIRMED });
  });

  test('read-only playlist is refused before any request', async () => {
    const server = { current: pl(['a'], { readonly: true }) as Playlist | null };
    const { api, calls } = fakeDeleteApi(server);
    const r = await checkedPlaylistDelete(api, revisionOf(server.current!), errors);
    expect(r.ok).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe('playlist permissions and copy', () => {
  test('only the owner of a writable playlist may edit', () => {
    expect(canEditPlaylist({ owner: 'mav', readonly: false }, 'mav')).toBe(true);
    expect(canEditPlaylist({ owner: 'mav', readonly: true }, 'mav')).toBe(false);
    expect(canEditPlaylist({ owner: 'other', readonly: false }, 'mav')).toBe(false);
    expect(canEditPlaylist({ owner: '', readonly: false }, 'mav')).toBe(false);
    expect(canEditPlaylist({ owner: 'mav', readonly: 'yes' }, 'mav')).toBe(false);
    expect(canEditPlaylist({ owner: 'mav', readonly: false }, null)).toBe(false);
  });

  test('badges', () => {
    expect(playlistBadges({ readonly: true, validUntil: '2026-01-01' })).toEqual(['Smart']);
    expect(playlistBadges({ readonly: true })).toEqual(['Read-only']);
    expect(playlistBadges({ readonly: false, isPublic: true })).toEqual(['Public']);
  });

  test('success messages', () => {
    expect(editSuccessMessage({ kind: 'add', songIds: ['a'] }, 'Road trip')).toBe('Added to Road trip');
    expect(editSuccessMessage({ kind: 'add', songIds: ['a', 'b'] }, 'Road trip')).toBe('Added 2 songs to Road trip');
    expect(editSuccessMessage({ kind: 'remove', index: 0 }, 'Road trip')).toBe('Removed from Road trip');
    expect(editSuccessMessage({ kind: 'move', from: 0, to: 1 }, 'Road trip')).toBe('Order saved');
    expect(editSuccessMessage({ kind: 'rename', name: 'X' }, 'X')).toBe('Renamed to “X”');
  });
});

describe('detail helpers', () => {
  test('download toggle pins unless pinned', () => {
    expect(downloadToggleAction({ pinned: false })).toBe('pin');
    expect(downloadToggleAction({ pinned: true })).toBe('unpin');
  });

  test('genre mix preset filters by the genre', () => {
    const p = genreMixPreset(' Hip-Hop ');
    expect(p.title).toBe('Hip-Hop mix');
    expect(p.personal).toBe(false);
    expect(p.recipe).toMatchObject({ kind: 'mix', options: { mode: 'discovery', genre: 'Hip-Hop' } });
    expect(p.id.startsWith('genre-')).toBe(true);
  });

  test('biography loses links and trailing Last.fm credit', () => {
    expect(cleanBiography('A band from Leeds. <a href="https://www.last.fm/music/x">Read more on Last.fm</a>')).toBe('A band from Leeds.');
    expect(cleanBiography('A band. Read more on Last.fm.')).toBe('A band.');
    expect(cleanBiography('Formed in 1999 (https://example.com/x) in Leeds.')).toBe('Formed in 1999 in Leeds.');
    expect(cleanBiography('<p>One &amp; two</p><p>Three</p>')).toBe('One & two\n\nThree');
    expect(cleanBiography('  ')).toBe('');
  });
});

describe('local top songs', () => {
  test('never-played songs are not called top songs', async () => {
    const { localTopSongs } = await import('./logic');
    const rows = [
      { id: 'a', playCount: 0, starredAt: null, userRating: 0 },
      { id: 'b', playCount: 3, starredAt: null, userRating: 0 },
      { id: 'c', playCount: 0, starredAt: '2026-01-01', userRating: 0 },
    ];
    expect(localTopSongs(rows).map((r) => r.id)).toEqual(['b', 'c']);
    expect(localTopSongs([{ id: 'x', playCount: 0, starredAt: null, userRating: 0 }])).toEqual([]);
  });
});

describe('ops from on-screen rows (hidden entries keep their server positions)', () => {
  // Server order a, x, b, a — `x` is not in the local index, so the screen renders a(0), b(2), a(3).
  const ids = ['a', 'x', 'b', 'a'];
  const rows = [
    { id: 'a', position: 0 },
    { id: 'b', position: 2 },
    { id: 'a', position: 3 },
  ];

  test('rows match the occurrence list only at their own positions', async () => {
    const { rowsMatchOccurrences } = await import('./playlistEdit');
    expect(rowsMatchOccurrences(rows, ids)).toBe(true);
    expect(rowsMatchOccurrences([{ id: 'b', position: 1 }], ids)).toBe(false);
    expect(rowsMatchOccurrences([{ id: 'a', position: 9 }], ids)).toBe(false);
  });

  test('remove addresses the tapped occurrence, not the list index', async () => {
    const { applyOp, removeOpFor } = await import('./playlistEdit');
    const op = removeOpFor(ids, rows[2]);
    expect(op).toEqual({ kind: 'remove', index: 3 });
    expect(applyOp(ids, op!)).toEqual(['a', 'x', 'b']);
    // A stale row (list changed under it) sends nothing.
    expect(removeOpFor(['b', 'a'], rows[1])).toBeNull();
  });

  test('up/down moves past the neighbour and leaves hidden entries in order', async () => {
    const { applyOp, moveOpFor } = await import('./playlistEdit');
    const down = moveOpFor(ids, rows[0], rows[1]);
    expect(down).toEqual({ kind: 'move', from: 0, to: 2 });
    expect(applyOp(ids, down!)).toEqual(['x', 'b', 'a', 'a']);
    const up = moveOpFor(ids, rows[1], rows[0]);
    expect(up).toEqual({ kind: 'move', from: 2, to: 0 });
    expect(applyOp(ids, up!)).toEqual(['b', 'a', 'x', 'a']);
    expect(moveOpFor(ids, rows[0], rows[0])).toBeNull();
    expect(moveOpFor(['x', 'a'], rows[0], rows[1])).toBeNull();
  });

  test('a checked move with a hidden entry sends the full order and verifies it', async () => {
    const { checkedPlaylistWrite, moveOpFor } = await import('./playlistEdit');
    const server = { current: pl(ids) };
    const sent: string[][] = [];
    const api = {
      getPlaylist: async () => structuredClone(server.current),
      updatePlaylist: async () => undefined,
      replacePlaylistSongs: async (_id: string, songIds: string[]) => {
        sent.push(songIds);
        server.current = pl(songIds, { changed: '2026-01-03T00:00:00Z' });
      },
    };
    const expected = revisionOf(pl(ids));
    const res = await checkedPlaylistWrite(api, expected, moveOpFor(ids, rows[1], rows[2])!, errors);
    expect(res.ok).toBe(true);
    expect(sent).toEqual([['a', 'x', 'a', 'b']]);
  });

  test('a revision built from rendered rows only would never match (regression)', async () => {
    const { checkedPlaylistWrite } = await import('./playlistEdit');
    const server = { current: pl(ids) };
    let writes = 0;
    const api = {
      getPlaylist: async () => structuredClone(server.current),
      updatePlaylist: async () => {
        writes++;
      },
      replacePlaylistSongs: async () => {
        writes++;
      },
    };
    const renderedOnly = { ...revisionOf(pl(ids)), trackIds: rows.map((r) => r.id) };
    const res = await checkedPlaylistWrite(api, renderedOnly, { kind: 'remove', index: 1 }, errors);
    expect(res).toMatchObject({ ok: false, reason: 'changed', message: MSG_CHANGED });
    expect(writes).toBe(0);
  });
});

describe('detail copy helpers', () => {
  test('album track subtitle shows a different track artist and the duration', async () => {
    const { albumTrackSubtitle } = await import('./logic');
    expect(albumTrackSubtitle('The Weeknd', 'The Weeknd', 230)).toBe('3:50');
    expect(albumTrackSubtitle('Daft Punk', 'The Weeknd', 230)).toBe('Daft Punk · 3:50');
    expect(albumTrackSubtitle('', 'The Weeknd', 0)).toBe('');
    expect(albumTrackSubtitle(null, null, 61)).toBe('1:01');
  });

  test('counts use grouping and singular forms', async () => {
    const { countLabel } = await import('./logic');
    expect(countLabel(1, 'album', 'albums')).toBe('1 album');
    expect(countLabel(2044, 'song', 'songs')).toBe('2,044 songs');
  });

  test('genre song list only claims "Most played" when something was played', async () => {
    const { genreSongsTitle } = await import('./logic');
    expect(genreSongsTitle([{ playCount: 0 }, { playCount: 0 }])).toBe('Songs');
    expect(genreSongsTitle([{ playCount: 0 }, { playCount: 4 }])).toBe('Most played');
    expect(genreSongsTitle([])).toBe('Songs');
  });

  test('biography toggle only for long text', async () => {
    const { biographyNeedsToggle } = await import('./logic');
    expect(biographyNeedsToggle('A band from Leeds.')).toBe(false);
    expect(biographyNeedsToggle('x'.repeat(300))).toBe(true);
    expect(biographyNeedsToggle('one\ntwo\nthree\nfour')).toBe(true);
  });
});

/** Fake server that applies updatePlaylist like Navidrome 0.64.2 (metadata ok on read-only, tracks refused). */
function fakeWriteApi(server: { current: Playlist }, opts: { dropComment?: boolean } = {}) {
  const calls: { method: string; changes?: unknown }[] = [];
  let tick = 2;
  const api: PlaylistWriteApi = {
    async getPlaylist() {
      calls.push({ method: 'get' });
      return structuredClone(server.current);
    },
    async updatePlaylist(_id, changes) {
      calls.push({ method: 'update', changes });
      const touchesTracks = !!(changes.songIdsToAdd?.length || changes.songIndexesToRemove?.length);
      if (touchesTracks && server.current.readonly) throw Object.assign(new Error('Not allowed'), { kind: 'forbidden' });
      const next = { ...server.current, changed: `2026-01-0${++tick}T00:00:00Z` };
      if (changes.name !== undefined) next.name = changes.name;
      if (changes.comment !== undefined && !opts.dropComment) next.comment = changes.comment || undefined;
      if (changes.public !== undefined) next.public = changes.public || undefined;
      server.current = next;
    },
    async replacePlaylistSongs() {
      throw new Error('unused');
    },
  };
  return { api, calls };
}

describe('playlist metadata (parity W09)', () => {
  test('metadata rights are separate from track rights', () => {
    expect(canEditPlaylistMetadata({ owner: 'mav' }, 'mav')).toBe(true);
    expect(canEditPlaylistMetadata({ owner: 'other' }, 'mav')).toBe(false);
    expect(canEditPlaylistMetadata({ owner: '' }, 'mav')).toBe(false);
    // Synced playlist: owner may rename/describe/publish, never edit songs.
    expect(canEditPlaylistMetadata({ owner: 'mav' }, 'mav') && !canEditPlaylist({ owner: 'mav', readonly: true }, 'mav')).toBe(true);
    expect(isTrackOp({ kind: 'comment', comment: 'x' })).toBe(false);
    expect(isTrackOp({ kind: 'add', songIds: ['a'] })).toBe(true);
  });

  test('comment on a read-only playlist is sent once and verified by re-read', async () => {
    const server = { current: pl(['a', 'b'], { readonly: true }) };
    const { api, calls } = fakeWriteApi(server);
    const r = await checkedPlaylistWrite(api, revisionOf(server.current), { kind: 'comment', comment: '  Late night drives  ' }, errors);
    expect(r.ok).toBe(true);
    expect(server.current.comment).toBe('Late night drives');
    expect(calls.map((c) => c.method)).toEqual(['get', 'update', 'get']);
  });

  test('public toggle verifies the flag (Navidrome omits public when false)', async () => {
    const server = { current: pl(['a'], { public: true }) };
    const { api } = fakeWriteApi(server);
    const off = await checkedPlaylistWrite(api, revisionOf(server.current), { kind: 'public', isPublic: false }, errors);
    expect(off.ok).toBe(true);
    expect(server.current.public).toBeUndefined();
    const on = await checkedPlaylistWrite(api, revisionOf(server.current), { kind: 'public', isPublic: true }, errors);
    expect(on.ok).toBe(true);
  });

  test('a comment the server did not keep is unconfirmed', async () => {
    const server = { current: pl(['a']) };
    const { api } = fakeWriteApi(server, { dropComment: true });
    const r = await checkedPlaylistWrite(api, revisionOf(server.current), { kind: 'comment', comment: 'Kept?' }, errors);
    expect(r).toMatchObject({ ok: false, reason: 'unconfirmed', message: MSG_UNCONFIRMED });
  });

  test('track edits on a read-only playlist are refused before any request', async () => {
    const server = { current: pl(['a'], { readonly: true }) };
    const { api, calls } = fakeWriteApi(server);
    const r = await checkedPlaylistWrite(api, revisionOf(server.current), { kind: 'add', songIds: ['b'] }, errors);
    expect(r).toMatchObject({ ok: false, reason: 'invalid', message: MSG_READONLY_TRACKS });
    expect(calls).toEqual([]);
  });

  test('success copy', () => {
    expect(editSuccessMessage({ kind: 'comment', comment: 'x' }, 'Road trip')).toBe('Description saved');
    expect(editSuccessMessage({ kind: 'comment', comment: ' ' }, 'Road trip')).toBe('Description removed');
    expect(editSuccessMessage({ kind: 'public', isPublic: true }, 'Road trip')).toBe('Road trip is public');
  });
});
