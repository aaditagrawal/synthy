import { expect, mock } from 'bun:test';
import { createBunDb } from '../../db/testing/bunSqlite';
import { currentAccountId, db, detachCurrentDb, hasDb, setCurrentDb } from '../../db/core';
import { migrate } from '../../db/schema';
import { fakeClient, makeLibrary } from '../../db/testing/fakeServer';
import { ok } from '../../api/__tests__/mockFetch';
import { networkAllowed, updateNetworkPolicy } from '../../api/networkPolicy';

const privateValues = new Map<string, string>();
const publicValues = new Map<string, string>();
mock.module('../storage', () => ({ secure: {
  get: async (key: string) => privateValues.get(key) ?? null,
  set: async (key: string, value: string) => { privateValues.set(key, value); },
  remove: async (key: string) => { privateValues.delete(key); },
}, kv: {
  getSync: (key: string) => publicValues.get(key) ?? null,
  setSync: (key: string, value: string) => { publicValues.set(key, value); },
  removeSync: (key: string) => { publicValues.delete(key); },
} }));
const connections = new Map<string, ReturnType<typeof createBunDb>>();
mock.module('../../db/database', () => ({
  closeAccountDb: async () => { await detachCurrentDb(); },
  openAccountDb: async (id: string) => {
    if (!connections.has(id)) { const next = createBunDb(); await migrate(next); connections.set(id, next); }
    setCurrentDb(connections.get(id)!, id);
  },
}));
const fixture = fakeClient(makeLibrary()).client;
const requests: string[] = [];
let pauseScan = false;
let scanStarted = false;
let pausePing = false;
let pingStarted = false;
let pauseAlbum = false;
let albumStarted = false;
const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  expect(networkAllowed()).toBe(true);
  const url = new URL(String(input));
  const p = init.method === 'POST' ? new URLSearchParams(String(init.body)) : url.searchParams;
  const method = url.pathname.split('/').at(-1)!;
  requests.push(`${p.get('u')}:${method}`);
  if (method === 'getScanStatus' && pauseScan || method === 'ping' && pausePing || method === 'getAlbum' && pauseAlbum) {
    if (method === 'getScanStatus') scanStarted = true;
    if (method === 'ping') pingStarted = true;
    if (method === 'getAlbum') albumStarted = true;
    await new Promise<void>((resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('abort'), { name: 'AbortError' })), { once: true });
      if (init.signal?.aborted) reject(Object.assign(new Error('abort'), { name: 'AbortError' }));
    });
  }
  switch (method) {
    case 'ping': return ok();
    case 'getScanStatus': return ok({ scanStatus: await fixture.getScanStatus() });
    case 'search3': return ok({ searchResult3: await fixture.search3('', {
      songCount: Number(p.get('songCount')), songOffset: Number(p.get('songOffset')),
      albumCount: Number(p.get('albumCount')), albumOffset: Number(p.get('albumOffset')),
      artistCount: Number(p.get('artistCount')), artistOffset: Number(p.get('artistOffset')),
    }) });
    case 'getArtists': return ok({ artists: await fixture.getArtists() });
    case 'getPlaylists': return ok({ playlists: { playlist: await fixture.getPlaylists() } });
    case 'getPlaylist': return ok({ playlist: await fixture.getPlaylist(p.get('id')!) });
    case 'getStarred2': return ok({ starred2: await fixture.getStarred2() });
    case 'getGenres': return ok({ genres: { genre: await fixture.getGenres() } });
    case 'getAlbumList2': return ok({ albumList2: { album: await fixture.getAlbumList2(p.get('type') as 'recent', { size: Number(p.get('size')) }) } });
    case 'getAlbum': return ok({ album: await fixture.getAlbum(p.get('id')!) });
    case 'getArtist': return ok({ artist: await fixture.getArtist(p.get('id')!) });
    case 'getArtistInfo2': return ok({ artistInfo2: await fixture.getArtistInfo2(p.get('id')!) });
    default: throw new Error(`Unhandled ${method}`);
  }
}) as typeof fetch;
mock.module('../../api/platformFetch', () => ({ platformFetch: fetchImpl }));

const { useSession, revalidateSession } = await import('../session');
const { useSettings } = await import('../settings');
const { syncLibrary, cancelSync, refreshAlbum, refreshArtist, refreshPlaylist, useSyncStore } = await import('../../db/sync');
const account = { id: 'a'.repeat(16), baseUrl: 'https://test.invalid', username: 'a', token: 'a'.repeat(32), salt: 'private-salt',
  serverType: 'navidrome', serverVersion: '0.64.2 (10114574)', openSubsonic: true, extensions: { formPost: [1] } };
const tick = () => new Promise(resolve => setTimeout(resolve, 1));
async function settle(): Promise<void> {
  for (let n = 0; n < 1000; n++) {
    await tick();
    if (!useSyncStore.getState().running) { await tick(); if (!useSyncStore.getState().running) return; }
  }
  throw new Error('Sync did not settle');
}
const count = (method: string) => requests.filter(r => r.endsWith(`:${method}`)).length;
await useSession.getState().signIn(account);
expect(currentAccountId()).toBe(account.id);
useSettings.getState().set('offlineMode', true);
await Promise.all([syncLibrary(), syncLibrary({ force: true }), revalidateSession(), revalidateSession(),
  refreshAlbum('al0'), refreshAlbum('al0'), refreshArtist('ar0'), refreshPlaylist('p1')]);
expect(requests).toHaveLength(0);
useSettings.getState().set('offlineMode', false);
// A boot caller racing reconnect must share the same running validation/sync.
await Promise.all([syncLibrary(), revalidateSession()]);
await settle();
expect(count('ping')).toBe(1);
expect(count('getScanStatus')).toBe(1);
expect(count('getAlbum')).toBe(1);
expect(count('getArtist')).toBe(1);
expect(useSyncStore.getState().phase).toBe('done');
updateNetworkPolicy({ connected: true }); await settle();
expect(count('getScanStatus')).toBe(1);

// Connectivity alone gates the light-refresh path, independent of the settings toggle.
updateNetworkPolicy({ connected: false });
const before = requests.length;
await Promise.all([syncLibrary(), revalidateSession(), syncLibrary()]);
expect(requests.length).toBe(before);
updateNetworkPolicy({ connected: true }); await settle();
expect(count('getScanStatus')).toBe(2);
expect(useSyncStore.getState().kind).toBe('light');
expect(count('ping')).toBe(2);

// Disconnect during an in-flight request, then reconnect before its finally block.
pauseScan = true;
const interrupted = syncLibrary();
while (!scanStarted) await tick();
updateNetworkPolicy({ connected: false });
pauseScan = false;
updateNetworkPolicy({ connected: true });
await interrupted; await settle();
expect(count('getScanStatus')).toBe(4); // interrupted scan + exactly one resumed scan
expect(useSyncStore.getState().phase).toBe('done');

// Validation and targeted refresh also resume when reconnect beats the abort completion.
const beforePing = count('ping');
pausePing = true;
const interruptedValidation = revalidateSession();
while (!pingStarted) await tick();
updateNetworkPolicy({ connected: false }); pausePing = false; updateNetworkPolicy({ connected: true });
await interruptedValidation; await settle();
expect(count('ping')).toBe(beforePing + 2);
const beforeAlbum = count('getAlbum');
pauseAlbum = true;
const interruptedAlbum = refreshAlbum('al0').catch(() => undefined);
while (!albumStarted) await tick();
updateNetworkPolicy({ connected: false }); pauseAlbum = false; updateNetworkPolicy({ connected: true });
await interruptedAlbum; await settle();
expect(count('getAlbum')).toBe(beforeAlbum + 2);

// A cancelled offline request does not become a new intent on reconnect.
updateNetworkPolicy({ connected: false });
const beforeCancellation = requests.length;
const cancelled = new AbortController();
await Promise.all([syncLibrary({ signal: cancelled.signal }), revalidateSession(cancelled.signal)]);
cancelled.abort();
updateNetworkPolicy({ connected: true }); await settle();
expect(requests.length).toBe(beforeCancellation);
updateNetworkPolicy({ connected: false });
await syncLibrary(); cancelSync();
updateNetworkPolicy({ connected: true }); await settle();
expect(requests.length).toBe(beforeCancellation);

// Queued A work must never execute after switching to B, even if ids overlap.
updateNetworkPolicy({ connected: false });
await Promise.all([syncLibrary(), revalidateSession(), refreshAlbum('al0')]);
const beforeSwitch = requests.length;
await useSession.getState().signIn({ ...account, id: 'b'.repeat(16), username: 'b', token: 'b'.repeat(32) });
expect(currentAccountId()).toBe('b'.repeat(16));
updateNetworkPolicy({ connected: true }); await settle();
expect(requests.length).toBe(beforeSwitch);
expect(hasDb()).toBe(true);
expect((await db().getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM songs'))?.n).toBe(0);
await useSession.getState().switchAccount(account.id);
expect((await db().getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM songs'))?.n).toBeGreaterThan(0);
await useSession.getState().signOut();
expect(hasDb()).toBe(false);
for (const connection of connections.values()) await connection.closeAsync();
console.log('offline/session runtime regressions passed');
