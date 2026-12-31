import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { create } from 'zustand';
import { DEFAULT_SETTINGS, qualityFor, type Settings } from '../../state/settingsModel';
import { validAudioSample } from '../audioValidation';
import type { DownloadRow, SongFacts } from '../rows';
import type { DownloadProgress } from 'expo-file-system';

const wait = () => Bun.sleep(10);
let phase = 'init';
async function until(check: () => boolean) {
  for (let i = 0; i < 150; i++) { if (check()) return; await wait(); }
  console.error(JSON.stringify({ phase, rows: [...savedRows.values()].map(r => ({ id: r.songId, status: r.status, error: r.error, attempts: r.attempts })),
    tasks: tasks.map(t => ({ id: t.id, state: t.state, native: t.native })) }));
  throw new Error('manager condition timed out');
}
const settings = create<Settings & { set<K extends keyof Settings>(key: K, value: Settings[K]): void }>(set => ({
  ...DEFAULT_SETTINGS, set(key, value) { set({ [key]: value }); },
}));
const network = create(() => ({ online: true, type: 'wifi', metered: false }));
const account = { id: 'fixture-a', baseUrl: 'http://127.0.0.1:4545', username: 'synthetic', salt: 'salt', token: 'token' };
const session = create(() => ({ account }));
let verified = true;
let pausedFlag = false;
let closeDb!: () => void;
const savedRows = new Map<string, DownloadRow>();
const savedPins = new Map<string, { kind: string; refId: string }>();
const facts = new Map<string, SongFacts>();
const bodies = new Map<string, Uint8Array>();
const files = new Map<string, Uint8Array>();
const tasks: FakeTask[] = [];
const members = ['liked-one', 'liked-two'];
let hold = false;
let holdArt = false;
class FakeFile {
  uri: string;
  constructor(...parts: (string | { uri: string })[]) { this.uri = parts.map(p => typeof p === 'string' ? p : p.uri).join('/'); }
  get name() { return this.uri.split('/').at(-1)!; }
  get exists() { return files.has(this.uri); }
  get size() { return files.get(this.uri)?.length ?? 0; }
  get parentDirectory() { return { uri: this.uri.slice(0, this.uri.lastIndexOf('/')) }; }
  create() { files.set(this.uri, new Uint8Array()); }
  async write(bytes: Uint8Array) { files.set(this.uri, new Uint8Array(bytes)); }
  delete() { files.delete(this.uri); }
  async move(to: FakeFile) { files.set(to.uri, files.get(this.uri)!); files.delete(this.uri); this.uri = to.uri; }
  static createDownloadTask(url: string, file: FakeFile, opts: { sessionType: string; onProgress?: (p: DownloadProgress) => void }) {
    assert.equal(opts.sessionType, 'background');
    const t = new FakeTask(url, file, opts); t.native = true; return t;
  }
}
class FakeTask {
  native = false;
  state = 'idle';
  resumes = 0;
  contentType = 'audio/wav';
  expectedBytes: number | null = null;
  private settle: ((value: FakeFile | null) => void) | null = null;
  readonly id: string;
  constructor(url: string, readonly file: FakeFile, readonly opts: { onProgress?: (p: DownloadProgress) => void } = {}) {
    this.id = new URL(url).searchParams.get('id')!; tasks.push(this);
  }
  async downloadAsync(): Promise<FakeFile | null> {
    this.state = 'active';
    const body = bodies.get(this.id)!;
    const total = body.length + (this.id === 'native-short' ? 10 : 0);
    this.expectedBytes = total;
    this.opts.onProgress?.({ bytesWritten: 1, totalBytes: total });
    files.set(this.file.uri, body.slice(0, 1));
    if (hold || holdArt && this.id.startsWith('cover-')) return new Promise(resolve => { this.settle = resolve; });
    files.set(this.file.uri, body);
    this.opts.onProgress?.({ bytesWritten: body.length, totalBytes: body.length });
    this.state = 'completed'; return this.file;
  }
  resumeAsync(): Promise<FakeFile | null> { this.resumes++; return this.downloadAsync(); }
  pause() { this.state = 'paused'; this.settle?.(null); }
  cancel() { this.state = 'cancelled'; this.settle?.(null); }
  release() {}
}
mock.module('expo-file-system', () => ({ File: FakeFile }));
mock.module('react-native', () => ({ Platform: { OS: 'android' }, AppState: { addEventListener: () => ({ remove() {} }) } }));
mock.module('../../state/settings', () => ({ useSettings: settings, qualityFor }));
mock.module('../../state/session', () => ({ getAccount: () => session.getState().account, useSession: session, getClientOrNull: () => null }));
mock.module('../mediaVerification', () => ({ mediaIsVerified: () => verified, verifyMediaEndpoints: async () => verified }));
mock.module('../safeTransfer', () => ({ SafeTransfer: FakeTask }));
mock.module('../network', () => ({ useNetwork: network, refreshNetwork() {}, readNetworkNow: async () => network.getState(),
  isOfflineNow: () => settings.getState().offlineMode || !network.getState().online }));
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
  collectionSongIds: async () => members, collectionExists: async () => true, collectionCoverArt: async () => null,
  songFacts: async (_a: string, ids: string[]) => new Map(ids.map(id => [id, facts.get(id)!])),
  artworkNeeded: async (_a: string, cover: string) => [...facts.values()].some(f => f.coverArt === cover && savedRows.get(f.id)?.status === 'ready'),
  albumCoverArts: async () => new Map(),
  deleteAllRowsAndPins: async () => { savedRows.clear(); savedPins.clear(); },
}));
const musicRoot = { uri: 'file:///account/music' };
const artRoot = { uri: 'file:///account/art', exists: true,
  list: () => [...files.keys()].filter(uri => uri.startsWith('file:///account/art/')).map(uri => new FakeFile(uri)) };
mock.module('../storage', () => ({
  downloadsSupported: true, ensureDirs() {}, removeArtPartFiles() {}, scanArt: () => new Map(),
  removeAccountFiles() { files.clear(); },
  scanMusicFiles: () => new Map([...files.keys()].filter(uri => uri.startsWith(`${musicRoot.uri}/`) && !uri.endsWith('.part')).map(uri => {
    const f = new FakeFile(uri); return [f.name, f];
  })),
  availableBytes: () => 2 ** 30, musicDir: () => musicRoot,
  artDir: () => artRoot, artRelPath: (name: string) => `art/${name}`,
  partFileFor: (f: FakeFile) => new FakeFile(`${f.uri}.part`), deleteQuietly: (f: FakeFile | string) => files.delete(typeof f === 'string' ? f : f.uri),
  fileSize: (f: FakeFile) => f.size, musicRelPath: (name: string) => `music/${name}`,
  resolveUri: (_a: string, path: string) => `file:///account/${path}`,
  readPrefix: async (f: FakeFile, n: number) => files.get(f.uri)!.slice(0, n),
  validateAudioFile: async (f: FakeFile) => validAudioSample(async (at, n) => files.get(f.uri)!.slice(at, at + n), f.size),
}));
const { downloads, useDownloadsStore } = await import('../manager');
const fixtures = new Map<string, Uint8Array>();
for (const ext of ['flac', 'mp3', 'ogg', 'opus', 'm4a', 'wav']) fixtures.set(ext, new Uint8Array(await Bun.file(`${import.meta.dir}/audio/tone.${ext}`).arrayBuffer()));
function add(id: string, ext = 'wav', body = fixtures.get(ext)!) {
  bodies.set(id, body);
  facts.set(id, { id, suffix: ext, size: body.length, contentType: `audio/${ext}`, coverArt: '', albumId: '', duration: 1 });
}
for (const id of members) add(id);
await downloads.init();
downloads.pauseAll();
await downloads.pin('liked', 'anything'); await wait();
assert.equal(settings.getState().autoDownloadLiked, true);
assert.equal(downloads.isPinned('liked', 'all'), true, 'enabling with an existing liked pin remains enabled');
await downloads.reconcilePins();
assert.equal(downloads.isPinned('liked', 'all'), true);
closeDb(); await downloads.init();
assert.equal(downloads.isPinned('liked', 'all'), true, 'pin survives restart');
assert.equal(settings.getState().autoDownloadLiked, true);
await downloads.remove(['liked-one']); await downloads.reconcilePins();
assert.equal(downloads.isPinned('liked', 'all'), false, 'explicit member removal ends liked auto-download');
assert.equal(settings.getState().autoDownloadLiked, false);
assert.equal(downloads.statusOf('liked-one'), null);
settings.getState().set('autoDownloadLiked', true); await wait(); await downloads.reconcilePins();
assert.equal(downloads.isPinned('liked', 'all'), true);
settings.getState().set('autoDownloadLiked', false); await wait();
assert.equal(downloads.isPinned('liked', 'all'), false);
await downloads.removeAll();

// Six complete containers traverse the production READY path through the native task wrapper.
for (const ext of fixtures.keys()) add(`valid-${ext}`, ext);
downloads.resumeAll();
phase = 'complete-native-containers';
await downloads.downloadSongs([...fixtures.keys()].map(ext => `valid-${ext}`));
await until(() => [...fixtures.keys()].every(ext => downloads.statusOf(`valid-${ext}`) === 'ready'));
assert(tasks.filter(t => t.id.startsWith('valid-')).every(t => t.native));
assert.equal([...files.keys()].some(uri => uri.endsWith('.part')), false);

add('native-short'); await downloads.downloadSongs(['native-short']);
phase = 'native-short';
await until(() => useDownloadsStore.getState().entries['native-short']?.attempts === 1);
assert.notEqual(downloads.statusOf('native-short'), 'ready', 'synthetic final progress cannot hide a Content-Length mismatch');
downloads.retry('native-short'); downloads.cancel('native-short');
add('binary', 'flac', new Uint8Array(512));
add('header-only', 'flac', new TextEncoder().encode('fLaC' + '\0'.repeat(128)));
add('truncated', 'wav', fixtures.get('wav')!.slice(0, 100));
facts.get('truncated')!.size = fixtures.get('wav')!.length;
await downloads.downloadSongs(['binary', 'header-only', 'truncated']);
phase = 'invalid-containers';
await until(() => ['binary', 'header-only', 'truncated'].every(id => downloads.statusOf(id) === 'failed' || useDownloadsStore.getState().entries[id]?.attempts === 1));
for (const id of ['binary', 'header-only', 'truncated']) assert.notEqual(downloads.statusOf(id), 'ready');
downloads.retry('truncated'); downloads.cancel('truncated');

verified = false; add('guarded-fallback'); await downloads.downloadSongs(['guarded-fallback']);
phase = 'fallback';
await until(() => downloads.statusOf('guarded-fallback') === 'ready');
assert.equal(tasks.find(t => t.id === 'guarded-fallback')!.native, false);

verified = true; hold = true; add('pausable'); await downloads.downloadSongs(['pausable']);
phase = 'pause-resume';
await until(() => tasks.some(t => t.id === 'pausable' && t.state === 'active'));
downloads.pauseAll(); await until(() => tasks.find(t => t.id === 'pausable')!.state === 'paused');
await wait(); hold = false; downloads.resumeAll();
await until(() => downloads.statusOf('pausable') === 'ready');
assert.equal(tasks.find(t => t.id === 'pausable')!.resumes, 1);

hold = true; add('cancelled-native'); await downloads.downloadSongs(['cancelled-native']);
await until(() => tasks.some(t => t.id === 'cancelled-native' && t.state === 'active'));
downloads.cancel('cancelled-native'); hold = false; await wait();
assert.equal(downloads.statusOf('cancelled-native'), 'cancelled');
assert.equal([...files.keys()].some(uri => uri.includes('cancelled-native') && uri.endsWith('.part')), false);

phase = 'refresh-and-invalidate-saved-art';
const image = Uint8Array.fromBase64('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j/p8AAAAASUVORK5CYII=');
add('art-song'); facts.get('art-song')!.coverArt = 'cover-art-song'; bodies.set('cover-art-song', image);
await downloads.downloadSongs(['art-song']);
await until(() => !!downloads.localArtFor('cover-art-song'));
const artUri = downloads.localArtFor('cover-art-song')!;
assert(files.has(artUri), 'File.move mutates the staging URI: cleanup must retain the final saved cover');
const audioUri = downloads.localFileFor('art-song')!;
const originalAudio = files.get(audioUri);
const pinsBefore = JSON.stringify([...savedPins]);
const replacement = new Uint8Array([...image, 2]);
await downloads.replaceSavedArtwork(account.id, 'cover-art-song', replacement);
assert.deepEqual(files.get(artUri), replacement, 'saved art follows the refreshed server cover');
settings.getState().set('offlineMode', true);
await downloads.clearArtworkCache(account.id);
assert.equal(downloads.localArtFor('cover-art-song'), null);
assert.equal(files.has(artUri), false);
assert.equal(downloads.statusOf('art-song'), 'ready');
assert.deepEqual(files.get(audioUri), originalAudio, 'clearing art preserves the complete audio file');
assert.equal(JSON.stringify([...savedPins]), pinsBefore);
settings.getState().set('offlineMode', false);

phase = 'invalidate-inflight-art';
holdArt = true;
add('art-race'); facts.get('art-race')!.coverArt = 'cover-race'; bodies.set('cover-race', image);
await downloads.downloadSongs(['art-race']);
await until(() => tasks.some(task => task.id === 'cover-race' && task.state === 'active'));
await downloads.clearArtworkCache(account.id);
holdArt = false;
assert.equal(downloads.localArtFor('cover-race'), null);
assert.equal([...files.keys()].some(uri => uri.startsWith('file:///account/art/')), false, 'cancelled art cannot refill a cleared cache');
assert.equal(downloads.statusOf('art-race'), 'ready');
closeDb();
console.log('manager regressions passed');
process.exit(0);
