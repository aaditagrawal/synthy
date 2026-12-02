import { expect, test } from 'bun:test';
import type { Playlist } from '../api/types';
import { SubsonicClient } from '../api/client';
import { ok } from '../api/__tests__/mockFetch';
import { createBunDb } from './testing/bunSqlite';
import { fakeClient, makeLibrary } from './testing/fakeServer';
import { migrate } from './schema';
import { detachCurrentDb, setCurrentDb } from './core';
import { refreshPlaylistWith, runSync } from './syncEngine';

test('F06 malformed playlist details preserve cached header, entries and sync timestamp', async () => {
  const conn = createBunDb();
  await detachCurrentDb();
  await migrate(conn);
  setCurrentDb(conn, 'test');
  const lib = makeLibrary();
  const { client } = fakeClient(lib);
  await runSync(conn, client);
  const original = lib.playlists[0];
  const snapshot = () => Promise.all([
    conn.getAllAsync('SELECT * FROM playlists ORDER BY id'),
    conn.getAllAsync('SELECT * FROM playlist_entries ORDER BY playlist_id, position'),
  ]);
  const before = await snapshot();
  const brokenLight = { ...client,
    getPlaylists: async () => [{ ...original, name: 'incomplete-new', songCount: 7, changed: '2099-01-01T00:00:00Z' }],
    getPlaylist: async () => ({ ...original, songCount: 7, entry: [] }),
  };
  await expect(runSync(conn, brokenLight)).rejects.toThrow();
  expect(await snapshot()).toEqual(before);
  for (const malformed of [
    { ...original, name: 'bad', entry: [] },
    { ...original, entry: undefined },
    { ...original, id: 'other' },
    { ...original, entry: [{ ...original.entry[0], id: '' }], songCount: 1 },
    { ...original, songCount: -1 },
  ]) {
    // Deliberately violate the API result contract to test the sync boundary independently.
    const broken = { ...client, getPlaylist: async () => malformed as Awaited<ReturnType<typeof client.getPlaylist>> };
    await expect(refreshPlaylistWith(conn, broken, original.id)).rejects.toThrow();
    expect(await snapshot()).toEqual(before);
    await expect(runSync(conn, broken, { force: true })).rejects.toThrow();
    expect(await snapshot()).toEqual(before);
  }
  await detachCurrentDb();
});

test('F06 client rejects partial/count/id mismatches and allows real empty or duplicated playlists', async () => {
  let detail: Partial<Playlist> = {};
  const fetchImpl = (async () => ok({ playlist: detail })) as unknown as typeof fetch;
  const account = { id: 'test', baseUrl: 'https://test.invalid', username: 'test', salt: 'salt', token: 'token',
    serverType: 'navidrome', serverVersion: '0.64.2', openSubsonic: true, extensions: {} };
  const client = new SubsonicClient(account, { fetchImpl });
  for (detail of [{ id: 'p', songCount: 4 }, { id: 'p', songCount: 4, entry: [] },
    { id: 'other', songCount: 0 }, { id: 'p', songCount: 1, entry: [{ id: '' }] as Playlist['entry'] }]) {
    await expect(client.getPlaylist('p')).rejects.toThrow('Incomplete playlist');
  }
  detail = { id: 'p', songCount: 0 };
  expect((await client.getPlaylist('p')).entry).toEqual([]);
  detail = { id: 'p', songCount: 2, entry: [{ id: 's', title: 'S' }, { id: 's', title: 'S' }] };
  expect((await client.getPlaylist('p')).entry.map(x => x.id)).toEqual(['s', 's']);
});

test('F06 playlist write responses validate completeness and replacement id', async () => {
  let detail: Partial<Playlist> = { id: 'p', songCount: 2, entry: [] };
  const fetchImpl = (async (_input: RequestInfo | URL) => ok({ playlist: detail })) as typeof fetch;
  const client = new SubsonicClient({ id: 'test', baseUrl: 'https://test.invalid', username: 'test', salt: 'salt', token: 'token',
    serverType: 'navidrome', serverVersion: '0.64.2', openSubsonic: true, extensions: { formPost: [1] } }, { fetchImpl });
  await expect(client.createPlaylist('P', ['s', 's'])).rejects.toThrow('Incomplete playlist');
  await expect(client.replacePlaylistSongs('p', ['s', 's'])).rejects.toThrow('Incomplete playlist');
  detail = { id: 'other', songCount: 0 };
  await expect(client.replacePlaylistSongs('p', [])).rejects.toThrow('Incomplete playlist');
  detail = { id: 'p', songCount: 0 };
  expect((await client.createPlaylist('P', [])).entry).toEqual([]);
});
