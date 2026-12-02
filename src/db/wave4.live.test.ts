import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';
import { login, type AuthDeps } from '../api/authCore';
import { fetchAvatarImage } from '../api/avatarCore';
import { SubsonicClient } from '../api/client';
import { registerSecret, TranscodeExpiredError } from '../api/errors';
import { guardedFetch } from '../api/transport';
import { updateNetworkPolicy } from '../api/networkPolicy';
import type { Account, ClientInfo } from '../api/types';
import { createSessionStore } from '../state/sessionStore';
import { createSettingsStore } from '../state/settingsStore';
import { currentAccountId, db, detachCurrentDb, setCurrentDb, type SQLiteDatabase } from './core';
import { albumsByYear, highestRatedAlbums, listAlbums } from './repo/albums';
import { albumArtists, allArtists } from './repo/artists';
import { listGenres } from './repo/genres';
import { setPlaylistStarred, setPlaylistRating, setRatingLocal } from './repo/annotations';
import { getPlaylist, savePlaylistLocal } from './repo/playlists';
import { songsByGenre } from './repo/songs';
import { migrate } from './schema';
import { refreshPlaylistWith, runSync } from './syncEngine';
import { createBunDb } from './testing/bunSqlite';

const URL_ = process.env.ND_TEST_URL;
const USER = process.env.ND_TEST_USER;
const PASS = process.env.ND_TEST_PASSWORD;
const enabled = Boolean(URL_ && USER && PASS);
let fixtureNativeToken = '';
const captureLogin = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const response = await fetch(input, init);
  if (String(input) === `${URL_}/auth/login` && response.ok) {
    const payload = await response.clone().json();
    if (payload.isAdmin && typeof payload.token === 'string') {
      fixtureNativeToken = payload.token; registerSecret(fixtureNativeToken);
    }
  }
  return response;
}) as typeof fetch;
const deps: AuthDeps = { fetchImpl: captureLogin, randomSalt: () => randomBytes(16).toString('hex'),
  sha256Hex: async value => createHash('sha256').update(value).digest('hex') };
async function pages<T>(read: (offset: number, limit: number) => Promise<T[]>, size = 37): Promise<T[]> {
  const out: T[] = [];
  for (let offset = 0; ; offset += size) { const page = await read(offset, size); out.push(...page); if (page.length < size) return out; }
}
const ids = (rows: { id: string }[]) => rows.map(r => r.id).sort();

describe.skipIf(!enabled)('wave 4 live API/data parity', () => {
  let account: Account;
  let client: SubsonicClient;
  let conn: SQLiteDatabase;
  const createdPlaylists: string[] = [];
  beforeAll(async () => {
    if (URL_ !== 'http://127.0.0.1:4545') throw new Error('Live tests require the disposable localhost:4545 fixture.');
    account = await login(deps, URL_!, USER!, PASS!);
    client = new SubsonicClient(account);
    await detachCurrentDb(); conn = createBunDb(); await migrate(conn); setCurrentDb(conn, account.id);
    await runSync(conn, client, { force: true });
  }, 120000);
  afterAll(async () => {
    for (const id of createdPlaylists) await client.deletePlaylist(id).catch(() => undefined);
    await detachCurrentDb(); await conn?.closeAsync();
  });

  test('W10 all artists/album artists, genre directory and complete genre pages match the server', async () => {
    const [all, albums, artistsResponse, genres] = await Promise.all([allArtists(), albumArtists(), client.getArtists(), client.getGenres()]);
    expect(ids(albums)).toEqual(ids(artistsResponse.index.flatMap(i => i.artist ?? [])));
    expect(all.length).toBeGreaterThan(albums.length);
    expect((await pages((offset, limit) => listGenres({ offset, limit }))).map(g => g.name).sort()).toEqual(genres.filter(g => g.songCount > 0).map(g => g.value).sort());
    const genre = genres.sort((a, b) => b.songCount - a.songCount)[0].value;
    const [serverSongs, localSongs, serverAlbums, localAlbums] = await Promise.all([
      pages((offset, limit) => client.getSongsByGenre(genre, limit, offset)),
      pages((offset, limit) => songsByGenre(genre, { offset, limit })),
      pages((offset, limit) => client.getAlbumList2('byGenre', { genre, offset, size: limit })),
      pages((offset, limit) => listAlbums({ genre, offset, limit })),
    ]);
    expect(ids(localSongs)).toEqual(ids(serverSongs)); expect(ids(localAlbums)).toEqual(ids(serverAlbums));
    expect(localSongs.length).toBeGreaterThan(200);
  }, 60000);

  test('W10 year scopes match Navidrome release-year endpoint membership, both directions', async () => {
    for (const [fromYear, toYear] of [[2000, 2024], [2024, 2000], [1990, 1999], [2000, 2000]]) {
      const server = await pages((offset, size) => client.getAlbumList2('byYear', { fromYear, toYear, offset, size }));
      const local = await pages((offset, limit) => albumsByYear(fromYear, toYear, { offset, limit }));
      expect(ids(local)).toEqual(ids(server));
      // Distinct chronological values must follow the server even when the display year is outside the range.
      const positions = new Map(server.map((a, n) => [a.id, n]));
      const release = (a: typeof local[number]) => a.originalReleaseDate ?? String(a.year ?? '');
      for (let n = 1; n < local.length; n++) {
        if (release(local[n]) !== release(local[n - 1])) expect(positions.get(local[n].id)!).toBeGreaterThan(positions.get(local[n - 1].id)!);
      }
    }
  }, 60000);

  test('W10 highest-rated only includes rated albums and matches server after confirmed rating', async () => {
    const [album] = await listAlbums({ limit: 1 });
    const before = (await client.getAlbum(album.id)).userRating ?? 0;
    try {
      await client.setRating(album.id, 5); await setRatingLocal('album', album.id, 5);
      const server = await pages((offset, size) => client.getAlbumList2('highest', { offset, size }));
      const local = await pages((offset, limit) => highestRatedAlbums({ offset, limit }));
      expect(ids(local)).toEqual(ids(server)); expect(local.every(a => a.userRating > 0)).toBe(true);
    } finally { await client.setRating(album.id, before); await setRatingLocal('album', album.id, before); }
  });

  test('W04 offline sync makes no live requests and retains the snapshot until one online refresh', async () => {
    let calls = 0;
    const observed = new SubsonicClient(account, { fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls++; return fetch(input, init);
    }) as typeof fetch });
    const before = await conn.getAllAsync('SELECT id, name FROM albums ORDER BY id');
    try {
      for (const patch of [{ connected: false, offlineMode: false }, { connected: true, offlineMode: true }]) {
        updateNetworkPolicy(patch);
        await expect(runSync(conn, observed, { force: true })).rejects.toMatchObject({ kind: 'offline' });
      }
      expect(calls).toBe(0);
      expect(await conn.getAllAsync('SELECT id, name FROM albums ORDER BY id')).toEqual(before);
    } finally { updateNetworkPolicy({ connected: true, offlineMode: false }); }
    await runSync(conn, observed);
    expect(calls).toBeGreaterThan(0);
    expect(await conn.getAllAsync('SELECT id, name FROM albums ORDER BY id')).toEqual(before);
  });

  test('W09 comment/public reread and locally confirmed playlist annotations survive full/light refresh', async () => {
    const [song] = (await client.search3('', { songCount: 1, artistCount: 0, albumCount: 0 })).song;
    const playlist = await client.createPlaylist(`Beatly wave4 ${Date.now()}`, [song.id]); createdPlaylists.push(playlist.id);
    await savePlaylistLocal(playlist);
    await client.updatePlaylist(playlist.id, { comment: 'wave4 confirmed comment', public: true });
    await setPlaylistStarred(client, playlist.id, true); await setPlaylistRating(client, playlist.id, 4);
    const starred = (await getPlaylist(playlist.id))?.starredAt;
    expect(typeof starred).toBe('string');
    await refreshPlaylistWith(conn, client, playlist.id); await runSync(conn, client); await runSync(conn, client, { force: true });
    expect(await getPlaylist(playlist.id)).toMatchObject({ comment: 'wave4 confirmed comment', isPublic: true, userRating: 4, starredAt: starred });
    const readback = await client.getPlaylist(playlist.id);
    expect('starred' in readback).toBe(false); expect('userRating' in readback).toBe(false);
    await setPlaylistStarred(client, playlist.id, false); await setPlaylistRating(client, playlist.id, 0);
  }, 120000);

  test('W19 MP3 JSON decision streams with offset, AAC-only declines, stale parameters return typed 410', async () => {
    const all = await client.search3('', { songCount: 500, albumCount: 0, artistCount: 0 });
    const song = all.song.find(s => s.suffix === 'flac')!; expect(song?.id).toBeDefined();
    const info: ClientInfo = { name: 'beatly', platform: 'android', maxAudioBitrate: 128000, maxTranscodingAudioBitrate: 128000,
      transcodingProfiles: [{ container: 'mp3', audioCodec: 'mp3', protocol: 'http' }] };
    const decision = await client.getTranscodeDecision(song.id, info);
    expect(decision.canTranscode).toBe(true); expect(typeof decision.transcodeParams).toBe('string');
    expect(decision.transcodeStream?.codec).toBe('mp3');
    const response = await client.getTranscodeStream(song.id, decision.transcodeParams!, { offsetSec: 1.5 });
    expect(response.ok).toBe(true); expect(response.headers.get('content-type')).toContain('audio/');
    const reader = response.body!.getReader(); const first = await reader.read(); await reader.cancel();
    expect(first.value?.length).toBeGreaterThan(0);
    const aac = await client.getTranscodeDecision(song.id, { ...info, transcodingProfiles: [{ container: 'm4a', audioCodec: 'aac', protocol: 'http' }] });
    expect(aac.canDirectPlay).toBe(false); expect(aac.canTranscode).toBe(false); expect(aac.errorReason).toBeTruthy();
    await expect(client.getTranscodeStream(song.id, 'invalid-expired-decision', { offsetSec: 1.5 })).rejects.toBeInstanceOf(TranscodeExpiredError);
    const fresh = await client.getTranscodeDecision(song.id, info);
    const retried = await client.getTranscodeStream(song.id, fresh.transcodeParams!, { offsetSec: 1.5 });
    expect(retried.ok).toBe(true); await retried.body?.cancel();
  }, 60000);

  test('W23 live avatar is guarded image bytes, including servers returning their placeholder', async () => {
    const image = await fetchAvatarImage(account);
    expect(image.bytes.length).toBeGreaterThan(24); expect(image.contentType).toMatch(/^image\//);
    expect(['server', 'gravatar']).toContain(image.source);
    console.log(`[wave4] avatar source=${image.source}, type=${image.contentType}, bytes=${image.bytes.length}`);
  });

  test('W22 two live users switch credentials/settings/DBs and W19 non-admin scan is forbidden', async () => {
    expect(fixtureNativeToken.length).toBeGreaterThan(0);
    const native = async (path: string, method = 'GET', body?: unknown) => {
      const res = await guardedFetch(`${URL_}/api/${path}`, { method, headers: { 'Content-Type': 'application/json', 'x-nd-authorization': `Bearer ${fixtureNativeToken}` },
        body: body === undefined ? undefined : JSON.stringify(body) });
      if (!res.ok) throw new Error(`Fixture native ${method} failed: ${res.status}`);
      return res;
    };
    const username = `beatly-wave4-${Date.now()}`;
    const password = randomBytes(20).toString('hex'); registerSecret(password);
    let userId: string | null = null;
    const dbs = new Map<string, SQLiteDatabase>([[account.id, conn]]);
    try {
      const created = await (await native('user', 'POST', { userName: username, name: 'Wave4 fixture', password, isAdmin: false })).json();
      userId = created.id; expect(typeof userId).toBe('string');
      const folders = await client.getMusicFolders();
      await native(`user/${userId}/library`, 'PUT', { libraryIds: folders.map(f => f.id) });
      const other = await login(deps, URL_!, username, password);
      const otherClient = new SubsonicClient(other);
      await expect(otherClient.startScan(false)).rejects.toMatchObject({ kind: 'forbidden' });
      const secrets = new Map<string, string>(); const values = new Map<string, string>();
      const settings = createSettingsStore({ getSync: k => values.get(k) ?? null, setSync: (k, v) => { values.set(k, v); }, removeSync: k => { values.delete(k); } });
      const session = createSessionStore({ secure: { get: async k => secrets.get(k) ?? null,
        set: async (k, v) => { secrets.set(k, v); }, remove: async k => { secrets.delete(k); } }, bindSettings: settings.bindAccount,
        closeDb: async () => { await detachCurrentDb(); }, openDb: async id => {
          if (!dbs.has(id)) { const next = createBunDb(); await migrate(next); dbs.set(id, next); }
          setCurrentDb(dbs.get(id)!, id);
        } });
      await session.store.getState().signIn(account);
      settings.store.getState().addRecentSearch({ kind: 'query', query: 'admin only', at: 1 });
      await session.store.getState().signIn(other);
      expect(currentAccountId()).toBe(other.id); expect(settings.store.getState().recentSearches).toEqual([]);
      expect((await db().getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM songs'))?.n).toBe(0);
      expect((await session.store.getState().client!.ping()).status).toBe('ok');
      await session.store.getState().switchAccount(account.id);
      expect(currentAccountId()).toBe(account.id); expect(settings.store.getState().recentSearches).toHaveLength(1);
      expect((await session.store.getState().client!.ping()).status).toBe('ok');
      expect((await db().getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM songs'))!.n).toBeGreaterThan(0);
      await session.store.getState().signOut();
      await session.store.getState().switchAccount(other.id);
      expect((await session.store.getState().client!.ping()).status).toBe('ok');
    } finally {
      await detachCurrentDb();
      for (const [id, connection] of dbs) if (id !== account.id) await connection.closeAsync();
      setCurrentDb(conn, account.id);
      if (userId) await native(`user/${userId}`, 'DELETE');
    }
  }, 60000);

  test('W19 admin quick/full scan wrappers and status use the disposable fixture', async () => {
    if (!account.isAdmin) return;
    for (const full of [false, true]) {
      const status = await client.startScan(full); expect(typeof status.scanning).toBe('boolean');
      const scan = await client.getScanStatus();
      expect(typeof scan.scanning).toBe('boolean');
      expect(scan.count).toBeGreaterThanOrEqual(0);
    }
  }, 60000);
});
