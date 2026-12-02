// Native adapters run in an isolated process; the SQLite repository and runtime remain real.
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { create } from 'zustand';
import { createBunDb } from '@/db/testing/bunSqlite';
import { migrate } from '@/db/schema';
import { detachCurrentDb, setCurrentDb } from '@/db/core';
import { getArtwork, touchArtwork } from '../repository';
import { updateNetworkPolicy } from '@/api/networkPolicy';

const account = { id: 'fixture-a' };
const session = create(() => ({ account }));
const sync = create(() => ({ running: false }));
const files = new Map<string, Uint8Array>();
const requests: { id: string; etag?: string | null }[] = [];
const replacements: string[] = [];
let clearedSaved = 0;
let version = 1;
let appState: (state: string) => void = () => {};
let held = false;
let waiting: (() => void) | null = null;
let savedIds = ['saved-cover'];
const registrations: string[][] = [];
let holdRegistrationAt = -1;
let releaseRegistration: (() => void) | null = null;
const bytes = new Uint8Array([1, 2, 3]);
mock.module('react-native', () => ({ AppState: { currentState: 'active', addEventListener: (_name: string, fn: typeof appState) => { appState = fn; return { remove() {} }; } } }));
mock.module('expo-crypto', () => ({ CryptoDigestAlgorithm: { SHA256: 'SHA-256' }, randomUUID: () => crypto.randomUUID(),
  digest: (algorithm: string, input: BufferSource) => crypto.subtle.digest(algorithm, input) }));
mock.module('../../state/session', () => ({ useSession: session }));
mock.module('../../db/sync', () => ({ useSyncStore: sync }));
mock.module('../../downloads/manager', () => ({ downloads: {
  artworkIds: () => savedIds, replaceSavedArtwork: async (_id: string, cover: string) => { replacements.push(cover); },
  clearArtworkCache: async () => { clearedSaved++; },
} }));
mock.module('../files', () => ({
  artworkFile: (id: string, name: string) => files.has(`${id}/${name}`) ? `file:///${id}/${name}` : null,
  writeArtworkFile: async (id: string, cover: string, revision: string, body: Uint8Array) => {
    const name = `${cover}-${revision}`; files.set(`${id}/${name}`, body); return name;
  },
  removeArtworkFile: (id: string, name: string) => files.delete(`${id}/${name}`),
  clearArtworkFiles: async (id: string) => { for (const key of files.keys()) if (key.startsWith(`${id}/`)) files.delete(key); },
  pruneArtworkFiles: async () => {},
}));
mock.module('../../api/artwork', () => ({ fetchArtwork: async (_account: unknown, id: string, prior: { etag: string } | null, opts: { signal: AbortSignal }) => {
  requests.push({ id, etag: prior?.etag });
  if (held) await new Promise<void>(resolve => { waiting = resolve; });
  if (opts.signal.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
  const etag = `v${version}`;
  return prior?.etag === etag ? { unchanged: true, etag, lastModified: null }
    : { unchanged: false, etag, lastModified: null, bytes: new Uint8Array([...bytes, version]) };
} }));

const repository = await import('../repository');
const registerArtwork = repository.registerArtwork;
mock.module('../repository', () => ({ ...repository, registerArtwork: async (conn: Parameters<typeof registerArtwork>[0], ids: readonly string[]) => {
  registrations.push([...ids]);
  if (registrations.length === holdRegistrationAt) await new Promise<void>(resolve => { releaseRegistration = resolve; });
  await registerArtwork(conn, ids);
} }));

const runtime = await import('../runtime');
const conn = createBunDb(); await migrate(conn); setCurrentDb(conn, account.id);
await runtime.initializeArtwork();
runtime.observeArtwork(account.id, 'visible-cover'); await runtime.flushObserved();
const first = runtime.revalidateArtwork();
const concurrent = runtime.revalidateArtwork();
assert.equal(first, concurrent, 'manual callers share preparation and network work');
assert.equal((await first).checked, 2);
assert.equal(requests.length, 2);
const initialUri = runtime.cachedArtworkUri(account.id, 'visible-cover');
assert(initialUri?.startsWith('file:///fixture-a/'));
assert.equal(runtime.cachedArtworkUri('fixture-b', 'visible-cover'), null);
const suffix = runtime.artworkCacheSuffix(account.id, 'visible-cover');
assert(suffix);
assert.equal((await runtime.revalidateArtwork()).bytes, 0, 'conditional hits do not download bytes');
assert.equal(runtime.artworkCacheSuffix(account.id, 'visible-cover'), suffix);
version++;
assert.equal((await runtime.revalidateArtwork()).changed, 2);
assert.notEqual(runtime.cachedArtworkUri(account.id, 'visible-cover'), initialUri);
assert(replacements.includes('saved-cover'));

// An uncooperative fetch completing after Offline mode cannot write or publish.
held = true;
const pending = runtime.revalidateArtwork(true);
for (let i = 0; i < 150 && !waiting; i++) await Bun.sleep(10);
assert(waiting);
const previous = await getArtwork(conn, 'visible-cover');
updateNetworkPolicy({ offlineMode: true });
waiting!(); waiting = null; held = false;
assert.equal((await pending).stopped, true);
assert.equal((await getArtwork(conn, 'visible-cover'))?.revision, previous?.revision);
await runtime.invalidateArtworkCache();
assert.equal(clearedSaved, 1);
assert.equal(files.size, 0);
assert.equal(runtime.cachedArtworkUri(account.id, 'visible-cover'), null);
assert.equal((await getArtwork(conn, 'visible-cover'))?.etag, null);

// Launch scheduling is deferred; it waits for library sync instead of joining startup work.
runtime.holdAutomaticArtwork(true);
updateNetworkPolicy({ offlineMode: false });
sync.setState({ running: true });
runtime.holdAutomaticArtwork(false);
const beforeLaunch = requests.length;
runtime.scheduleArtworkCheck();
assert.equal(requests.length, beforeLaunch);
await Bun.sleep(2100);
assert.equal(requests.length, beforeLaunch);
sync.setState({ running: false });
await Bun.sleep(2300);
assert(requests.length > beforeLaunch);
await runtime.cancelArtworkCheck();
appState('background');
const afterBackground = requests.length;
runtime.scheduleArtworkCheck();
await Bun.sleep(10);
assert.equal(requests.length, afterBackground);

// Closing the account drains jobs and clears its in-memory file identities.
await detachCurrentDb();
assert.equal(runtime.useArtworkStore.getState().accountId, null);
const second = createBunDb(); await migrate(second);
session.setState({ account: { id: 'fixture-b' } }); setCurrentDb(second, 'fixture-b');
await touchArtwork(second, ['another-cover'], 1);
await runtime.initializeArtwork();
assert.equal(runtime.cachedArtworkUri('fixture-a', 'visible-cover'), null);
assert.deepEqual(Object.keys(runtime.useArtworkStore.getState().files), ['another-cover']);

// Registration can stop between batches. Completed batches remain valid, and the next pass adds only missing ids.
runtime.holdAutomaticArtwork(true); appState('active');
savedIds = Array.from({ length: 250 }, (_, i) => `batch-cover-${i}`);
holdRegistrationAt = registrations.length + 2;
const beforeRegistrationRequests = requests.length;
const interrupted = runtime.revalidateArtwork();
const interruptedResult = interrupted.catch(error => error);
for (let i = 0; i < 150 && !releaseRegistration; i++) await Bun.sleep(10);
assert(releaseRegistration);
const cancelled = runtime.cancelArtworkCheck();
releaseRegistration!(); releaseRegistration = null;
await cancelled;
assert.equal((await interruptedResult).name, 'AbortError');
assert.equal(requests.length, beforeRegistrationRequests, 'cancelled preparation sends no cover request');
assert.equal(await getArtwork(second, 'batch-cover-249'), null, 'unstarted batch was not registered');
const afterInterruptedRegistration = registrations.length;
await runtime.revalidateArtwork();
assert.equal(registrations.length, afterInterruptedRegistration + 1, 'resume skips the batches already committed');
assert.equal((await getArtwork(second, 'batch-cover-249'))?.etag, `v${version}`);
const afterResumeRegistration = registrations.length;
await runtime.revalidateArtwork();
assert.equal(registrations.length, afterResumeRegistration, 'warm passes never re-register saved covers');
savedIds.push('added-after-warm');
await runtime.revalidateArtwork();
assert.deepEqual(registrations.at(-1), ['added-after-warm'], 'new saved covers are added after a warm pass');

// Invalidation retains registry rows, so the remembered ids remain safe and their image bytes are rebuilt.
const beforeInvalidationRegistration = registrations.length;
updateNetworkPolicy({ offlineMode: true });
await runtime.invalidateArtworkCache();
assert.equal((await getArtwork(second, 'added-after-warm'))?.fileName, null);
updateNetworkPolicy({ offlineMode: false });
await runtime.revalidateArtwork();
assert.equal(registrations.length, beforeInvalidationRegistration);
assert((await getArtwork(second, 'added-after-warm'))?.fileName);

// The same saved ids must be registered again for another account's empty database.
await detachCurrentDb();
const third = createBunDb(); await migrate(third);
session.setState({ account: { id: 'fixture-c' } }); setCurrentDb(third, 'fixture-c');
await runtime.initializeArtwork();
const beforeAccountRegistration = registrations.length;
await runtime.revalidateArtwork();
assert.equal(registrations.length, beforeAccountRegistration + 3);
assert((await getArtwork(third, 'batch-cover-0'))?.fileName);
assert.equal(runtime.cachedArtworkUri('fixture-b', 'another-cover'), null);
// A backlog spanning three observation batches drains fully, including a partial last batch.
const browsed = Array.from({ length: 205 }, (_, i) => `browsed-${i}`);
for (const id of browsed) runtime.observeArtwork('fixture-c', id);
await runtime.flushObserved();
assert(browsed.every(id => Object.hasOwn(runtime.useArtworkStore.getState().revisions, id)));

// Android Auto browses while the phone is locked. Covers no phone screen cached are fetched in the background, once each.
runtime.holdAutomaticArtwork(false); appState('background');
const carCached = (await getArtwork(third, 'batch-cover-0'))?.fileName;
const beforeCar = requests.length;
runtime.fetchCarArtwork('fixture-c', ['car-cover-1', 'car-cover-2', 'batch-cover-0']);
runtime.fetchCarArtwork('fixture-b', ['other-account-cover']);
for (let i = 0; i < 200 && !['car-cover-1', 'car-cover-2'].every(id => runtime.cachedArtworkUri('fixture-c', id)); i++) await Bun.sleep(10);
assert((await getArtwork(third, 'car-cover-1'))?.fileName, 'car cover saved while the app is in the background');
assert(runtime.cachedArtworkUri('fixture-c', 'car-cover-2'), 'car covers are published to the phone UI');
assert.deepEqual(requests.slice(beforeCar).map(r => r.id).sort(), ['car-cover-1', 'car-cover-2'], 'cached and foreign covers are not requested');
assert.equal((await getArtwork(third, 'batch-cover-0'))?.fileName, carCached);
runtime.fetchCarArtwork('fixture-c', ['car-cover-1']);
updateNetworkPolicy({ offlineMode: true });
runtime.fetchCarArtwork('fixture-c', ['car-offline']);
await Bun.sleep(50);
assert.equal(requests.length, beforeCar + 2, 'car covers are fetched once, and never while offline');
updateNetworkPolicy({ offlineMode: false });
await detachCurrentDb(); await conn.closeAsync(); await second.closeAsync(); await third.closeAsync();
console.log('artwork runtime regressions passed');
process.exit(0);
