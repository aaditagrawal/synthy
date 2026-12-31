// Boot and reconcile regressions for the download engine (run in a child process: module mocks are global).
// - init trusts READY files that exist at their recorded size, without reading them;
// - the deferred deep check still fails a corrupt file and drops a corrupt adopted orphan;
// - verifyLocalFile re-checks on demand; an unchanged reconcile publishes nothing.
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { create } from 'zustand';
import { DEFAULT_SETTINGS, qualityFor, type Settings } from '../../state/settingsModel';
import { validAudioSample } from '../audioValidation';
import { musicFileName } from '../policy';
import type { DownloadRow } from '../rows';

const settings = create<Settings & { set<K extends keyof Settings>(key: K, value: Settings[K]): void }>(set => ({
  ...DEFAULT_SETTINGS, set(key, value) { set({ [key]: value }); },
}));
const network = create(() => ({ online: true, type: 'wifi', metered: false }));
const account = { id: 'fixture-boot', baseUrl: 'http://127.0.0.1:4545', username: 'synthetic', salt: 'salt', token: 'token' };
const session = create(() => ({ account }));
let pausedFlag = true;
let closeDb!: () => void;
const savedRows = new Map<string, DownloadRow>();
const savedPins = new Map<string, { kind: string; refId: string }>();
const members = new Map<string, string[]>();
const files = new Map<string, Uint8Array>();
let validations = 0;

class FakeFile {
  uri: string;
  constructor(...parts: (string | { uri: string })[]) { this.uri = parts.map(p => typeof p === 'string' ? p : p.uri).join('/'); }
  get name() { return this.uri.split('/').at(-1)!; }
  get exists() { return files.has(this.uri); }
  get size() { return files.get(this.uri)?.length ?? 0; }
  delete() { files.delete(this.uri); }
}
mock.module('expo-file-system', () => ({ File: FakeFile }));
mock.module('react-native', () => ({ Platform: { OS: 'android' }, AppState: { addEventListener: () => ({ remove() {} }) } }));
mock.module('../../state/settings', () => ({ useSettings: settings, qualityFor }));
mock.module('../../state/session', () => ({ getAccount: () => session.getState().account, useSession: session, getClientOrNull: () => null }));
mock.module('../mediaVerification', () => ({ mediaIsVerified: () => true, verifyMediaEndpoints: async () => true }));
mock.module('../safeTransfer', () => ({ SafeTransfer: class {} }));
mock.module('../network', () => ({ useNetwork: network, refreshNetwork() {}, readNetworkNow: async () => network.getState(),
  isOfflineNow: () => false }));
mock.module('../../db/database', () => ({ currentAccountId: () => account.id, onAfterOpen() {}, onBeforeClose: (fn: () => void) => { closeDb = fn; }, subscribe: () => () => {} }));
mock.module('../../db/sync', () => ({ useSyncStore: create(() => ({ running: false })), refreshPlaylist: async () => {} }));
mock.module('../rows', () => ({
  StaleAccountError: Error,
  loadRows: async () => [...savedRows.values()], loadPins: async () => [...savedPins.values()], loadPausedFlag: async () => pausedFlag,
  savePausedFlag: async (_a: string, value: boolean) => { pausedFlag = value; },
  saveRows: async (_a: string, rows: DownloadRow[]) => { for (const row of rows) savedRows.set(row.songId, row); },
  deleteRows: async (_a: string, ids: string[]) => { for (const id of ids) savedRows.delete(id); },
  insertPin: async (_a: string, kind: string, refId: string) => { savedPins.set(`${kind}:${refId}`, { kind, refId }); },
  deletePin: async (_a: string, kind: string, refId: string) => { savedPins.delete(`${kind}:${refId}`); },
  collectionSongIds: async (_a: string, kind: string, refId: string) => members.get(`${kind}:${refId}`) ?? [],
  collectionExists: async () => true, collectionCoverArt: async () => null,
  songFacts: async () => new Map(), artworkNeeded: async () => false, albumCoverArts: async () => new Map(),
  deleteAllRowsAndPins: async () => { savedRows.clear(); savedPins.clear(); },
}));
const MUSIC = 'file:///account/music';
mock.module('../storage', () => ({
  downloadsSupported: true, ensureDirs() {}, removeArtPartFiles() {}, scanArt: () => new Map(),
  removeAccountFiles() { files.clear(); },
  scanMusicFiles: () => new Map([...files.keys()].filter(uri => uri.startsWith(`${MUSIC}/`)).map(uri => {
    const f = new FakeFile(uri); return [f.name, f];
  })),
  availableBytes: () => 2 ** 30, musicDir: () => ({ uri: MUSIC }), artDir: () => ({ uri: 'file:///account/art', exists: true, list: () => [] }),
  artRelPath: (name: string) => `art/${name}`, partFileFor: (f: FakeFile) => new FakeFile(`${f.uri}.part`),
  deleteQuietly: (f: FakeFile | string) => files.delete(typeof f === 'string' ? f : f.uri),
  fileSize: (f: FakeFile) => f.size, musicRelPath: (name: string) => `music/${name}`,
  resolveUri: (_a: string, path: string) => `file:///account/${path}`,
  readPrefix: async (f: FakeFile, n: number) => files.get(f.uri)!.slice(0, n),
  validateAudioFile: async (f: FakeFile) => {
    validations++;
    await Bun.sleep(1);
    return validAudioSample(async (at, n) => files.get(f.uri)!.slice(at, at + n), f.size);
  },
}));
const { downloads, useDownloadsStore } = await import('../manager');

const wav = new Uint8Array(await Bun.file(`${import.meta.dir}/audio/tone.wav`).arrayBuffer());
const garbage = new Uint8Array(wav.length).fill(0x5a);
assert.equal(await validAudioSample(async (at, n) => garbage.slice(at, at + n), garbage.length), false);

function readyRow(songId: string, bytes: number, pinnedBy = ['manual']): DownloadRow {
  return { songId, status: 'ready', qualityKey: 'original', fileUri: `music/${musicFileName(songId, 'wav')}`, artUri: null, bytes,
    totalBytes: bytes, error: null, attempts: 0, retryAt: null, createdAt: 1, updatedAt: 1, pinnedBy };
}
function put(songId: string, body: Uint8Array) { files.set(`${MUSIC}/${musicFileName(songId, 'wav')}`, body); }
const has = (songId: string) => files.has(`${MUSIC}/${musicFileName(songId, 'wav')}`);
async function until(label: string, check: () => boolean, ms = 10_000) {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(20)) if (check()) return;
  throw new Error(`timed out: ${label}`);
}

// --- boot ---------------------------------------------------------------------------------------
for (const id of ['good', 'corrupt', 'resized', 'missing']) savedRows.set(id, readyRow(id, wav.length, ['album:a']));
put('good', wav);
put('corrupt', garbage);                       // right size, wrong content: only the deep check sees it
put('resized', wav.slice(0, wav.length - 7));  // size mismatch: rejected at boot
put('orphan-good', wav);
put('orphan-bad', garbage);
members.set('album:a', ['good', 'corrupt', 'resized', 'missing']);
savedPins.set('album:a', { kind: 'album', refId: 'a' });

await downloads.init();
assert.equal(validations, 0, 'init reads no file contents');
assert.equal(downloads.localFileFor('good'), `file:///account/music/${musicFileName('good', 'wav')}`);
assert.notEqual(downloads.localFileFor('corrupt'), null, 'a size-matching file is trusted until the deferred check');
assert.equal(downloads.statusOf('resized'), 'failed');
assert.equal(useDownloadsStore.getState().entries.resized.error, 'invalid');
assert.equal(has('resized'), false, 'a size-mismatched file is deleted at boot');
assert.equal(downloads.statusOf('missing'), 'failed');
assert.equal(useDownloadsStore.getState().entries.missing.error, 'fileMissing');
assert.equal(downloads.statusOf('orphan-good'), 'ready');
assert.equal(downloads.statusOf('orphan-bad'), 'ready', 'orphans are adopted at boot and deep-checked later');

// --- deferred deep check ------------------------------------------------------------------------
await until('deferred check', () => validations >= 4 && downloads.statusOf('orphan-bad') === null && downloads.statusOf('corrupt') === 'failed');
await Bun.sleep(50);
assert.equal(validations, 4, 'each trusted file is deep-checked exactly once');
assert.equal(useDownloadsStore.getState().entries.corrupt.error, 'invalid');
assert.equal(downloads.localFileFor('corrupt'), null);
assert.equal(has('corrupt'), false, 'a corrupt file is deleted, as boot used to');
assert.equal(savedRows.get('corrupt')?.status, 'failed', 'the failure is persisted');
assert.equal(savedRows.has('orphan-bad'), false, 'a corrupt orphan leaves no row');
assert.equal(has('orphan-bad'), false);
assert.equal(downloads.statusOf('good'), 'ready');
assert.equal(downloads.statusOf('orphan-good'), 'ready');
assert.equal(savedRows.get('orphan-good')?.status, 'ready');

// --- on-demand check (e.g. after a playback error) ----------------------------------------------
assert.equal(await downloads.verifyLocalFile('good'), true);
put('orphan-good', garbage);
assert.equal(await downloads.verifyLocalFile('orphan-good'), false, 'an on-demand check re-reads a file that passed before');
assert.equal(downloads.statusOf('orphan-good'), 'failed');
assert.equal(downloads.localFileFor('orphan-good'), null);
assert.equal(await downloads.verifyLocalFile('no-such-song'), true);

// --- reconcile: unchanged collections publish nothing ------------------------------------------
let publishes = 0;
const unsubscribe = useDownloadsStore.subscribe(() => { publishes++; });
await downloads.reconcilePins();
await Bun.sleep(10);
assert.equal(publishes, 0, 'an unchanged reconcile does not publish');
members.set('album:a', ['corrupt', 'resized', 'missing']);
await downloads.reconcilePins();
await Bun.sleep(10);
assert.equal(downloads.statusOf('good'), null, 'a song that left a pinned album is removed (only that pin kept it)');
assert.equal(has('good'), false);
assert(publishes > 0, 'a changed reconcile publishes');
unsubscribe();

// --- restart in the same process: already-checked files are not re-read ------------------------
put('again', wav); savedRows.set('again', readyRow('again', wav.length));
closeDb();
const before = validations;
await downloads.init();
assert.equal(validations, before);
assert.equal(downloads.statusOf('again'), 'ready');
closeDb();
console.log('boot regressions passed');
process.exit(0);
