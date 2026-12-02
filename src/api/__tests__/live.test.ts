// Live integration test against a disposable Navidrome test server.
// Runs only when ND_TEST_URL, ND_TEST_USER and ND_TEST_PASSWORD are set, e.g.:
//   set -a; source /tmp/shear-nd-test.env; set +a; bun test src/api/__tests__/live.test.ts
// Never point this at a real server: it creates/deletes playlists, stars/unstars a song,
// reports playback and overwrites the saved play queue (restored afterwards).

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';

import { accountIdFor, login, probeServer, type AuthDeps } from '../authCore';
import { SubsonicClient } from '../client';
import { SubsonicError, friendlyMessage } from '../errors';
import type { Account, Song } from '../types';
import { coverArtUrl, downloadUrl, streamUrl } from '../urls';
import { md5Hex } from '../../lib/md5';

const URL_ = process.env.ND_TEST_URL;
const USER = process.env.ND_TEST_USER;
const PASS = process.env.ND_TEST_PASSWORD;
const enabled = Boolean(URL_ && USER && PASS);

const deps: AuthDeps = {
  fetchImpl: fetch,
  randomSalt: () => randomBytes(16).toString('hex'),
  sha256Hex: async (s) => createHash('sha256').update(s, 'utf8').digest('hex'),
};

/** Reads at most `limit` bytes of a response body, then cancels the transfer. */
async function readPrefix(res: Response, limit: number): Promise<Uint8Array> {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < limit) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(value);
    total += value.length;
  }
  await reader.cancel().catch(() => undefined);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out.slice(0, limit);
}

describe.skipIf(!enabled)('live Navidrome', () => {
  let account: Account;
  let client: SubsonicClient;
  let songs: Song[] = [];
  let savedQueue: { ids: string[]; index: number; position: number } | null = null;

  beforeAll(async () => {
    if (URL_ !== 'http://127.0.0.1:4545') throw new Error('Live tests require the disposable localhost:4545 fixture.');
    account = await login(deps, URL_!, USER!, PASS!);
    client = new SubsonicClient(account);
    const q = await client.getPlayQueueByIndex();
    if (q) savedQueue = { ids: q.entry.map((s) => s.id), index: q.currentIndex, position: q.position ?? 0 };
  });

  afterAll(async () => {
    if (!client) return;
    // Restore the server-side play queue we overwrote.
    if (savedQueue) await client.savePlayQueueByIndex(savedQueue.ids, savedQueue.index, savedQueue.position);
    else await client.savePlayQueueByIndex([], 0, 0);
  });

  test('probe identifies Navidrome without credentials (scheme added, trailing slash removed)', async () => {
    const bare = URL_!.replace(/^https?:\/\//, '') + '/';
    const p = await probeServer(deps, bare);
    expect(p.ok).toBe(true);
    expect(p.type).toBe('navidrome');
    expect(p.openSubsonic).toBe(true);
    expect(p.serverVersion).toMatch(/^0\.64/);
    expect(p.normalizedUrl).toBe(URL_!.replace(/\/+$/, ''));
  });

  test('probe of an unreachable server reports a friendly error', async () => {
    const p = await probeServer(deps, 'http://127.0.0.1:9', { timeoutMs: 3000 });
    expect(p.ok).toBe(false);
    expect(p.error).toBe('Unable to reach 127.0.0.1:9. Check the server address and connection.');
  });

  test('login via /auth/login yields a token pair, extensions, user and a stable id', async () => {
    expect(account.serverType).toBe('navidrome');
    expect(account.token).toMatch(/^[0-9a-f]{32}$/);
    expect(account.salt.length).toBeGreaterThan(0);
    expect(account.username.toLowerCase()).toBe(USER!.toLowerCase());
    expect(account.id).toMatch(/^[0-9a-f]{16}$/);
    expect(account.id).toBe(await accountIdFor(deps, account.baseUrl, account.username));
    expect(account.extensions.formPost).toEqual([1]);
    expect(account.extensions.songLyrics).toContain(2);
    expect(account.extensions.indexBasedQueue).toEqual([1]);
    expect(account.extensions.playbackReport).toEqual([1]);
    expect(typeof account.isAdmin).toBe('boolean');
    expect(client.has('formPost')).toBe(true);
    expect(client.has('songLyrics', 2)).toBe(true);
    expect(client.has('apiKeyAuthentication')).toBe(false);
  });

  test('md5 token fallback (random salt) authenticates', async () => {
    const salt = randomBytes(16).toString('hex');
    const md5Client = new SubsonicClient({ ...account, salt, token: md5Hex(PASS! + salt) });
    const pong = await md5Client.ping();
    expect(pong.status).toBe('ok');
  });

  test('wrong password is an auth error with the accepted copy', async () => {
    const err = await login(deps, URL_!, USER!, `${PASS!}-wrong`).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SubsonicError);
    expect((err as SubsonicError).kind).toBe('auth');
    expect(friendlyMessage(err)).toBe('Sign-in was rejected. Check your username and password.');
  });

  test('getScanStatus', async () => {
    const s = await client.getScanStatus();
    expect(typeof s.scanning).toBe('boolean');
    // While a quick/full scan runs, count is progress, including an initial zero.
    expect(s.count).toBeGreaterThanOrEqual(0);
    expect(typeof s.lastScan).toBe('string');
  });

  test('full search3 paging returns every song exactly once', async () => {
    const pageSize = 500;
    const seen = new Map<string, Song>();
    let pages = 0;
    for (let offset = 0; ; ) {
      const r = await client.search3('', { songCount: pageSize, songOffset: offset, artistCount: 0, albumCount: 0 });
      expect(r.artist).toEqual([]);
      expect(r.album).toEqual([]);
      if (r.song.length === 0) break;
      for (const s of r.song) seen.set(s.id, s);
      offset += r.song.length;
      pages++;
      expect(pages).toBeLessThan(100);
    }
    songs = [...seen.values()];
    const status = await client.getScanStatus();
    expect(songs.length).toBeGreaterThan(0);
    if (!status.scanning) expect(songs.length).toBe(status.count);
    else expect(status.count).toBeLessThanOrEqual(songs.length);
    expect(songs.every((s) => typeof s.title === 'string' && s.isDir === false)).toBe(true);
  });

  test('getAlbum returns its songs in order', async () => {
    const albumId = songs.find((s) => s.albumId)!.albumId!;
    const album = await client.getAlbum(albumId);
    expect(album.id).toBe(albumId);
    expect(album.song.length).toBe(album.songCount);
    expect(album.song.every((s) => s.albumId === albumId)).toBe(true);
    expect(typeof album.userRating).toBe('number'); // AlbumID3.userRating is always present on ND
  });

  test('getAlbum of an unknown id is notFound (70)', async () => {
    const err = await client.getAlbum('does-not-exist').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SubsonicError);
    expect((err as SubsonicError).code).toBe(70);
    expect((err as SubsonicError).kind).toBe('notFound');
  });

  test('star / getStarred2 / unstar round trip', async () => {
    const target = songs.find((s) => !s.starred)!;
    try {
      await client.star({ id: [target.id] });
      const starred = await client.getStarred2();
      expect(starred.song.some((s) => s.id === target.id)).toBe(true);
      expect(Array.isArray(starred.album)).toBe(true);
      expect(Array.isArray(starred.artist)).toBe(true);
    } finally {
      await client.unstar({ id: [target.id] });
    }
    const after = await client.getStarred2();
    expect(after.song.some((s) => s.id === target.id)).toBe(false);
  });

  test('playlist create / update / replace / delete', async () => {
    const [a, b, c] = songs;
    const name = `beatly-live-${randomBytes(4).toString('hex')}`;
    const created = await client.createPlaylist(name, [a.id, b.id]);
    try {
      expect(created.name).toBe(name);
      expect(created.readonly).toBe(false);
      expect(created.entry.map((s) => s.id)).toEqual([a.id, b.id]);

      // Removals apply to original indices first, then additions are appended.
      await client.updatePlaylist(created.id, {
        name: `${name}-renamed`,
        comment: 'live test',
        songIdsToAdd: [c.id],
        songIndexesToRemove: [0],
      });
      const updated = await client.getPlaylist(created.id);
      expect(updated.name).toBe(`${name}-renamed`);
      expect(updated.comment).toBe('live test');
      expect(updated.entry.map((s) => s.id)).toEqual([b.id, c.id]);

      const replaced = await client.replacePlaylistSongs(created.id, [c.id, c.id, a.id]);
      expect(replaced.entry.map((s) => s.id)).toEqual([c.id, c.id, a.id]); // duplicates kept

      const listed = await client.getPlaylists();
      expect(listed.some((p) => p.id === created.id)).toBe(true);
    } finally {
      await client.deletePlaylist(created.id);
    }
    const gone = await client.getPlaylist(created.id).catch((e: unknown) => e);
    expect((gone as SubsonicError).kind).toBe('notFound');
  });

  test('getLyricsBySongId finds synced lyrics; songs without lyrics return []', async () => {
    let withLyrics: { id: string; synced: boolean; lines: number } | null = null;
    let withoutChecked = false;
    // Bounded scan with early stop (a handful of songs in this library have lyrics).
    for (let i = 0; i < songs.length && !withLyrics; i += 16) {
      const batch = songs.slice(i, i + 16);
      const results = await Promise.all(batch.map((s) => client.getLyricsBySongId(s.id)));
      results.forEach((docs, j) => {
        if (!docs.length) withoutChecked = true;
        const synced = docs.find((d) => d.synced);
        if (synced && !withLyrics) withLyrics = { id: batch[j].id, synced: true, lines: synced.line.length };
      });
    }
    expect(withoutChecked).toBe(true);
    expect(withLyrics).not.toBeNull();
    const docs = await client.getLyricsBySongId(withLyrics!.id);
    const main = docs.find((d) => d.synced)!;
    expect(main.kind).toBe('main'); // enhanced=true is sent because songLyrics v2 is advertised
    expect(main.line.length).toBeGreaterThan(0);
    expect(main.line.every((l) => typeof l.value === 'string')).toBe(true);
    expect(main.line.some((l) => typeof l.start === 'number')).toBe(true);
  }, 60_000);

  test('reportPlayback shows up in getNowPlaying', async () => {
    const song = songs.find((s) => (s.duration ?? 0) > 60)!;
    await client.reportPlayback({ mediaId: song.id, positionMs: 0, state: 'starting' });
    await client.reportPlayback({ mediaId: song.id, positionMs: 1500, state: 'playing', playbackRate: 1 });
    const now = await client.getNowPlaying();
    const mine = now.find((e) => e.id === song.id && e.playerName === 'Synthy');
    expect(mine).toBeDefined();
    expect(mine!.state).toBe('playing');
    expect(mine!.positionMs).toBeGreaterThanOrEqual(1500);
    // Below the scrobble threshold and ignoreScrobble: no play count change.
    await client.reportPlayback({ mediaId: song.id, positionMs: 1500, state: 'stopped', ignoreScrobble: true });
    const after = await client.getNowPlaying();
    expect(after.some((e) => e.id === song.id && e.playerName === 'Synthy')).toBe(false);
  });

  test('savePlayQueueByIndex / getPlayQueueByIndex keep duplicates, index and position', async () => {
    const [a, b] = songs;
    await client.savePlayQueueByIndex([a.id, b.id, a.id], 2, 12_345);
    const q = await client.getPlayQueueByIndex();
    expect(q).not.toBeNull();
    expect(q!.entry.map((s) => s.id)).toEqual([a.id, b.id, a.id]);
    expect(q!.currentIndex).toBe(2);
    expect(q!.position).toBe(12_345);
    expect(q!.changedBy).toBe('Synthy');

    await client.savePlayQueueByIndex([], 0, 0);
    expect(await client.getPlayQueueByIndex()).toBeNull();
  });

  test('getRandomSongs is bounded and never deduplicated between callers', async () => {
    let calls = 0;
    const counting = new SubsonicClient(account, {
      fetchImpl: ((input: RequestInfo | URL, init?: RequestInit) => {
        calls++;
        return fetch(input, init);
      }) as typeof fetch,
    });
    const [r1, r2] = await Promise.all([counting.getRandomSongs({ size: 25 }), counting.getRandomSongs({ size: 25 })]);
    expect(calls).toBe(2);
    expect(r1.length).toBeGreaterThan(0);
    expect(r1.length).toBeLessThanOrEqual(25);
    expect(r2.length).toBeLessThanOrEqual(25);
  });

  test('identical concurrent reads share one request', async () => {
    let calls = 0;
    const counting = new SubsonicClient(account, {
      fetchImpl: ((input: RequestInfo | URL, init?: RequestInit) => {
        calls++;
        return fetch(input, init);
      }) as typeof fetch,
    });
    const [g1, g2] = await Promise.all([counting.getGenres(), counting.getGenres()]);
    expect(calls).toBe(1);
    expect(g1).toBe(g2);
  });

  test('getSimilarSongs2 returns songs (possibly empty) with ids', async () => {
    const seed = songs.find((s) => s.artistId)!;
    const similar = await client.getSimilarSongs2(seed.artistId!, 20, { timeoutMs: 30_000 });
    expect(Array.isArray(similar)).toBe(true);
    expect(similar.every((s) => typeof s.id === 'string')).toBe(true);
    const bySong = await client.getSimilarSongs(seed.id, 10, { timeoutMs: 30_000 });
    expect(Array.isArray(bySong)).toBe(true);
  }, 65_000);

  test('getGenres', async () => {
    const genres = await client.getGenres();
    expect(genres.length).toBeGreaterThan(0);
    expect(genres.every((g) => typeof g.value === 'string' && typeof g.songCount === 'number')).toBe(true);
  });

  test('getCoverArt URL returns an image', async () => {
    const album = await client.getAlbum(songs.find((s) => s.albumId)!.albumId!);
    expect(album.coverArt).toBeTruthy();
    const res = await fetch(coverArtUrl(account, album.coverArt!, 300));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type') ?? '').toMatch(/^image\//);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(bytes.length).toBeGreaterThan(100);
  });

  test('original stream URL returns audio and honours Range', async () => {
    const song = songs.find((s) => (s.size ?? 0) > 4096)!;
    const url = streamUrl(account, song.id, { kind: 'original' });
    expect(url).toContain('format=raw');

    const full = await fetch(url);
    expect(full.status).toBe(200);
    expect(full.headers.get('content-type') ?? '').toMatch(/^audio\//);
    expect(full.headers.get('accept-ranges')).toBe('bytes');
    const prefix = await readPrefix(full, 2048);
    expect(prefix.length).toBe(2048);

    const ranged = await fetch(url, { headers: { Range: 'bytes=1024-2047' } });
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get('content-range')).toBe(`bytes 1024-2047/${song.size}`);
    const part = new Uint8Array(await ranged.arrayBuffer());
    expect(part.length).toBe(1024);
    expect([...part]).toEqual([...prefix.slice(1024, 2048)]);
  });

  test('transcoded stream URL returns mp3 audio', async () => {
    const song = songs.find((s) => s.suffix === 'flac') ?? songs[0];
    const res = await fetch(streamUrl(account, song.id, { kind: 'transcode', format: 'mp3', maxBitRate: 128 }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('audio/mpeg');
    const head = await readPrefix(res, 4096);
    expect(head.length).toBeGreaterThan(0);
  }, 30_000);

  test('original download URL is Range-resumable', async () => {
    const song = songs.find((s) => (s.size ?? 0) > 4096)!;
    const res = await fetch(downloadUrl(account, song.id, { kind: 'original' }), { headers: { Range: 'bytes=0-511' } });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-type') ?? '').toMatch(/^audio\//);
    expect((await res.arrayBuffer()).byteLength).toBe(512);
  });

  test('error messages never contain credentials', async () => {
    const err = await client.getSong('nope').catch((e: unknown) => e);
    const text = `${(err as Error).message} ${friendlyMessage(err)}`;
    expect(text).not.toContain(account.token);
    expect(text).not.toContain(account.salt);
  });
});
