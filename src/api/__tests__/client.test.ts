import { describe, expect, test } from 'bun:test';

import { MAX_GET_URL, SubsonicClient, extensionsMap } from '../client';
import { SubsonicError, TOO_LARGE } from '../errors';
import type { Account } from '../types';
import { failed, json, mockFetch, ok, param, params } from './mockFetch';

const base: Account = {
  id: '0123456789abcdef',
  baseUrl: 'http://nd.test',
  username: 'shear',
  salt: 'abc123',
  token: '0123456789abcdef0123456789abcdef',
  serverType: 'navidrome',
  serverVersion: '0.64.2',
  openSubsonic: true,
  extensions: { formPost: [1], songLyrics: [1, 2], indexBasedQueue: [1], topSongsByArtistId: [1] },
};

function make(handler: Parameters<typeof mockFetch>[0], extensions = base.extensions) {
  const m = mockFetch(handler);
  return { client: new SubsonicClient({ ...base, extensions }, { fetchImpl: m.fetch }), requests: m.requests };
}

describe('transport', () => {
  test('GET with auth params and f=json; returns the response object', async () => {
    const { client, requests } = make(() => ok({ genres: { genre: [{ value: 'Rock', songCount: 1, albumCount: 1 }] } }));
    const env = await client.get<{ genres: unknown }>('getGenres');
    expect(env.genres).toBeDefined();
    const r = requests[0];
    expect(r.method).toBe('GET');
    expect(r.path).toBe('/rest/getGenres');
    expect(r.params.slice(0, 6)).toEqual([
      ['u', 'shear'],
      ['t', base.token],
      ['s', 'abc123'],
      ['v', '1.16.1'],
      ['c', 'Synthy'],
      ['f', 'json'],
    ]);
  });

  test('failed envelope (HTTP 200) throws SubsonicError with code and kind', async () => {
    const { client } = make(() => failed(70, 'Album not found'));
    const err = (await client.getAlbum('x').catch((e: unknown) => e)) as SubsonicError;
    expect(err).toBeInstanceOf(SubsonicError);
    expect(err.code).toBe(70);
    expect(err.kind).toBe('notFound');
    expect(err.method).toBe('getAlbum');
    expect(err.message).toBe('Album not found');
  });

  test('HTTP errors, HTML bodies and network failures', async () => {
    const e500 = (await make(() => new Response('oops', { status: 500 })).client.ping().catch((e) => e)) as SubsonicError;
    expect(e500.kind).toBe('server');
    expect(e500.httpStatus).toBe(500);

    const e429 = (await make(() => new Response('', { status: 429, headers: { 'Retry-After': '5' } }))
      .client.ping()
      .catch((e) => e)) as SubsonicError;
    expect(e429.retryAfterSec).toBe(5);

    const html = (await make(() => new Response('<html>login</html>', { status: 200 })).client.ping().catch((e) => e)) as SubsonicError;
    expect(html.kind).toBe('invalid');
    expect(html.message).toBe('Invalid JSON response');

    const net = (await make(() => {
      throw new TypeError(`fetch failed http://nd.test/rest/ping?u=shear&t=${base.token}`);
    })
      .client.ping()
      .catch((e) => e)) as SubsonicError;
    expect(net.kind).toBe('network');
    expect(net.message).not.toContain(base.token);
    expect(net.message).not.toContain('nd.test');
  });

  test('timeout and caller abort', async () => {
    const hang = (req: { url: string }, signal?: AbortSignal) =>
      new Promise<Response>((_, reject) => {
        signal?.addEventListener('abort', () => reject(Object.assign(new Error(`aborted ${req.url}`), { name: 'AbortError' })));
      });
    const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) => hang({ url: String(input) }, init?.signal ?? undefined)) as typeof fetch;
    const client = new SubsonicClient(base, { fetchImpl });

    const t = (await client.ping({ timeoutMs: 20 }).catch((e) => e)) as SubsonicError;
    expect(t).toBeInstanceOf(SubsonicError);
    expect(t.kind).toBe('network');
    expect(t.timedOut).toBe(true);

    const c = new AbortController();
    const p = client.getGenres({ signal: c.signal });
    c.abort();
    const a = await p.catch((e) => e);
    expect(a.name).toBe('AbortError');
    expect(a).not.toBeInstanceOf(SubsonicError);
  });

  test('identical in-flight reads share the transport and callers can cancel independently', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { client, requests } = make(async () => {
      await gate;
      return ok({ genres: {} });
    });
    const a = client.getGenres();
    const b = client.getGenres();
    const ctrl = new AbortController();
    const c = client.getGenres({ signal: ctrl.signal });
    ctrl.abort();
    await expect(c).rejects.toMatchObject({ name: 'AbortError' });
    release();
    await Promise.all([a, b]);
    expect(requests.length).toBe(1);
    await client.getGenres();
    expect(requests.length).toBe(2); // settled entries are not cached
  });

  test('post uses form POST when formPost is advertised', async () => {
    const { client, requests } = make(() => ok());
    await client.post('savePlayQueueByIndex', { id: ['a', 'b'], currentIndex: 1 });
    const r = requests[0];
    expect(r.method).toBe('POST');
    expect(r.url).toBe('http://nd.test/rest/savePlayQueueByIndex');
    expect(r.headers['content-type']).toBe('application/x-www-form-urlencoded');
    expect(param(r, 'u')).toBe('shear');
    expect(params(r, 'id')).toEqual(['a', 'b']);
  });

  test('a verification read after a mutation starts a new request', async () => {
    let finish!: (response: Response) => void;
    let reads = 0;
    const { client } = make(req => {
      if (req.path.endsWith('/star')) return ok();
      if (++reads === 1) return new Promise(resolve => { finish = resolve; });
      return ok({ revision: 2 });
    });
    const old = client.get('getStarred2');
    await client.post('star', { id: 'song' });
    expect((await client.get('getStarred2')).revision).toBe(2);
    finish(ok({ revision: 1 }));
    expect((await old).revision).toBe(1);
    expect(reads).toBe(2);
  });

  test('a server with only Last-Modified can revalidate without sending the list', async () => {
    const modified = 'Wed, 29 Jul 2026 08:00:00 GMT';
    const { client, requests } = make(() => new Response(null, { status: 304 }));
    const result = await client.displayMetadata('getMusicFolders', {}, { etag: null, modified }, new AbortController().signal);
    expect(requests[0].headers['if-modified-since']).toBe(modified);
    expect(result.envelope).toBeNull();
    expect(result.modified).toBe(modified);
  });

  test('post falls back to GET and refuses oversized URLs', async () => {
    const { client, requests } = make(() => ok(), {});
    await client.post('star', { id: ['a'] });
    expect(requests[0].method).toBe('GET');
    const ids = Array.from({ length: 400 }, (_, i) => `song-id-number-${i}`);
    const err = (await client.post('createPlaylist', { name: 'x', songId: ids }).catch((e) => e)) as SubsonicError;
    expect(err.message).toBe(TOO_LARGE);
    expect(client.url('createPlaylist', { songId: ids }).length).toBeGreaterThan(MAX_GET_URL);
    expect(requests.length).toBe(1); // nothing was sent
  });
});

describe('typed endpoints default empty collections', () => {
  test('`{}` payloads become []', async () => {
    const { client } = make((req) => {
      switch (req.path) {
        case '/rest/getAlbumList2':
          return ok({ albumList2: {} });
        case '/rest/getStarred2':
          return ok({ starred2: {} });
        case '/rest/getLyricsBySongId':
          return ok({ lyricsList: {} });
        case '/rest/getPlaylists':
          return ok({ playlists: {} });
        case '/rest/getRandomSongs':
          return ok({ randomSongs: {} });
        case '/rest/getTopSongs':
          return ok({ topSongs: {} });
        case '/rest/getNowPlaying':
          return ok({ nowPlaying: {} });
        case '/rest/getArtists':
          return ok({ artists: { lastModified: 1, ignoredArticles: 'The', index: [{ name: 'A' }] } });
        default:
          return ok();
      }
    });
    expect(await client.getAlbumList2('newest', { size: 10 })).toEqual([]);
    expect(await client.getStarred2()).toEqual({ artist: [], album: [], song: [] });
    expect(await client.getLyricsBySongId('s')).toEqual([]);
    expect(await client.getPlaylists()).toEqual([]);
    expect(await client.getRandomSongs()).toEqual([]);
    expect(await client.getTopSongs('X')).toEqual([]);
    expect(await client.getNowPlaying()).toEqual([]);
    expect(await client.getBookmarks()).toEqual([]);
    expect(await client.getShares()).toEqual([]);
    expect(await client.getInternetRadioStations()).toEqual([]);
    expect((await client.getArtists()).index).toEqual([{ name: 'A', artist: [] }]);
  });

  test('nested arrays are defaulted', async () => {
    const { client } = make((req) => {
      if (req.path === '/rest/getAlbum') return ok({ album: { id: 'al', name: 'A', songCount: 0, duration: 0, created: '' } });
      if (req.path === '/rest/getPlaylist')
        return ok({ playlist: { id: 'p', name: 'P', songCount: 0, duration: 0, created: '', changed: '' } });
      if (req.path === '/rest/getArtist') return ok({ artist: { id: 'ar', name: 'X' } });
      return ok({ lyricsList: { structuredLyrics: [{ lang: 'xxx', synced: false }] } });
    });
    expect((await client.getAlbum('al')).song).toEqual([]);
    expect((await client.getPlaylist('p')).entry).toEqual([]);
    expect((await client.getArtist('ar')).album).toEqual([]);
    expect((await client.getLyricsBySongId('s'))[0].line).toEqual([]);
  });

  test('search3 requires its payload', async () => {
    const { client } = make(() => ok());
    const err = (await client.search3('x').catch((e) => e)) as SubsonicError;
    expect(err.kind).toBe('invalid');
  });
});

describe('parameters', () => {
  test('play queue: clamps index on read, clears without currentIndex', async () => {
    const { client, requests } = make((req) =>
      req.path === '/rest/getPlayQueueByIndex'
        ? ok({ playQueueByIndex: { entry: [{ id: 'a', title: 'A' }], currentIndex: 5, username: 'shear', changed: '', changedBy: 'x' } })
        : ok(),
    );
    const q = await client.getPlayQueueByIndex();
    expect(q?.currentIndex).toBe(0);
    expect(q?.position).toBe(0);

    await client.savePlayQueueByIndex([], 3, 100);
    expect(params(requests[1], 'id')).toEqual([]);
    expect(param(requests[1], 'currentIndex')).toBeUndefined();

    await client.savePlayQueueByIndex(['a', 'b', 'a'], 9, 1234.6);
    expect(params(requests[2], 'id')).toEqual(['a', 'b', 'a']);
    expect(param(requests[2], 'currentIndex')).toBe('2');
    expect(param(requests[2], 'position')).toBe('1235');
  });

  test('empty server play queue is null', async () => {
    const { client } = make(() =>
      ok({ playQueueByIndex: { username: 'shear', changed: '0001-01-01T00:00:00Z', changedBy: '' } }),
    );
    expect(await client.getPlayQueueByIndex()).toBeNull();
  });

  test('setRating clamps; star skips empty targets; scrobble sends pairs', async () => {
    const { client, requests } = make(() => ok());
    await client.setRating('s', 7);
    await client.setRating('s', -2);
    expect(param(requests[0], 'rating')).toBe('5');
    expect(param(requests[1], 'rating')).toBe('0');

    await client.star({});
    await client.unstar({ id: [] });
    expect(requests.length).toBe(2);

    await client.star({ albumId: ['al1'] });
    expect(params(requests[2], 'albumId')).toEqual(['al1']);
    expect(params(requests[2], 'id')).toEqual([]);

    await client.scrobble(
      [
        { id: 'a', time: 1000.4 },
        { id: 'b', time: 2000 },
      ],
      true,
    );
    expect(params(requests[3], 'id')).toEqual(['a', 'b']);
    expect(params(requests[3], 'time')).toEqual(['1000', '2000']);
    expect(param(requests[3], 'submission')).toBe('true');
  });

  test('reportPlayback params', async () => {
    const { client, requests } = make(() => ok());
    await client.reportPlayback({ mediaId: 's', positionMs: -5.2, state: 'starting', playbackRate: 0 });
    expect(param(requests[0], 'mediaType')).toBe('song');
    expect(param(requests[0], 'positionMs')).toBe('0');
    expect(param(requests[0], 'playbackRate')).toBe('1');
    expect(param(requests[0], 'ignoreScrobble')).toBeUndefined();
    await client.reportPlayback({ mediaId: 's', positionMs: 1500.7, state: 'stopped', playbackRate: 1.5, ignoreScrobble: true });
    expect(param(requests[1], 'positionMs')).toBe('1501');
    expect(param(requests[1], 'playbackRate')).toBe('1.5');
    expect(param(requests[1], 'ignoreScrobble')).toBe('true');
  });

  test('extension-dependent params', async () => {
    const withExt = make(() => ok({ topSongs: {}, lyricsList: {} }));
    await withExt.client.getTopSongs('Artist', 'ar1', 5);
    await withExt.client.getLyricsBySongId('s');
    expect(param(withExt.requests[0], 'id')).toBe('ar1');
    expect(param(withExt.requests[0], 'artist')).toBe('Artist');
    expect(param(withExt.requests[1], 'enhanced')).toBe('true');

    const without = make(() => ok({ topSongs: {}, lyricsList: {} }), {});
    await without.client.getTopSongs('Artist', 'ar1');
    await without.client.getLyricsBySongId('s');
    expect(param(without.requests[0], 'id')).toBeUndefined();
    expect(param(without.requests[1], 'enhanced')).toBeUndefined();
  });

  test('playlist writes', async () => {
    const { client, requests } = make((req) =>
      req.path === '/rest/createPlaylist'
        ? ok({ playlist: { id: 'p1', name: 'Mix', songCount: 2, duration: 1, created: '', changed: '', entry: [{ id: 'a' }, { id: 'a' }] } })
        : ok(),
    );
    const p = await client.createPlaylist('Mix', ['a', 'a']);
    expect(p.entry.map((s) => s.id)).toEqual(['a', 'a']);
    expect(params(requests[0], 'songId')).toEqual(['a', 'a']);

    await client.replacePlaylistSongs('p1', ['b']);
    expect(param(requests[1], 'playlistId')).toBe('p1');
    expect(param(requests[1], 'name')).toBeUndefined();

    await client.updatePlaylist('p1', { name: 'New', public: false, songIdsToAdd: ['c'], songIndexesToRemove: [0, 2] });
    expect(param(requests[2], 'name')).toBe('New');
    expect(param(requests[2], 'public')).toBe('false');
    expect(params(requests[2], 'songIdToAdd')).toEqual(['c']);
    expect(params(requests[2], 'songIndexToRemove')).toEqual(['0', '2']);
  });

  test('extensionsMap', () => {
    expect(
      extensionsMap([
        { name: 'formPost', versions: [1] },
        { name: 'songLyrics', versions: [1, 2] },
      ]),
    ).toEqual({ formPost: [1], songLyrics: [1, 2] });
  });

  test('has()', () => {
    const { client } = make(() => json({}));
    expect(client.has('songLyrics')).toBe(true);
    expect(client.has('songLyrics', 2)).toBe(true);
    expect(client.has('songLyrics', 3)).toBe(false);
    expect(client.has('sonicSimilarity')).toBe(false);
  });
});
