// Executed only by controller.integration.test.ts, in an isolated Bun process. Native events are explicit;
// deferred reads/reports exercise the real controller and scrobbler scheduling.
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { create } from 'zustand';
import type { Account, Song, PlayQueueByIndex } from '../../api/types';
import type { AudioPlaylistStatus, AudioStatus, AudioSource, AudioMetadata } from 'expo-audio';
import { DEFAULT_SETTINGS, qualityFor, streamPresetFor, type Settings } from '../../state/settingsModel';
import { serializePlayback } from '../persist';
import { createQueue, createIdGen } from '../queue';
import type { Live } from '../devices';

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const account = (id: string): Account => ({
  id, baseUrl: 'http://127.0.0.1:4545', username: 'fixture', token: 'test-token', salt: 'test-salt',
  serverType: 'navidrome', serverVersion: '0.64.2', openSubsonic: true,
  extensions: { indexBasedQueue: [1], transcodeOffset: [1], playbackReport: [1], formPost: [1] },
});
const song = (id: string): Song => ({ id, title: id, artist: 'Artist', album: 'Album', suffix: 'flac', bitRate: 900, duration: 100, coverArt: `cover-${id}` });
let metadataWait: Promise<void> | null = null;
const missingLocal = new Set<string>();
const localSongs = new Map<string, Song>();
const remoteSongs = new Map<string, Song | Error>();
const remoteWaits = new Map<string, Promise<void>>();
const songRequests = new Map<string, number>();
const songTimeouts = new Map<string, number>();
let readyWait: Promise<void> = Promise.resolve();
let historyWait: Promise<void> = Promise.resolve();
const recordedListens: string[] = [];
let similar: (id: string, signal?: AbortSignal) => Promise<Song[]> = async () => [];
let remote: () => Promise<PlayQueueByIndex | null> = async () => null;
let savedQueueWait: Promise<void> = Promise.resolve();
let reportWait: Promise<void> = Promise.resolve();
let lyricsWait: Promise<import('../../api/types').StructuredLyrics[]> | null = null;
let lyricsCalls = 0;
let remoteCalls = 0;
let catalogRows: import('../../mixes/types').MixTrack[] = [];
const tableListeners = new Set<() => void>();
let dbGeneration = 1;
let likeWait: Promise<void> = Promise.resolve();
const persistedLikes: string[] = [];
const cachedLyrics = new Map<string, { fetchedAt: number; payload: unknown }>();
let failReports = false;
const reports: { account: string; mediaId: string; state: string; ignoreScrobble?: boolean }[] = [];
const submissions: { account: string; submission: boolean }[] = [];
const outbox: { id: string }[] = [];
let flushOutbox = false;
const localFiles = new Map<string, string>();
const localArt = new Map<string, string>();
const staged = new Map<string, string>();
let directVerified = true;
mock.module('../../downloads/mediaVerification', () => ({
  mediaIsVerified: () => directVerified,
  verifyMediaEndpoints: async () => directVerified,
  streamIsVerified: () => directVerified,
  verifyStreamEndpoint: async () => directVerified,
}));
mock.module('../../api/transport', () => ({ guardedFetch: async () => new Response(null, { status: 206 }) }));
let deviceRequest: (url: string, init: RequestInit) => Promise<Response> = async () => { throw Error('Unexpected device request'); };
mock.module('../../api/platformFetch', () => ({ platformFetch: (url: string, init: RequestInit) => deviceRequest(url, init) }));
const carNotices: { message: string; fatal: boolean }[] = [];
const prefetches: string[][] = [];
const cachedStreams = new Set<string>();
mock.module('../nativeNetwork', () => ({
  setCarNotice: (message: string, fatal: boolean) => { carNotices.push({ message, fatal }); },
  prefetchPlayback: (urls: string[]) => { prefetches.push(urls); },
  isPlaybackCached: (url: string) => [...cachedStreams].some(id => new URL(url).searchParams.get('id') === id),
}));
const refreshedArt = new Map<string, string>();
const artworkState = create(() => ({ epoch: 0 }));
mock.module('../../artwork/runtime', () => ({ useArtworkStore: artworkState, cachedArtworkUri: (_account: string, cover: string) => refreshedArt.get(cover) ?? null,
  artworkCacheSuffix: () => '' }));
let stageWait: Promise<void> | null = null;
const stageWaits = new Map<string, Promise<void>>();
const stageAttempts: string[] = [];
const stagedUrls = new Map<string, string>();
const likes: string[] = [];
function makeClient(a: Account) {
  return {
    account: a, clientName: 'beatly', has: () => true,
    getSong: async (id: string, init?: { timeoutMs?: number }) => {
      songRequests.set(id, (songRequests.get(id) ?? 0) + 1);
      if (init?.timeoutMs) songTimeouts.set(id, init.timeoutMs);
      await remoteWaits.get(id);
      const result = remoteSongs.get(id);
      if (result instanceof Error) throw result;
      return result ?? song(id);
    },
    getLyricsBySongId: async () => { lyricsCalls++; return lyricsWait ?? [{ lang: 'en', synced: false, line: [{ value: a.id }] }]; },
    getLyrics: async () => '',
    getSimilarSongs2: (id: string, _count: number, init?: { signal?: AbortSignal }) => similar(id, init?.signal),
    getPlayQueueByIndex: () => { remoteCalls++; return remote(); }, getPlayQueue: async () => null,
    savePlayQueueByIndex: async (ids: string[], index: number, positionMs: number) => {
      queueSaves.push({ accountId: a.id, ids, index, positionMs });
      await savedQueueWait;
    }, savePlayQueue: async () => savedQueueWait,
    reportPlayback: async (p: { mediaId: string; state: string; ignoreScrobble?: boolean }) => {
      reports.push({ account: a.id, ...p });
      await reportWait;
      if (failReports) throw new Error('offline');
    },
    scrobble: async (_entries: unknown, submission: boolean) => { submissions.push({ account: a.id, submission }); },
    star: async () => { likes.push('star'); await likeWait; }, unstar: async () => { likes.push('unstar'); await likeWait; },
  };
}
const session = create(() => ({ account: account('a'), client: makeClient(account('a')) }));
const settings = create<Settings & { set<K extends keyof Settings>(k: K, v: Settings[K]): void }>((set) => ({
  ...DEFAULT_SETTINGS, autoplaySimilar: false, syncPlayQueue: false,
  set(k, v) { set({ [k]: v }); },
}));
const network = create(() => ({ online: true, type: 'wifi', metered: false }));
const storage = new Map<string, string>();
const playlists: FakePlaylist[] = [];
const radios: FakeLive[] = [];
let audioModeCalls = 0;
let sessionSubscriptions = 0;
let appSubscriptions = 0;
let backgroundListener: ((state: string) => void) | null = null;
const queueSaves: { accountId: string; ids: string[]; index: number; positionMs: number }[] = [];
const subscribeSession = session.subscribe;
mock.module('../../state/session', () => ({
  getAccount: () => session.getState().account,
  hydrateSession: async () => {},
  getClient: () => session.getState().client,
  getClientOrNull: () => session.getState().client,
  useSession: { ...session, subscribe: (...args: Parameters<typeof subscribeSession>) => {
    sessionSubscriptions++; return subscribeSession(...args);
  } },
}));
mock.module('../../state/settings', () => ({ useSettings: settings, qualityFor, streamPresetFor }));
mock.module('../../state/storage', () => ({ kv: {
  getSync: (key: string) => storage.get(key) ?? null,
  setSync: (key: string, value: string) => { storage.set(key, value); },
  removeSync: (key: string) => { storage.delete(key); },
} }));
mock.module('react-native', () => ({
  Platform: { OS: 'android' },
  Alert: {}, Share: {},
  AppState: { addEventListener: (_name: string, fn: (state: string) => void) => {
    appSubscriptions++; backgroundListener = fn; return { remove() {} };
  } },
}));
mock.module('../../db/core', () => ({
  hasDb: () => true, currentAccountId: () => session.getState().account.id, dbEpoch: () => dbGeneration,
  whenDbReady: () => readyWait,
  subscribe: (_tables: unknown, fn: () => void) => { tableListeners.add(fn); return () => tableListeners.delete(fn); },
}));
mock.module('../../downloads/network', () => ({
  useNetwork: network,
  readNetworkNow: async () => {},
  isOfflineNow: () => settings.getState().offlineMode || !network.getState().online,
}));
mock.module('../../downloads/manager', () => ({ useDownloadsStore: create(() => ({ accountId: null, entries: {} })), downloads: {
  init: async () => {},
  localFileFor: (id: string) => localFiles.get(id) ?? null, localArtFor: (id: string) => localArt.get(id) ?? null,
} }));
mock.module('../mediaCache', () => ({
  peekMedia: (key: string) => staged.get(key),
  cacheMedia: async (key: string, url: string) => {
    stageAttempts.push(key);
    stagedUrls.set(key, url);
    await stageWaits.get(key);
    if (stageWait) await stageWait;
    const uri = `file:///private-cache/${encodeURIComponent(key)}`;
    staged.set(key, uri); return uri;
  },
  clearMedia: () => staged.clear(), cancelPendingMedia: () => {}, retainMedia: () => {},
}));
mock.module('../../db/repo/lyrics', () => ({ getLyricsCache: async (id: string) => cachedLyrics.get(id) ?? null, putLyricsCache: async () => {} }));
mock.module('../../db/repo/annotations', () => ({
  setStarredLocal: async (_kind: string, id: string) => { persistedLikes.push(id); }, bumpPlay: async () => {},
  onPlayBumped: () => () => {},
}));
mock.module('../../db/repo/history', () => ({
  recordListen: async ({ songId }: { songId: string }) => { recordedListens.push(songId); await historyWait; },
  listenEvents: async () => [],
}));
mock.module('../../db/repo/outbox', () => ({
  clearOutbox: async () => {}, deleteOutbox: async () => { if (flushOutbox) outbox.length = 0; },
  dueOutbox: async () => flushOutbox ? outbox.map(x => ({ ...x, attempts: 0, payload: { songId: 'offline-song', time: 1 } })) : [],
  enqueueOutbox: async (p: { id: string }) => { outbox.push(p); },
  markOutboxFailed: async () => {}, nextOutboxRetryAt: async () => null, pruneOutbox: async () => {},
}));

class FakePlaylist {
  currentIndex = 0;
  currentTime = 0;
  isLoaded = true;
  sources: AudioSource[] = [];
  volume = 1;
  playbackRate = 1;
  loop = 'none';
  playing = false;
  isBuffering = false;
  playCalls = 0;
  finishOnClear = false;
  rillPreloadEnabled = false;
  carTimeline?: { offset: number; duration: number; canSeek: boolean };
  setAutoTimeline(offset: number, duration: number, canSeek: boolean) {
    this.carTimeline = { offset, duration, canSeek };
  }
  metadata: AudioMetadata | undefined;
  seekWait: Promise<void> = Promise.resolve();
  seekTargets: number[] = [];
  listeners = new Map<string, (s: AudioPlaylistStatus) => void>();
  get trackCount() { return this.sources.length; }
  addListener(name: string, fn: (s: AudioPlaylistStatus) => void) {
    this.listeners.set(name, fn); return { remove: () => this.listeners.delete(name) };
  }
  clear() {
    this.sources = []; this.currentIndex = 0; this.playing = false;
    if (this.finishOnClear) {
      // Media3 can enter ENDED when a prepared playlist is cleared. Its event reaches
      // JS after synchronous add/skipTo/play have already installed a new window.
      const status = this.status({ didJustFinish: true });
      queueMicrotask(() => this.listeners.get('playlistStatusUpdate')?.(status));
    }
  }
  add(source: AudioSource) { this.sources.push(source); }
  insert(source: AudioSource, i: number) { this.sources.splice(i, 0, source); if (i <= this.currentIndex) this.currentIndex++; }
  remove(i: number) { this.sources.splice(i, 1); if (i < this.currentIndex) this.currentIndex--; }
  skipTo(i: number) { this.currentIndex = i; }
  next() { if (this.currentIndex + 1 < this.sources.length) this.currentIndex++; }
  play() { this.playing = true; this.playCalls++; }
  pause() { this.playing = false; }
  seekTo(sec: number) { this.seekTargets.push(sec); return this.seekWait; }
  destroy() {}
  release() {}
  setActiveForLockScreen(_active: boolean, meta: AudioMetadata) { this.metadata = meta; }
  updateLockScreenMetadata(meta: AudioMetadata) { this.metadata = meta; }
  clearLockScreenControls() { this.metadata = undefined; }
  status(overrides: Partial<AudioPlaylistStatus> & { error?: { message: string } } = {}): AudioPlaylistStatus {
    return {
      id: 'test', currentIndex: this.currentIndex, trackCount: this.trackCount, currentTime: 0, duration: 100,
      playing: this.playing, isBuffering: this.isBuffering, isLoaded: true, playbackRate: 1, muted: false,
      volume: 1, loop: 'none', didJustFinish: false, ...overrides,
    };
  }
  emit(overrides: Partial<AudioPlaylistStatus> & { error?: { message: string } } = {}) {
    this.playing = overrides.playing ?? this.playing;
    this.isBuffering = overrides.isBuffering ?? this.isBuffering;
    this.listeners.get('playlistStatusUpdate')?.(this.status(overrides));
  }
}
class FakeLive {
  volume = 1;
  metadata: AudioMetadata | undefined;
  playing = false;
  removed = false;
  listener: ((s: AudioStatus) => void) | null = null;
  addListener(_name: string, fn: (s: AudioStatus) => void) { this.listener = fn; return { remove: () => { this.listener = null; } }; }
  play() { this.playing = true; }
  pause() { this.playing = false; }
  remove() { this.removed = true; }
  setActiveForLockScreen(_active: boolean, meta: AudioMetadata) { this.metadata = meta; }
  clearLockScreenControls() { this.metadata = undefined; }
}
mock.module('expo-audio', () => ({
  setAudioModeAsync: async () => { audioModeCalls++; },
  createAudioPlaylist: () => { const p = new FakePlaylist(); playlists.push(p); return p; },
  createAudioPlayer: () => { const p = new FakeLive(); radios.push(p); return p; },
}));
mock.module('../radioArtists', () => ({ similarArtistsFor: async () => [] }));
mock.module('../../db/repo/songs', () => ({
  getSongsMap: async (ids: string[]) => {
    const wait = metadataWait;
    if (wait) await wait;
    return new Map(ids.filter(id => !missingLocal.has(id)).map((id) => [id, rowFromSong(localSongs.get(id) ?? song(id))!]));
  },
  getSong: async () => null, allSongsForMix: async () => catalogRows,
  listSongIds: async ({ albumId, artistId, downloadedOnly, limit }: {
    albumId?: string; artistId?: string; downloadedOnly?: boolean; limit: number;
  }) => catalogRows
    .filter(t => (albumId ? t.albumId === albumId : t.artistId === artistId) && (!downloadedOnly || localFiles.has(t.id)))
    .slice(0, limit).map(t => t.id),
}));
// Let Bun finish registering native-module mocks before loading the controller graph.
await delay(0);
const { songRowFromApi: rowFromSong, SongRowCache } = await import('../rows');
const { controller: player } = await import('../controller');
const { Scrobbler } = await import('../scrobbler');
const { usePlayerStore: state, useProgressStore: progress } = await import('../store');
const { loadLyrics, peekLyrics, invalidateLyricsMemory } = await import('../lyrics');

let phase = "init";
const watchdog = setTimeout(() => { console.error("runtime stalled at", phase); process.exit(1); }, 35_000);
phase = "await Promise.all([player.init(), player.init(), player.init()]);";
settings.setState({ syncPlayQueue: true, offlineMode: true });
await Promise.all([player.init(), player.init(), player.init()]);
assert.equal(remoteCalls, 0, 'F01 cold offline init never fetches a remote queue');
settings.setState({ syncPlayQueue: false, offlineMode: false });
assert.equal(audioModeCalls, 1);
assert.equal(sessionSubscriptions, 1);
assert.equal(playlists.length, 0, 'restore is lazy');

if (process.env.RILL_PLAYBACK_BENCHMARK === '1') {
  const selectionMs: number[] = [];
  const transcodeDispatchMs: number[] = [];
  for (let i = 0; i < 7; i++) {
    const neighbour = `benchmark-neighbour-${i}`;
    const gate = deferred<void>();
    missingLocal.add(neighbour); remoteWaits.set(neighbour, gate.promise);
    const release = setTimeout(() => gate.resolve(), 300);
    const start = performance.now();
    await player.playSongs([`benchmark-selected-${i}`, neighbour]);
    selectionMs.push(performance.now() - start);
    gate.resolve(); clearTimeout(release); await settle();
    missingLocal.delete(neighbour); remoteWaits.delete(neighbour);
  }
  settings.setState({ streamQualityWifi: 'mp3_128' });
  await player.playSongs(['benchmark-transcode']);
  for (let i = 0; i < 7; i++) {
    const target = 15 + i;
    const start = performance.now();
    await player.seekTo(target);
    while (performance.now() - start < 1000) {
      const native = playlists.at(-1)!;
      const source = native.sources[native.currentIndex];
      if (source && typeof source === 'object' && 'uri' in source && source.uri &&
        new URL(source.uri).searchParams.get('timeOffset') === String(target)) break;
      await delay(1);
    }
    assert(performance.now() - start < 1000);
    transcodeDispatchMs.push(performance.now() - start);
  }
  console.log(JSON.stringify({ boundary: 'mock native dispatch, not decoder or speaker latency',
    neighbourDelayMs: 300, selectionMs, transcodeDispatchMs }));
  clearTimeout(watchdog); player.clearQueue(); process.exit(0);
}

settings.setState({ syncPlayQueue: true });
const background = () => { backgroundListener?.('background'); };
background();
phase = "await settle();";
await settle();
assert.equal(queueSaves.length, 0, 'empty new account preserves remote offer');
player.clearQueue();
background();
phase = "await settle();";
await settle();
assert.deepEqual(queueSaves.at(-1)?.ids, [], 'explicit Clear empties remote queue');
const saving = deferred<void>();
savedQueueWait = saving.promise;
phase = "await player.playSongs(['save-first']);";
await player.playSongs(['save-first']);
background();
phase = "await settle();";
await settle();
const saveCount = queueSaves.length;
phase = "await player.playSongs(['save-latest']);";
await player.playSongs(['save-latest']);
background();
phase = "await settle();";
await settle();
assert.equal(queueSaves.length, saveCount, 'queue writes are serialized');
saving.resolve();
savedQueueWait = Promise.resolve();
phase = "await settle();";
await settle();
assert.deepEqual(queueSaves.at(-1)?.ids, ['save-latest']);
settings.setState({ syncPlayQueue: false });
player.clearQueue();
assert.equal(appSubscriptions, 1);

phase = "await player.shuffleSongs(['s1', 's2', 's3'], { kind: 'library', title: 'Songs' });";
await player.shuffleSongs(['s1', 's2', 's3'], { kind: 'library', title: 'Songs' });
phase = "await player.playMix({ songIds: ['s1', 's2'] }, { kind: 'mix', title: 'Mix' });";
await player.playMix({ songIds: ['s1', 's2'] }, { kind: 'mix', title: 'Mix' });
await settle(); // allow guarded background preparation of the next native source
assert.equal(state.getState().shuffle, false);
assert.deepEqual(state.getState().queue.map((s) => s.songId), ['s1', 's2']);
assert.equal(playlists.length, 1);
const pl = playlists[0];
assert.equal(pl.metadata?.title, 's1');
pl.currentIndex++;
pl.emit({ currentTime: 0 });
assert.equal(state.getState().current?.id, 's2');
assert.equal(pl.metadata?.title, 's2');
phase = "await settle();";
await settle();
pl.emit({ didJustFinish: true, currentTime: 100, playing: false });
assert.equal(state.getState().ended, true);
assert.equal(state.getState().isPlaying, false);
player.play();
phase = "await settle();";
await settle();
assert.equal(state.getState().current?.id, 's1');
assert.equal(state.getState().playIntent, true);

const metadata = deferred<void>();
metadataWait = metadata.promise;
phase = "const loading = player.playSongs(['delayed']);";
const loading = player.playSongs(['delayed']);
phase = "await settle();";
await settle();
player.pause();
metadata.resolve();
metadataWait = null;
phase = "await loading;";
await loading;
assert.equal(pl.playing, false, 'pause while loading wins');
assert.equal(state.getState().playIntent, false);

const similarWait = deferred<Song[]>();
similar = () => similarWait.promise;
settings.setState({ autoplaySimilar: true });
phase = "await player.playSongs(['autoplay-seed']);";
await player.playSongs(['autoplay-seed']);
player.clearQueue();
similarWait.resolve([song('stale-suggestion')]);
phase = "await settle();";
await settle();
assert.deepEqual(state.getState().autoplayItems, [], 'cleared queue rejects old radio completion');
settings.setState({ autoplaySimilar: false });

const radioWait = deferred<Song[]>();
similar = () => radioWait.promise;
const pendingRadio = player.startRadio({ songId: 'seed' });
await pendingRadio;
phase = "await player.playSongs(['new-intent']);";
await player.playSongs(['new-intent']);
radioWait.resolve([song('old-radio')]);
phase = "await pendingRadio;";
await pendingRadio;
assert.equal(state.getState().current?.id, 'new-intent');
assert.deepEqual(state.getState().queue.map(it => it.songId), ['new-intent']);

const queueWait = deferred<void>();
metadataWait = queueWait.promise;
const queueLoad = player.playSongs(['queue-loading']);
phase = "await settle();";
await settle();
phase = "await player.playStream({ id: 'station', name: 'Station', streamUrl: 'https://station.invalid/live?t";
await player.playStream({ id: 'station', name: 'Station', streamUrl: 'https://station.invalid/live?token=private' });
queueWait.resolve();
metadataWait = null;
phase = "await queueLoad;";
await queueLoad;
assert.equal(pl.playing, false, 'stale queue rebuild cannot play over radio');
assert.equal(radios.at(-1)?.metadata?.title, 'Station');
assert.equal(state.getState().canSeek, false);
phase = "await player.toggleLikeCurrent();";
await player.toggleLikeCurrent();
assert.equal(likes.length, 0, 'radio cannot star paused queue song');
player.setSleepTimer(0.0001);
phase = "await delay(12);";
await delay(12);
assert.equal(radios.at(-1)?.playing, false, 'sleep timer stops radio without needing a status event');
player.stopStream();
assert.equal(state.getState().queue[0]?.songId, 'queue-loading');
assert.equal(state.getState().playIntent, false);

phase = "await player.playSongs(['seek-one', 'seek-two']);";
await player.playSongs(['seek-one', 'seek-two']);
phase = "await player.seekTo(20);";
await player.seekTo(20);
player.pause();
// Re-entering init leaves the current paused queue and native subscriptions alone.
phase = "await player.init();";
await player.init();
assert.equal(playlists.length, 1);
assert.equal(state.getState().current?.id, 'seek-one');
assert.equal(progress.getState().positionSec, 20);

// Guarded complete-file staging makes even transcoded seeks local, preserving the UI timeline and paused intent.
directVerified = false;
settings.setState({ streamQualityWifi: 'mp3_128' });
phase = "await player.playSongs(['transcode']);";
await player.playSongs(['transcode']);
phase = "await player.seekTo(40);";
await player.seekTo(40);
phase = "await delay(280);";
await delay(280);
phase = "await settle();";
await settle();
const transcodedSource = pl.sources[pl.currentIndex];
assert.equal(typeof transcodedSource, 'object');
assert(transcodedSource && typeof transcodedSource === 'object' && 'uri' in transcodedSource);
assert.match(transcodedSource.uri!, /^file:\/\//);
assert.equal(progress.getState().positionSec, 40);
player.pause();
assert.equal(state.getState().isPlaying, false);
settings.setState({ streamQualityWifi: 'original' });
directVerified = true;

// A seek promise belonging to a replaced track cannot start a newer track awaiting its own seek.
player.acceptRemoteQueue({ songIds: ['seek-pending'], index: 0, positionSec: 20, changedBy: '', changedAt: '' });
const seekWait = deferred<void>();
pl.seekWait = seekWait.promise;
player.play();
phase = "await settle();";
await settle();
pl.emit({ playing: false });
phase = "await player.playSongs(['seek-replacement']);";
await player.playSongs(['seek-replacement']);
const playsBeforeOldSeek = pl.playCalls;
seekWait.resolve();
phase = "await settle();";
await settle();
assert.equal(pl.playCalls, playsBeforeOldSeek);
pl.seekWait = Promise.resolve();

const remoteWait = deferred<PlayQueueByIndex | null>();
remote = () => remoteWait.promise;
const oldRemote = player.fetchRemoteQueue();
session.setState({ account: account('b'), client: makeClient(account('b')) });
phase = "await player.init();";
await player.init();
remoteWait.resolve({ entry: [song('foreign')], currentIndex: 99, position: 5000,
  username: 'fixture', changed: new Date(Date.now() + 60_000).toISOString(), changedBy: 'Other client' });
assert.equal(await oldRemote, null);
assert.equal(state.getState().remoteOffer, null);
assert.equal(state.getState().queue.length, 0);
assert.equal(sessionSubscriptions, 1);

remote = async () => ({ entry: [song('remote')], currentIndex: 99, position: 5000,
  username: 'fixture', changed: new Date(Date.now() + 60_000).toISOString(), changedBy: 'Other client' });
const offer = await player.fetchRemoteQueue();
assert.equal(offer?.index, 0);
assert.equal(offer?.positionSec, 5);

// A restore already waiting on SQLite must not replace a song picked after the account switch.
storage.set('beatly.player.v1.c', serializePlayback({ accountId: 'c',
  model: createQueue(['restored'], {}, createIdGen('restore')), positionSec: 9,
  context: null, rate: 1, changedAt: 1, session: null }));
const dbWait = deferred<void>();
readyWait = dbWait.promise;
session.setState({ account: account('c'), client: makeClient(account('c')) });
phase = "await player.playSongs(['chosen-during-restore']);";
await player.playSongs(['chosen-during-restore']);
dbWait.resolve();
readyWait = Promise.resolve();
phase = "await player.init();";
await player.init();
assert.equal(state.getState().current?.id, 'chosen-during-restore');
assert.equal(state.getState().playIntent, true);
assert.notEqual(progress.getState().positionSec, 9);

// A metadata read from a previous account must not re-populate a cleared row cache.
const cache = new SongRowCache();
const rowsWait = deferred<void>();
metadataWait = rowsWait.promise;
const oldRows = cache.ensure(['old-account-row']);
cache.clear();
rowsWait.resolve();
metadataWait = null;
phase = "await oldRows;";
await oldRows;
assert.equal(cache.get('old-account-row'), undefined);

const accountLyrics = await loadLyrics('shared-song-id');
assert.equal(accountLyrics.docs[0]?.lines[0]?.text, 'c');
const pendingLyrics = deferred<import('../../api/types').StructuredLyrics[]>();
lyricsWait = pendingLyrics.promise;
const lyricsFromOldAccount = loadLyrics('pending-lyrics');
phase = "await settle();";
await settle();
session.setState({ account: account('lyrics-new'), client: makeClient(account('lyrics-new')) });
pendingLyrics.resolve([{ lang: 'en', synced: false, line: [{ value: 'old account text' }] }]);
phase = "await assert.rejects(lyricsFromOldAccount, { name: 'AbortError' });";
await assert.rejects(lyricsFromOldAccount, { name: 'AbortError' });
lyricsWait = null;
assert.equal(peekLyrics('shared-song-id'), null);
const newAccountLyrics = await loadLyrics('shared-song-id');
assert.equal(newAccountLyrics.docs[0]?.lines[0]?.text, 'lyrics-new');
assert.equal(lyricsCalls, 3);

// A slow history write must never allow B/starting before A/stopped.
reports.length = 0;
const sc = new Scrobbler();
const history = deferred<void>();
historyWait = history.promise;
sc.begin('occ-a', 'report-a', 60);
for (let i = 0; i <= 31; i++) sc.tick(10_000 + i * 1000, true, i, 1);
const ended = sc.end('transition', 60);
sc.begin('occ-b', 'report-b', 60);
sc.tick(50_000, true, 0, 1);
phase = "await settle();";
await settle();
const stoppedIndex = reports.findIndex((r) => r.mediaId === 'report-a' && r.state === 'stopped');
const startedIndex = reports.findIndex((r) => r.mediaId === 'report-b' && r.state === 'starting');
assert(stoppedIndex >= 0 && startedIndex > stoppedIndex);
assert.equal(reports[stoppedIndex].ignoreScrobble, undefined);
history.resolve();
phase = "await ended;";
await ended;
historyWait = Promise.resolve();
assert.equal(outbox.length, 0, 'successful report path never submits outbox scrobble');

const blockedReport = deferred<void>();
reportWait = blockedReport.promise;
reports.length = 0;
sc.begin('old-occ', 'old-song', 60);
sc.tick(100_000, true, 0, 1);
phase = "await settle();";
await settle();
sc.reset();
session.setState({ account: account('d'), client: makeClient(account('d')) });
blockedReport.resolve();
reportWait = Promise.resolve();
phase = "await settle();";
await settle();
assert.equal(reports.filter((r) => r.mediaId === 'old-song').length, 1, 'reset discards queued reports');

failReports = true;
const failedSc = new Scrobbler();
failedSc.begin('failed-occ', 'failed-song', 60);
failedSc.tick(200_000, true, 0, 1);
phase = "await settle();";
await settle();
for (let i = 1; i <= 31; i++) failedSc.tick(200_000 + i * 1000, true, i, 1);
phase = "await settle();";
await settle();
phase = "await failedSc.end('ended', 60);";
await failedSc.end('ended', 60);
assert.equal(outbox.length, 1, 'failed report hands off exactly one durable scrobble');
failReports = false;

player.pause();
const blobs = [...storage.values()].join('\n');
assert(!blobs.includes('test-token') && !blobs.includes('test-salt') && !blobs.includes('station.invalid'));

// F12: metadata omits uncached art, then updates with private-file art after the fetch finishes.
const artWait = deferred<void>();
stageWait = artWait.promise;
localFiles.set('art-song', 'file:///downloads/art-song.flac');
phase = "await player.playSongs(['art-song']);";
await player.playSongs(['art-song']);
let currentPl = playlists.at(-1)!;
assert.equal(currentPl.metadata?.artworkUrl, undefined);
artWait.resolve(); stageWait = null; await settle();
assert.match(currentPl.metadata?.artworkUrl ?? '', /^file:\/\//);
assert(!JSON.stringify(currentPl.metadata).includes('test-token'));
assert(!JSON.stringify(currentPl.metadata).includes('test-salt'));
localArt.set('cover-saved-art', 'file:///downloads/saved.jpg');
phase = "await player.playSongs(['saved-art']); await settle();";
await player.playSongs(['saved-art']); await settle();
assert.equal(playlists.at(-1)!.metadata?.artworkUrl, 'file:///downloads/saved.jpg');
const artPlayer = playlists.at(-1)!;
refreshedArt.set('cover-saved-art', 'file:///cache/new-cover.img');
artworkState.setState({ epoch: 1 });
await settle();
assert.equal(artPlayer.metadata?.artworkUrl, 'file:///cache/new-cover.img');
assert.equal(playlists.at(-1), artPlayer, 'updating the lock-screen cover never rebuilds the audio player');

// F01: Offline mode synchronously stops a staged remote rendition and refuses Like/external radio.
phase = "await player.playSongs(['online-song', 'next-song']);";
await player.playSongs(['online-song', 'next-song']);
currentPl = playlists.at(-1)!;
assert(currentPl.playing);
const likeCount = likes.length;
settings.setState({ offlineMode: true });
assert.equal(currentPl.playing, false);
phase = "await settle();";
await settle();
assert.equal(state.getState().playIntent, false);
phase = "await assert.rejects(player.toggleLikeCurrent(), { name: 'OfflineError' });";
await assert.rejects(player.toggleLikeCurrent(), { name: 'OfflineError' });
phase = "await assert.rejects(player.playStream({ id: 'x', name: 'X', streamUrl: 'https://station.invalid/liv";
await assert.rejects(player.playStream({ id: 'x', name: 'X', streamUrl: 'https://station.invalid/live' }), { name: 'OfflineError' });
assert.equal(likes.length, likeCount);
phase = "await player.playSongs(['missing-offline']);";
await player.playSongs(['missing-offline']);
assert.equal(state.getState().playIntent, false);
settings.setState({ offlineMode: false });

// F01: A READY copy takes over at the same position, while retaining paused/playing intent.
phase = "await player.playSongs(['handoff']);";
await player.playSongs(['handoff']);
currentPl = playlists.at(-1)!;
phase = "await delay(410); // move beyond the earlier seek status grace period";
await delay(410); // move beyond the earlier seek status grace period
currentPl.emit({ currentTime: 23 });
localFiles.set('handoff', 'file:///downloads/handoff.flac');
settings.setState({ offlineMode: true }); await settle();
assert.equal(state.getState().playIntent, true);
assert.equal(progress.getState().positionSec, 23);
const handoff = playlists.at(-1)!;
assert.equal((handoff.sources[handoff.currentIndex] as { uri: string }).uri, 'file:///downloads/handoff.flac');
handoff.emit({ currentTime: 23 }); await settle();
settings.setState({ offlineMode: false });

// F04: The same physical connection flushes the outbox when Offline mode ends.
outbox.length = 0; submissions.length = 0; flushOutbox = true;
localFiles.set('offline-song', 'file:///downloads/offline-song.flac');
settings.setState({ offlineMode: true });
phase = "await player.playSongs(['offline-song']);";
await player.playSongs(['offline-song']);
const realNow = Date.now;
let now = realNow(); Date.now = () => now;
currentPl = playlists.at(-1)!;
for (let i = 0; i < 60; i++) { now += 1000; currentPl.emit({ currentTime: i }); await settle(); }
phase = "await delay(10); await settle();";
await delay(10); await settle();
assert.equal(outbox.length, 1);
assert.equal(submissions.length, 0);
settings.setState({ offlineMode: false }); await settle();
assert.equal(outbox.length, 0);
assert.equal(submissions.filter(x => x.submission).length, 1);
flushOutbox = false;

// F05: Native loop repeats A without a synthetic slot; remote Next goes to B even at 99/100 s.
directVerified = true;
phase = "await player.playSongs(['one', 'two']);";
await player.playSongs(['one', 'two']);
while (state.getState().repeat !== 'one') player.cycleRepeat();
phase = "await settle(); currentPl = playlists.at(-1)!;";
await settle(); currentPl = playlists.at(-1)!;
currentPl.emit({ currentTime: 99 });
assert.equal(currentPl.loop, 'single');
currentPl.emit({ currentTime: 0 }); await settle();
assert.equal(state.getState().current?.id, 'one', 'natural repeat remains one');
currentPl.emit({ currentTime: 99 });
currentPl.next(); currentPl.emit({ currentTime: 0 }); await settle();
assert.equal(state.getState().current?.id, 'two', 'lock-screen Next bypasses repeat slot');
while (state.getState().repeat !== 'off') player.cycleRepeat();

// F13: A late radio result cannot restart playback after an observed native Pause or Next.
for (const command of ['pause', 'next'] as const) {
  await player.playSongs(['intent-current', 'intent-next']);
  await settle(); currentPl = playlists.at(-1)!;
  currentPl.emit({ currentTime: 10 });
  const wait = deferred<Song[]>(); similar = () => wait.promise;
  const oldRadio = player.startRadio({ artistId: 'unindexed-artist' });
  await settle();
  now += 2000;
  if (command === 'pause') { currentPl.playing = false; currentPl.emit({ currentTime: 10, playing: false }); }
  else { currentPl.next(); currentPl.emit({ currentTime: 0 }); }
  wait.resolve([song('stale-recommendation')]); await oldRadio; await settle();
  assert.notEqual(state.getState().current?.id, 'stale-recommendation');
  if (command === 'pause') assert.equal(state.getState().playIntent, false);
}
Date.now = realNow;

// F13: The external-station native player and direct Pause also invalidate pending selections.
for (const native of [true, false]) {
  await player.playStream({ id: 'station-pause', name: 'Station', streamUrl: 'https://station.invalid/live' });
  const wait = deferred<Song[]>(); similar = () => wait.promise;
  const oldRadio = player.startRadio({ albumId: 'unindexed-album' });
  await settle();
  if (native) radios.at(-1)!.listener?.({ isLoaded: true, isBuffering: false, playing: false } as AudioStatus);
  else player.pause();
  wait.resolve([song('live-stale-recommendation')]); await oldRadio; await settle();
  assert.notEqual(state.getState().current?.id, 'live-stale-recommendation');
  assert.equal(state.getState().playIntent, false);
}

// F10: A fully downloaded newer selection is not queued behind an obsolete slow staging operation.
const slowStage = deferred<void>();
directVerified = false;
stageWait = slowStage.promise;
const obsoletePlay = player.playSongs(['slow-stage']);
await settle();
localFiles.set('ready-new-intent', 'file:///downloads/ready-new-intent.flac');
const newerPlay = player.playSongs(['ready-new-intent']);
await newerPlay;
assert.equal(state.getState().current?.id, 'ready-new-intent');
assert.equal(state.getState().playIntent, true);
slowStage.resolve(); stageWait = null;
await obsoletePlay; await settle();
assert.equal(state.getState().current?.id, 'ready-new-intent');

// A seek while source preparation is pending must supersede the captured old start position.
const seekStage = deferred<void>();
stageWait = seekStage.promise;
const bufferingPlay = player.playSongs(['seek-during-buffering']);
await settle();
await player.seekTo(35);
stageWait = null; seekStage.resolve();
await bufferingPlay; await settle(); await settle();
const seekPl = playlists.at(-1)!;
seekPl.emit({ isLoaded: true }); await settle();
assert.equal(state.getState().current?.id, 'seek-during-buffering');
assert.equal(seekPl.seekTargets.at(-1), 35);
assert.equal(progress.getState().positionSec, 35);

// Wave 4: verified originals start without staging, transcodes restart at an absolute offset.
directVerified = true;
// Clearing a previous window must not finish the newly selected first search/album track.
for (const kind of ['search', 'album'] as const) {
  currentPl = playlists.at(-1)!;
  currentPl.finishOnClear = true;
  const ids = [`${kind}-first`, `${kind}-second`];
  await player.playSongs(ids, 0, { kind, title: kind }); await settle();
  currentPl.finishOnClear = false;
  assert.equal(state.getState().current?.id, ids[0], `${kind}: queued empty-window finish cannot skip selection`);
  assert.equal(state.getState().index, 0);
  assert.equal(progress.getState().positionSec, 0);
  assert.equal(new URL((currentPl.sources[currentPl.currentIndex] as { uri: string }).uri).searchParams.get('id'), ids[0]);
  currentPl.next(); currentPl.emit(); await settle();
  assert.equal(state.getState().current?.id, ids[1], `${kind}: explicit Next still advances once`);
}

// A queued finish from the old final slot can also match the new window's size/index.
await player.playSongs(['old-before', 'old-last'], 1); await settle();
currentPl = playlists.at(-1)!;
const oldFinish = currentPl.status({ didJustFinish: true, playing: false, currentTime: 100 });
await player.playSongs(['new-before', 'new-last'], 1); await settle();
currentPl.listeners.get('playlistStatusUpdate')?.(oldFinish);
assert.equal(state.getState().current?.id, 'new-last');
assert.equal(state.getState().ended, false, 'old finish cannot end an actively playing replacement');
assert.equal(progress.getState().positionSec, 0, 'old finish cannot overwrite the replacement position');
player.pause();
currentPl.isBuffering = true;
currentPl.listeners.get('playlistStatusUpdate')?.(oldFinish);
assert.equal(state.getState().ended, false, 'old finish cannot end a buffering replacement');
currentPl.emit({ didJustFinish: true, playing: false, isBuffering: false, currentTime: 100 });
assert.equal(state.getState().ended, true, 'a real end still finishes the final song');

// Starting inside an album or Liked queue selects that exact recording, then Next keeps list order.
for (const kind of ['album', 'liked'] as const) {
  const ids = [`${kind}-before`, `${kind}-rude`, `${kind}-after`];
  await player.playSongs(ids, 1, { kind, title: kind }); await settle();
  currentPl = playlists.at(-1)!;
  assert.equal(state.getState().current?.id, ids[1]);
  assert.equal(state.getState().index, 1);
  assert.equal(new URL((currentPl.sources[currentPl.currentIndex] as { uri: string }).uri).searchParams.get('id'), ids[1]);
  currentPl.next(); currentPl.emit(); await settle();
  assert.equal(state.getState().current?.id, ids[2]);
  assert.equal(state.getState().index, 2);
  assert.equal(currentPl.metadata?.title, ids[2]);
}
await player.playSongs(['direct-original', 'direct-next']); await settle();
currentPl = playlists.at(-1)!;
let nativeSource = currentPl.sources[currentPl.currentIndex] as { uri: string };
assert.match(nativeSource.uri, /^http:/);
assert.equal(new URL(nativeSource.uri).searchParams.get('format'), 'raw');
assert.equal(currentPl.sources.length - currentPl.currentIndex - 1, 1);
// A delayed error for an old native slot must not fail the selected recording.
currentPl.emit({ currentIndex: currentPl.currentIndex + 1, error: { message: 'stale' } });
assert.equal(state.getState().playIntent, true);
assert.equal(state.getState().current?.id, 'direct-original');
// A failing direct stream retries from a private file; repeated failure never silently skips it.
currentPl.emit({ error: { message: 'stream failed' } });
await delay(1100); await settle();
currentPl = playlists.at(-1)!;
assert.match((currentPl.sources[currentPl.currentIndex] as { uri: string }).uri, /^file:/);
currentPl.emit({ error: { message: 'cached file failed' } });
await delay(2100); await settle();
currentPl = playlists.at(-1)!;
currentPl.emit({ error: { message: 'cached file failed again' } });
assert.equal(state.getState().current?.id, 'direct-original');
assert.equal(state.getState().playIntent, false);
assert.match(state.getState().error ?? '', /Press Play to retry/);
player.play(); await settle();
assert.equal(state.getState().error, null, 'a successful source retry retires the old error without changing songs');
assert.equal(state.getState().current?.id, 'direct-original');
settings.setState({ streamQualityWifi: 'mp3_128' });
await player.playSongs(['direct-transcode']); await player.seekTo(37); await delay(280); await settle();
nativeSource = playlists.at(-1)!.sources[playlists.at(-1)!.currentIndex] as { uri: string };
assert.equal(new URL(nativeSource.uri).searchParams.get('timeOffset'), '37');
assert.equal(progress.getState().positionSec, 37);
assert.deepEqual(playlists.at(-1)!.carTimeline, { offset: 37000, duration: 100000, canSeek: true });

phase = 'stock Navidrome seeks with incomplete format metadata';
const partialSong = (id: string): Song => ({ ...song(id), duration: 40, suffix: undefined, bitRate: 96 });
const selectedUri = () => (currentPl.sources[currentPl.currentIndex] as { uri: string }).uri;
settings.setState({ streamQualityWifi: 'opus128' });
for (const id of ['partial-opus', 'partial-next', 'partial-failed', 'partial-flac']) localSongs.set(id, partialSong(id));
remoteSongs.set('partial-opus', { ...partialSong('partial-opus'), suffix: 'OPUS' });
await player.playSongs(['partial-opus', 'partial-next']); await settle();
currentPl = playlists.at(-1)!;
assert.equal(songRequests.has('partial-opus'), false, 'starting at zero needs no format probe');
assert.equal(new URL(selectedUri()).searchParams.get('format'), 'opus');
await player.seekTo(13); await delay(100);
assert.equal(songRequests.get('partial-opus'), 1);
assert.equal(songTimeouts.get('partial-opus'), 1_500);
assert.equal(songRequests.has('partial-next'), false, 'only the selected row needs its suffix refreshed');
assert.equal(new URL(selectedUri()).searchParams.get('format'), 'raw');
assert.equal(new URL(selectedUri()).searchParams.has('timeOffset'), false);
currentPl.emit({ duration: 40 }); await settle();
assert.equal(currentPl.seekTargets.at(-1), 13);
assert.equal(state.getState().durationSec, 40);
assert.deepEqual(currentPl.carTimeline, { offset: 0, duration: 40000, canSeek: true });

async function resumePartial(id: string, positionSec = 13) {
  player.acceptRemoteQueue({ songIds: [id], index: 0, positionSec, changedBy: '', changedAt: '' });
  player.play(); await settle(); await settle();
}
localSongs.set('partial-high', partialSong('partial-high'));
remoteSongs.set('partial-high', { ...partialSong('partial-high'), suffix: 'opus', bitRate: 192 });
for (const id of ['partial-flac', 'partial-high']) {
  await resumePartial(id);
  assert.equal(songRequests.get(id), 1);
  assert.equal(new URL(selectedUri()).searchParams.get('timeOffset'), '13', 'confirmed transcodes keep server-side seeking');
  assert.equal(new URL(selectedUri()).searchParams.get('format'), 'opus');
}

settings.setState({ streamQualityWifi: 'mp3_128' });
remoteSongs.set('partial-failed', Error('getSong unavailable'));
await resumePartial('partial-failed', 13.25);
const partialKey = `${session.getState().account.id}:song:partial-failed:mp3:128`;
assert.equal(songRequests.get('partial-failed'), 1);
assert.match(selectedUri(), /^file:/, 'a verified endpoint can still ignore timeOffset');
const stagedRequest = new URL(stagedUrls.get(partialKey)!).searchParams;
assert.equal(stagedRequest.get('format'), 'mp3');
assert.equal(stagedRequest.get('maxBitRate'), '128');
assert.equal(stagedRequest.has('timeOffset'), false);
assert.equal(currentPl.playing, false, 'do not play from zero while waiting for the native seek');
currentPl.emit({ duration: 40 }); await settle();
assert.equal(currentPl.seekTargets.at(-1), 13.25);
assert.equal(state.getState().durationSec, 40);
assert.equal(currentPl.playing, true);
await player.seekTo(21.5);
assert.equal(currentPl.seekTargets.at(-1), 21.5);
const partialSession = state.getState().queue[0].occurrenceId;

missingLocal.add('missing-row');
remoteSongs.set('missing-row', Error('no metadata'));
await resumePartial('missing-row', 9.5);
assert.match(selectedUri(), /^file:/, 'even a missing local row must not imply a server offset');
currentPl.emit({ duration: 40 }); await settle();
assert.equal(currentPl.seekTargets.at(-1), 9.5);
assert.equal(state.getState().durationSec, 40);

await player.resumeQueueSession(partialSession);
assert.equal(state.getState().playIntent, false);
player.play(); await settle(); await settle();
assert.equal(selectedUri(), staged.get(partialKey));
assert.equal(songRequests.get('partial-failed'), 1, 'the saved session can use its already staged file');
assert.equal(stageAttempts.filter(key => key === partialKey).length, 1);
currentPl.emit({ duration: 40 }); await settle();
assert.equal(currentPl.seekTargets.at(-1), 21.5);

cachedStreams.add('partial-cached');
localFiles.set('partial-download', 'file:///downloads/partial-download.mp3');
for (const id of ['partial-cached', 'partial-download', 'partial-original']) {
  if (id === 'partial-original') settings.setState({ streamQualityWifi: 'original' });
  localSongs.set(id, partialSong(id));
  await resumePartial(id, 7.25);
  assert.equal(songRequests.has(id), false);
  assert.equal(stageAttempts.some(key => key.includes(`:song:${id}:`)), false);
  currentPl.emit({ duration: 40 }); await settle();
  assert.equal(currentPl.seekTargets.at(-1), 7.25);
}
cachedStreams.delete('partial-cached');
localFiles.delete('partial-download');

// R3: a remote neighbour never blocks selected audio or later work on the native queue.
const slowRow = deferred<void>();
missingLocal.add('slow-neighbour'); remoteWaits.set('slow-neighbour', slowRow.promise);
let selectionReady = false;
const selected = player.playSongs(['local-selected', 'slow-neighbour']).then(() => { selectionReady = true; });
await delay(35);
assert.equal(selectionReady, true, 'current playback must not await unrelated getSong');
await selected; await settle();
assert.equal(state.getState().current?.id, 'local-selected');
await player.playSongs(['second-selection']);
assert.equal(state.getState().current?.id, 'second-selection', 'background reconciliation must not occupy native work queue');
slowRow.resolve(); await settle();
assert.equal(state.getState().current?.id, 'second-selection', 'stale neighbour lookup cannot restore old selection');
missingLocal.delete('slow-neighbour'); remoteWaits.delete('slow-neighbour');

// Concurrent foreground/background row lookups share exactly one remote request.
const sharedRow = deferred<void>();
missingLocal.add('shared-row'); remoteWaits.set('shared-row', sharedRow.promise);
const sharedCache = new SongRowCache();
const reads = [sharedCache.ensure(['shared-row'], { network: true }), sharedCache.ensure(['shared-row'], { network: true })];
await settle(); assert.equal(songRequests.get('shared-row'), 1);
sharedCache.clear(); sharedRow.resolve(); await Promise.all(reads);
assert.equal(sharedCache.has('shared-row'), false, 'account invalidation rejects late shared request');
missingLocal.delete('shared-row'); remoteWaits.delete('shared-row');

// R2-F02: OS Next uses an actual native successor under every transport/preload policy.
for (const mode of ['control', 'preload-off', 'gapless-off', 'cellular', 'paused'] as const) {
  settings.setState({ preloadNext: mode !== 'preload-off', gapless: mode !== 'gapless-off' });
  network.setState({ type: mode === 'cellular' ? 'cellular' : 'wifi', metered: mode === 'cellular' });
  await player.playSongs([`${mode}-current`, `${mode}-next`, `${mode}-third`]); await settle();
  currentPl = playlists.at(-1)!;
  if (mode === 'paused') { player.pause(); await settle(); }
  assert.equal(currentPl.sources.length - currentPl.currentIndex - 1, 1, `${mode}: native successor retained`);
  currentPl.emit(); await settle();
  // Mobile data preloads too: any connection counts.
  assert.equal(currentPl.rillPreloadEnabled, mode === 'control' || mode === 'cellular', `${mode}: native preloading obeys policy`);
  const token = player.reserveIntent();
  assert.equal(currentPl.rillPreloadEnabled, false, 'new intent cancels speculative native work');
  currentPl.next(); currentPl.emit(); await settle();
  assert.equal(state.getState().current?.id, `${mode}-next`, `${mode}: OS Next reaches the JS queue's next occurrence`);
  assert.equal(player.isIntentCurrent(token), false, `${mode}: OS Next invalidates pending selection`);
  assert.equal(currentPl.sources.length - currentPl.currentIndex - 1, 1, `${mode}: successor replenished`);
}
settings.setState({ preloadNext: true, gapless: true });
network.setState({ type: 'wifi', metered: false });

// R2-F04: slow fallback successor staging starts immediately without blocking current playback.
directVerified = false;
const nextStage = deferred<void>();
const fallbackNextKey = `${session.getState().account.id}:song:fallback-next:raw`;
stageWaits.set(fallbackNextKey, nextStage.promise);
await player.playSongs(['fallback-current', 'fallback-next']); await settle();
currentPl = playlists.at(-1)!;
assert.equal(currentPl.playing, true, 'current fallback playback starts while next preparation is pending');
assert.equal(stageAttempts.includes(fallbackNextKey), true, 'next fallback item is being prepared');
assert.equal(currentPl.sources.length - currentPl.currentIndex - 1, 0, 'unvalidated pending file is never passed to native');
nextStage.resolve(); stageWaits.delete(fallbackNextKey); await settle(); await settle();
assert.equal(currentPl.sources.length - currentPl.currentIndex - 1, 1, 'prepared fallback successor is appended');
assert.match((currentPl.sources[currentPl.currentIndex + 1] as { uri: string }).uri, /^file:\/\/\/private-cache/);
currentPl.next(); currentPl.emit(); await settle();
assert.equal(state.getState().current?.id, 'fallback-next', 'OS Next reaches the prepared fallback item');
directVerified = true;
// Explicit in-app Next also invalidates the shared token consumed by asynchronous selectors.
await player.playSongs(['intent-current', 'intent-next']);
const selectionToken = player.reserveIntent();
player.next(); await settle();
assert.equal(player.isIntentCurrent(selectionToken), false);
localFiles.set('local-gapless-current', 'file:///downloads/local-current.flac');
localFiles.set('local-gapless-next', 'file:///downloads/local-next.flac');
settings.setState({ offlineMode: true, preloadNext: false });
await player.playSongs(['local-gapless-current', 'local-gapless-next']); await settle();
currentPl = playlists.at(-1)!;
assert.equal(currentPl.sources.length - currentPl.currentIndex - 1, 1, 'offline downloaded gapless never needs a network preload');
settings.setState({ offlineMode: false, preloadNext: true });

// F02: A->B->A and same-account DB reopen discard a deferred Like completion.
for (const aba of [true, false]) {
  await player.playSongs(['account-like']);
  const pending = deferred<void>(); likeWait = pending.promise;
  const before = persistedLikes.length;
  const operation = player.toggleLikeCurrent(); await settle();
  if (aba) {
    session.setState({ account: account('like-other'), client: makeClient(account('like-other')) }); await player.init();
    session.setState({ account: account('like-origin'), client: makeClient(account('like-origin')) }); await player.init();
  }
  dbGeneration++;
  await player.init();
  assert.equal(state.getState().likePending, false, 'DB reinitialization clears obsolete Like pending state');
  pending.resolve(); await operation;
  assert.equal(persistedLikes.length, before, 'Like cannot update a newer account/DB epoch');
  likeWait = Promise.resolve();
}
// Reset the now-obsolete pending UI state by moving to a new account.
session.setState({ account: account('wave4'), client: makeClient(account('wave4')) }); await player.init();

// W16: a cold stale SQLite document is delivered before a delayed network result.
const staleDoc = { synced: false, lang: 'en', kind: 'main' as const, offsetMs: 0, lines: [{ text: 'cached immediately' }] };
cachedLyrics.set('cold-cached-lyrics', { fetchedAt: Date.now() - 3_600_000, payload: { v: 1, docs: [staleDoc] } });
const freshLyrics = deferred<import('../../api/types').StructuredLyrics[]>(); lyricsWait = freshLyrics.promise;
let cachedPublished = false;
const refresh = loadLyrics('cold-cached-lyrics', { onCached: result => {
  cachedPublished = true; assert.equal(result.docs[0].lines[0].text, 'cached immediately'); assert.equal(result.stale, true);
} });
await settle(); assert.equal(cachedPublished, true);
freshLyrics.resolve([{ lang: 'en', synced: false, line: [{ value: 'fresh result' }] }]);
assert.equal((await refresh).docs[0].lines[0].text, 'fresh result'); lyricsWait = null;

// A request started before cache invalidation must not restore its result to memory.
const oldLyrics = deferred<import('../../api/types').StructuredLyrics[]>(); lyricsWait = oldLyrics.promise;
const invalidatedLyrics = loadLyrics('cleared-during-fetch');
await settle(); invalidateLyricsMemory();
oldLyrics.resolve([{ lang: 'en', synced: false, line: [{ value: 'obsolete cached result' }] }]);
await assert.rejects(invalidatedLyrics, { name: 'AbortError' });
assert.equal(peekLyrics('cleared-during-fetch'), null); lyricsWait = null;

// W21 and W15: history restoration is explicit, paused, and Stop releases sources while retaining the queue.
await player.playSongs(['historical-one', 'historical-one'], 1, { kind: 'playlist', title: 'Earlier queue' });
await player.seekTo(18);
await player.playSongs(['replacement']);
const snapshot = state.getState().recentSessions.find(s => s.title === 'Earlier queue');
assert(snapshot);
await player.init(); assert.equal(state.getState().current?.id, 'replacement', 'init never resumes history');
await player.resumeQueueSession(snapshot.id);
assert.equal(state.getState().queue.length, 2); assert.equal(state.getState().index, 1);
assert.equal(progress.getState().positionSec, 18); assert.equal(state.getState().playIntent, false);
player.play(); await settle(); player.setSleepTimer(15); assert.notEqual(state.getState().sleepTimer.endsAt, null);
player.stop();
assert.equal(state.getState().queue.length, 2); assert.equal(state.getState().playIntent, false);
assert.equal(progress.getState().positionSec, 0); assert.equal(state.getState().sleepTimer.endsAt, null);

// W24: server provenance survives the controller's autoplay mapping.
similar = async () => [song('provenance-server')];
settings.setState({ autoplaySimilar: true });
await player.playSongs(['provenance-seed']); await settle(); await settle();
assert.equal(state.getState().autoplayItems[0]?.provenance, 'server-similar');
assert.equal(state.getState().autoplayItems[0]?.label, 'Suggested by your server');
settings.setState({ autoplaySimilar: false });
const toTrack = (id: string): import('../../mixes/types').MixTrack => ({
  id, title: id, artist: 'Shared artist', albumArtist: 'Shared artist', album: 'Album', albumId: 'a', artistId: 'a',
  year: 2000, genres: ['Rock'], duration: 100, starred: false, playCount: 0, playedAt: null, rating: 0, explicit: false,
});
catalogRows = ['library-provenance-seed', 'library-provenance-fill', 'catalog-server'].map(toTrack);
for (const notify of [...tableListeners]) notify();
similar = async () => [song('catalog-server')];
await player.playSongs(['library-provenance-seed']);
settings.setState({ autoplaySimilar: true }); await settle(); await settle();
assert.equal(state.getState().autoplayItems.find(it => it.songId === 'library-provenance-fill')?.provenance, 'library-similar');
assert.equal(state.getState().autoplayItems.find(it => it.songId === 'library-provenance-fill')?.label, 'From your library');
settings.setState({ autoplaySimilar: false });

// A slow recommendation provider must not hold up a playable local radio queue.
phase = 'radio uses local matches while server is pending';
const slowRadio = deferred<Song[]>();
let radioSignal: AbortSignal | undefined;
similar = (_id, signal) => {
  radioSignal = signal;
  return slowRadio.promise;
};
await Promise.race([
  player.startRadio({ songId: 'library-provenance-seed' }),
  delay(1_200).then(() => { throw new Error('Local radio waited for the stalled server'); }),
]);
assert.equal(state.getState().current?.id, 'library-provenance-seed');
await settle();
assert(state.getState().queue.some(it => it.songId === 'library-provenance-fill'));
assert.equal(radioSignal?.aborted, true);
slowRadio.resolve([song('late-radio-result')]);
await settle();
assert(!state.getState().queue.some(it => it.songId === 'late-radio-result'));

// The seed becomes playable before remote recommendations, and filling keeps the same occurrence.
phase = 'radio plays first and appends from the server';
const serverOnlyRadio = deferred<Song[]>();
similar = () => serverOnlyRadio.promise;
await player.startRadio({ songId: 'unindexed-seed' });
const radioOccurrence = state.getState().queue[0]?.occurrenceId;
assert.deepEqual(state.getState().queue.map(it => it.songId), ['unindexed-seed']);
assert.equal(playlists.at(-1)?.playing, true);
player.pause();
serverOnlyRadio.resolve([song('catalog-server')]);
await settle();
assert.deepEqual(state.getState().queue.map(it => it.songId), ['unindexed-seed', 'catalog-server']);
assert.equal(state.getState().queue[0]?.occurrenceId, radioOccurrence);
assert.equal(state.getState().playIntent, false, 'filling radio must leave a paused seed paused');

phase = 'clearing upcoming cancels an unfinished radio fill';
const clearedRadio = deferred<Song[]>();
similar = () => clearedRadio.promise;
await player.startRadio({ songId: 'clear-radio-seed' });
player.clearUpcoming();
clearedRadio.resolve([song('catalog-server')]);
await settle();
assert.deepEqual(state.getState().queue.map(it => it.songId), ['clear-radio-seed']);

// A server response already available at local selection time keeps its place at the head.
phase = 'radio uses ready server results';
similar = async () => [song('catalog-server')];
await player.startRadio({ albumId: 'a' });
assert.equal(state.getState().current?.id, 'library-provenance-seed');
await settle();
assert.equal(state.getState().queue[1]?.songId, 'catalog-server');

// Android Auto prepareFromMediaId must load metadata without starting audio.
const beforePrepare = playlists.at(-1)!.playCalls;
await player.playSongs(['car-selection'], 0, { kind: 'library', title: 'Songs' }, { startPaused: true });
assert.equal(state.getState().playIntent, false);
assert.equal(playlists.at(-1)!.playCalls, beforePrepare);
assert.equal(playlists.at(-1)!.metadata?.title, 'car-selection');
player.play();
assert.equal(playlists.at(-1)!.playCalls, beforePrepare + 1);

// W07: use the real ten-second debounce, not a direct call to the save method.
settings.setState({ syncPlayQueue: true });
await player.playSongs(['position-duplicate', 'position-duplicate'], 1);
background(); await settle();
const beforeSeekSave = queueSaves.length;
await player.seekTo(21); await player.seekTo(24);
phase = 'wave4 seek debounce'; await delay(10_150);
assert.equal(queueSaves.length, beforeSeekSave + 1);
assert.equal(queueSaves.at(-1)?.positionMs, 24_000); assert.equal(queueSaves.at(-1)?.index, 1);
assert.deepEqual(queueSaves.at(-1)?.ids, ['position-duplicate', 'position-duplicate']);
const tickNow = Date.now; Date.now = () => tickNow() + 31_000;
currentPl = playlists.at(-1)!; currentPl.emit({ currentTime: 51 });
Date.now = tickNow;
phase = 'wave4 periodic position debounce'; await delay(10_150);
assert.equal(queueSaves.at(-1)?.positionMs, 51_000);
// Car connectivity: a dropped connection keeps buffered audio; a failed load then waits and resumes on reconnect.
phase = 'connection drop keeps buffered audio';
await player.playSongs(['tunnel-song', 'tunnel-next']); await settle();
currentPl = playlists.at(-1)!;
currentPl.emit({ playing: true, currentTime: 40 });
network.setState({ online: false, type: 'none', metered: false }); await settle();
assert.equal(currentPl.playing, true, 'a dropped connection keeps the buffered stream playing');
assert.equal(currentPl.sources.length > 0, true, 'a dropped connection keeps the native item');
assert.equal(state.getState().playIntent, true);
phase = 'load failure without a connection waits';
currentPl.emit({ error: { message: 'Source error' } }); await settle();
assert.equal(state.getState().playIntent, true, 'a load failure without a connection keeps the play intent');
assert.equal(state.getState().error, null);
assert.match(state.getState().mediaNotice ?? '', /Connection lost/);
assert.equal(state.getState().current?.id, 'tunnel-song');
phase = 'reconnect resumes';
network.setState({ online: true, type: 'cellular', metered: true });
await delay(50); await settle();
const resumed = playlists.at(-1)!;
assert.equal(state.getState().current?.id, 'tunnel-song');
assert.match((resumed.sources[resumed.currentIndex] as { uri: string }).uri, /^http:/, 'reconnecting streams again instead of staging a private file');
assert.equal(progress.getState().positionSec, 40, 'reconnecting resumes at the saved position');
resumed.emit({ isLoaded: true }); await settle();
assert.deepEqual(resumed.seekTargets.slice(-1), [40]);
resumed.emit({ playing: true, currentTime: 41 }); await settle();
assert.equal(state.getState().mediaNotice, null, 'audible playback clears the connection notice');
player.pause();
network.setState({ online: true, type: 'wifi', metered: false });
assert.ok(carNotices.some(n => !n.fatal && /Waiting/.test(n.message)), 'the car hears that playback is waiting');
assert.deepEqual(carNotices.at(-1), { message: '', fatal: false }, 'recovery clears the car notice');

phase = 'prefetch upcoming streams';
await player.playSongs(['pf-a', 'pf-b', 'pf-c', 'pf-d', 'pf-e']); await settle();
currentPl = playlists.at(-1)!;
currentPl.emit({ playing: true, currentTime: 1 }); await settle();
currentPl.emit({ playing: true, currentTime: 2 }); await settle();
assert.deepEqual(prefetches.at(-1)?.map(u => new URL(u).searchParams.get('id')), ['pf-b', 'pf-c', 'pf-d'], 'the next three streams prefetch');
const prefetchCount = prefetches.length;
currentPl.emit({ playing: true, currentTime: 3 }); await settle();
assert.equal(prefetches.length, prefetchCount, 'an unchanged prefetch list is not resent');
const upcoming = prefetches.at(-1)!;
player.pause();
assert.deepEqual(prefetches.at(-1), [], 'pause cancels the native cache worker without waiting for another status');
currentPl.emit({ playing: false }); await settle();
assert.equal(prefetches.length, prefetchCount + 1, 'a paused status does not cancel twice');
player.play();
currentPl.emit({ playing: true, currentTime: 4 }); await settle();
assert.deepEqual(prefetches.at(-1), upcoming, 'resume can prefetch the same URLs again');
settings.setState({ gapless: false });
const beforeProgress = prefetches.length;
currentPl.emit({ playing: true, currentTime: 5 }); await settle();
currentPl.emit({ playing: true, currentTime: 6 }); await settle();
assert.deepEqual(prefetches.at(-1), upcoming, 'full-track caching is independent of gapless playback');
assert.equal(prefetches.length, beforeProgress, 'gapless off does not restart full-track prefetch on each tick');
settings.setState({ gapless: true });
currentPl.emit({ playing: false, isBuffering: true }); await settle();
assert.deepEqual(prefetches.at(-1), [], 'active playback takes priority over speculative downloads');
currentPl.emit({ playing: true, isBuffering: false }); await settle();
assert.deepEqual(prefetches.at(-1), upcoming);
const refreshed = account(session.getState().account.id);
session.setState({ account: refreshed, client: makeClient(refreshed) });
assert.deepEqual(prefetches.at(-1), [], 'a new session invalidates outstanding requests even for the same account');
currentPl.emit({ playing: true, currentTime: 6 }); await settle();
assert.deepEqual(prefetches.at(-1), upcoming);
player.setSleepTimer('endOfTrack');
assert.deepEqual(prefetches.at(-1), [], 'end-of-track sleep has no upcoming streams to fetch');
player.setSleepTimer(null);
currentPl.emit({ playing: true, currentTime: 7 }); await settle();
assert.deepEqual(prefetches.at(-1), upcoming);
player.stop();
assert.deepEqual(prefetches.at(-1), [], 'unloading the player cancels even when there are no more statuses');
player.play(); await settle();
currentPl = playlists.at(-1)!;
currentPl.emit({ playing: true, currentTime: 1 }); await settle();
assert.deepEqual(prefetches.at(-1), upcoming, 'the retained queue can refill after Stop');
const replacement = player.playSongs(['pf-a', 'pf-b', 'pf-c', 'pf-d', 'pf-e']);
assert.deepEqual(prefetches.at(-1), [], 'a replacement invalidates old work before asynchronous loading');
await replacement; await settle();
currentPl = playlists.at(-1)!;
currentPl.emit({ playing: true, currentTime: 2 }); await settle();
assert.deepEqual(prefetches.at(-1), upcoming);
player.clearQueue();
assert.deepEqual(prefetches.at(-1), [], 'clearing the queue cancels native prefetch');
await player.playSongs(['pf-a', 'pf-b', 'pf-c', 'pf-d', 'pf-e']); await settle();
currentPl = playlists.at(-1)!;
currentPl.emit({ playing: true, currentTime: 3 }); await settle();
assert.deepEqual(prefetches.at(-1), upcoming);
network.setState({ online: false, type: 'none', metered: false }); await settle();
assert.deepEqual(prefetches.at(-1), [], 'losing the connection cancels prefetching');

phase = 'offline skip to downloaded or cached';
localFiles.set('pf-c', 'file:///downloads/pf-c.flac');
currentPl.emit({ error: { message: 'Source error' } }); await settle(); await settle();
assert.equal(state.getState().current?.id, 'pf-c', 'offline, a failed stream moves on to the next downloaded song');
assert.equal(state.getState().playIntent, true);
assert.equal(state.getState().queue.length, 5, 'skipped songs stay queued');
localFiles.delete('pf-c');
cachedStreams.add('pf-e');
await player.playSongs(['pf-d', 'pf-e']); await settle(); await settle();
assert.equal(state.getState().current?.id, 'pf-e', 'a fully cached stream plays without a connection');
assert.equal(state.getState().playIntent, true);
cachedStreams.clear();

phase = 'waiting gives up before the foreground grace ends';
await player.playSongs(['lost-a']); await settle(); await settle();
assert.equal(state.getState().playIntent, true, 'no offline alternative: keep waiting');
const waitNow = Date.now; Date.now = () => waitNow() + 9 * 60_000;
await delay(2_100); await settle();
Date.now = waitNow;
assert.equal(state.getState().playIntent, false);
assert.match(state.getState().error ?? '', /Check your connection/);
assert.equal(carNotices.at(-1)?.fatal, true, 'the car shows a lasting error after giving up');
network.setState({ online: true, type: 'wifi', metered: false }); await settle();
settings.setState({ syncPlayQueue: false });
player.clearQueue();
phase = 'shared playback and native media controls';
// Run the real controller and Devices client against an in-memory coordinator.
const phone = 'phone0001', desk = 'desk0002';
const fixture = { ...session.getState().account, baseUrl: 'https://music.invalid' };
session.setState({ account: fixture, client: makeClient(fixture) });
await player.init();
const sharedIds = ['group-a', 'group-b'];
let sharedState: Live = {
  me: phone, owner: phone, outputs: [phone, desk], devices: [], epoch: 1, seq: 1, rev: 1,
  queue: sharedIds.join(','), index: 0, title: sharedIds[0], artist: 'Artist', playId: 'first',
  action: 'share', playing: true, rate: 1, repeat: 'off', at: Date.now(), position: 0, duration: 100_000,
  target: '', move: '', joining: false, start: 0, deadline: 0, problem: '',
};
const deviceOps: string[] = [];
const deviceBodies: URLSearchParams[] = [];
const heldReady = deferred<void>();
const partialConfirmed = deferred<URLSearchParams>();
let rejectDeviceOp = '';
deviceRequest = async (url, init) => {
  if (url.endsWith('/capabilities')) return Response.json({ protocol: 'navidrome-devices', version: 1, origin: fixture.baseUrl, features: ['move'] });
  if (url.endsWith('/session')) return Response.json({ ...sharedState, at: Date.now(), key: 'fixture' });
  const fields = new URLSearchParams(String(init.body));
  const op = fields.get('op')!;
  if (op === 'watch') return new Promise<Response>(() => {});
  deviceBodies.push(fields);
  if (op === 'ready' && fields.get('move') === 'unconfirmed') {
    const oldReply = { ...sharedState, at: Date.now(), start: Date.now() + 100 };
    await heldReady.promise;
    return Response.json(oldReply);
  }
  if (op === 'ready' && fields.get('move') === 'accepted') {
    sharedState = { ...sharedState, outputs: [desk, phone], move: '', target: '', rev: sharedState.rev + 1 };
  }
  if (op === 'ready' && fields.get('move') === 'partial') {
    sharedState = { ...sharedState, start: Date.now() + 10, rev: sharedState.rev + 1 };
  }
  if (op === 'confirm' && fields.get('move') === 'partial') {
    sharedState = { ...sharedState, outputs: [desk, phone], move: '', target: '', rev: sharedState.rev + 1 };
    partialConfirmed.resolve(fields);
  }
  if (op === rejectDeviceOp) return Response.json({ ...sharedState, at: Date.now(), error: 'Device busy' }, { status: 409 });
  if (['pause', 'play', 'leave', 'next', 'previous', 'skip', 'seek'].includes(op)) {
    deviceOps.push(op);
    sharedState = { ...sharedState, seq: sharedState.seq + 1, rev: sharedState.rev + 1, action: op };
    if (op === 'leave') sharedState.outputs = [desk];
    if (op === 'pause') { sharedState.move = ''; sharedState.target = ''; }
    if (op === 'pause' || op === 'play') sharedState.playing = op === 'play';
    if (op === 'seek') sharedState.position = Number(fields.get('position'));
  }
  return Response.json({ ...sharedState, at: Date.now() });
};
await player.playSongs(sharedIds); await settle();
currentPl = playlists.at(-1)!;
currentPl.emit({ playing: true });
player.setDevices(true); await settle();
player.pause();
assert.equal(currentPl.playing, false, 'a grouped leader pauses without waiting for the server');
await settle();
assert.deepEqual(deviceOps, ['pause']);
currentPl.emit({ playing: true });
assert.equal(currentPl.playing, false, 'an unsolicited native resume cannot unpause the group');
player.play();
assert.equal(currentPl.playing, false, 'explicit Play waits for the coordinator');
await settle();
assert.equal(currentPl.playing, true);
currentPl.emit({ playing: false });
assert.equal(state.getState().playIntent, true, 'decoder preparation is not an interruption');
currentPl.emit({ playing: true });
currentPl.listeners.get('playlistStatusUpdate')!(currentPl.status({ playing: false }));
assert.equal(state.getState().playIntent, true, 'a stale stop cannot supersede the current native state');
currentPl.emit({ playing: false, isBuffering: true, isLoaded: false });
assert.equal(state.getState().playIntent, true, 'buffering keeps playback intent');
currentPl.emit({ playing: false, isBuffering: false });
assert.equal(state.getState().playIntent, false, 'a real focus loss within the startup grace period stops the leader');
await settle();
assert.deepEqual(deviceOps, ['pause', 'play', 'pause']);
player.play(); await settle(); currentPl.emit({ playing: true });
currentPl.emit({ playing: false, error: { message: 'Source error' } });
player.play(); await settle(); await settle();
assert.notEqual(playlists.at(-1), currentPl, 'the next coordinated Play retries a broken native decoder');
currentPl = playlists.at(-1)!;
assert.equal(currentPl.playing, true);
assert.equal(state.getState().current?.id, 'group-a');
currentPl.emit({ playing: true, currentTime: 9 });
player.previous(); await settle();
assert.equal(deviceOps.at(-1), 'seek', 'Previous past three seconds seeks the group');
const beforeNavigation = deviceOps.length;
player.next(); await settle();
assert.equal(state.getState().current?.id, 'group-b');
player.previous(); await settle();
assert.equal(state.getState().current?.id, 'group-a');
assert.equal(deviceOps.length, beforeNavigation, 'leader track changes stay in the local queue');
await player.seekTo(1_000); await settle();
assert.equal(sharedState.position, 99_999, 'a group leader seeks to the final valid shared millisecond');
player.setDevices(false);
await player.seekTo(1_000);
assert.equal(progress.getState().positionSec, 99.75, 'standalone playback keeps its local end margin');

async function checkReadOnlyQueue() {
  const before = state.getState();
  const operations = deviceOps.length;
  assert.equal(player.addToQueue(['hidden']), 0);
  assert.equal(player.playNext(['hidden']), 0);
  assert.equal(player.removeAt(1), false);
  player.move(0, 1);
  player.skipTo(1);
  player.setShuffle(!before.shuffle);
  player.cycleRepeat();
  player.setRate(1.5);
  player.setSleepTimer(15);
  player.clearUpcoming();
  player.clearQueue();
  player.stop();
  player.acceptRemoteQueue({ songIds: ['other'], index: 0, positionSec: 0, changedBy: 'Other', changedAt: '' });
  if (before.recentSessions.length) await player.resumeQueueSession(before.recentSessions[0].id);
  await settle();
  const after = state.getState();
  assert.equal(after.queue, before.queue);
  assert.equal(after.index, before.index);
  assert.equal(after.shuffle, before.shuffle);
  assert.equal(after.repeat, before.repeat);
  assert.equal(after.rate, before.rate);
  assert.equal(after.sleepTimer, before.sleepTimer);
  assert.equal(after.playIntent, before.playIntent);
  assert.equal(deviceOps.length, operations, 'a local queue index is never sent to a room');
}

sharedState = { ...sharedState, owner: desk, action: 'share', position: 0, playing: true };
await player.playSongs(sharedIds); await settle();
currentPl = playlists.at(-1)!;
player.setDevices(true); await settle();
await checkReadOnlyQueue();
currentPl.emit({ playing: false });
await delay(720); // Cross a drift check while the decoder waits for the first focus grant.
assert.equal(state.getState().playIntent, true);
assert.ok(!deviceOps.includes('leave'), 'a cold decoder must not be mistaken for an unplugged follower');
currentPl.emit({ playing: true });
currentPl.emit({ playing: false }); await settle();
assert.equal(deviceOps.at(-1), 'leave', 'unplugging on a follower must not pause the other speakers');
currentPl.emit({ playing: true });
assert.equal(currentPl.playing, false, 'focus regain cannot revive a removed phone');
assert.equal(state.getState().playIntent, false);

phase = 'independent queue while controlling another player';
const { canEditQueue, sharedPlayback, useDevices } = await import('../outputs');
const { useUi } = await import('../../state/ui');
const { remoteControl } = await import('../../features/player/deviceUi');
player.setDevices(false);
await player.playSongs(['private-a', 'private-b']); await settle();
assert.equal(player.playNext(['', 'private-c']), 1);
assert.equal(player.addToQueue(['']), 0);
const localVersion = useDevices.getState().outputVersion;
const localQueue = state.getState().queue;
currentPl = playlists.at(-1)!;
// Accumulate enough audible time to qualify for one history entry on replacement.
const phoneClock = Date.now;
const phoneStart = phoneClock() - 31_000;
try {
  for (let second = 0; second <= 31; ++second) {
    Date.now = () => phoneStart + second * 1000;
    currentPl.emit({ playing: true, currentTime: second });
  }
} finally {
  Date.now = phoneClock;
}
sharedState = { ...sharedState, owner: desk, outputs: [desk], playing: true, duration: 32_903, action: 'share' };
player.setDevices(true); await settle();
currentPl.emit({ playing: true, currentTime: 32 });
assert.equal(currentPl.playing, true, 'discovery must not silence independent local playback');
assert.equal(canEditQueue(localVersion), false);
await checkReadOnlyQueue();
const room = sharedPlayback()!.live!;
player.pauseIndependent({ ...room, epoch: room.epoch - 1 });
assert.equal(currentPl.playing, true, 'a stale Pause here must not affect a different player');
const priorCommands = deviceOps.length;
player.pauseIndependent(room);
assert.equal(currentPl.playing, false);
assert.equal(state.getState().queue, localQueue, 'Pause here retains the independent queue');
assert.equal(deviceOps.length, priorCommands, 'Pause here does not pause the room');
await player.startRadio({ songId: 'library-provenance-seed' });
const roomRadio = deviceBodies.findLast(f => f.get('op') === 'replace')?.get('queue')?.split(',');
assert.equal(roomRadio?.[0], 'library-provenance-seed');
assert(roomRadio?.includes('catalog-server'), 'the radio tail belongs in the same room replacement');
assert.equal(state.getState().queue, localQueue, 'radio must not append its recommendations to local playback');
rejectDeviceOp = 'pause';
assert.equal(await remoteControl(sharedPlayback(), room, 'toggle'), false);
assert.match(useUi.getState().toast?.message ?? '', /Pause not confirmed/);
assert.equal(useUi.getState().toast?.kind, 'error');
rejectDeviceOp = 'seek';
await player.seekTo(50);
assert.match(useUi.getState().toast?.message ?? '', /Seek not confirmed/);
assert.equal(deviceBodies.findLast(f => f.get('op') === 'seek')?.get('position'), '32902');
rejectDeviceOp = '';
sharedState = { ...sharedState, index: 1, playId: 'last', repeat: 'off', rev: sharedState.rev + 1 };
await sharedPlayback()!.command('read');
player.next(); await settle();
assert.equal(deviceOps.length, priorCommands, 'no Next at the end of a remote queue');
const beforeRadio = deviceBodies.filter(f => f.get('op') === 'replace').length;
const delayedRadio = deferred<Song[]>();
similar = () => delayedRadio.promise;
const pendingRemoteRadio = player.startRadio({ songId: 'unknown-remote-seed' });
await settle();
assert.equal(await remoteControl(sharedPlayback(), sharedPlayback()!.live!, 'toggle'), true);
delayedRadio.resolve([song('catalog-server')]);
await pendingRemoteRadio;
assert.equal(deviceBodies.filter(f => f.get('op') === 'replace').length, beforeRadio,
  'a radio request that completes after remote Pause must not restart the room');
player.setDevices(false);
assert.equal(canEditQueue(localVersion), false, 'a gesture started before the switch remains invalid after returning');
assert.equal(canEditQueue(), true);

phase = 'pause while the receiving phone waits for a slow song';
const heldSong = deferred<void>();
missingLocal.add('held-receiver');
remoteWaits.set('held-receiver', heldSong.promise);
sharedState = { ...sharedState, action: 'move', move: 'pending', target: phone, queue: 'held-receiver', index: 0,
  playing: true, playId: 'incoming', rev: sharedState.rev + 1 };
player.setDevices(true); await settle(); await settle();
assert.equal(songRequests.get('held-receiver'), 1);
const playCalls = currentPl.playCalls;
player.pause(); await settle();
heldSong.resolve(); await settle(); await settle();
assert.equal(currentPl.playCalls, playCalls, 'late receiver metadata must not restart a paused phone');
assert.equal(state.getState().queue, localQueue, 'cancelled receiver leaves the independent queue untouched');
assert.equal(deviceBodies.some(f => f.get('op') === 'ready' && f.get('move') === 'pending'), false);
missingLocal.delete('held-receiver');
remoteWaits.delete('held-receiver');
player.setDevices(false);

phase = 'pause while the receiving phone prepares the audio file';
const heldAudio = deferred<void>();
directVerified = false;
stageWait = heldAudio.promise;
sharedState = { ...sharedState, action: 'move', move: 'preparing', target: phone, queue: 'held-audio', index: 0,
  playing: true, playId: 'incoming-audio', rev: sharedState.rev + 1 };
player.setDevices(true); await settle(); await settle();
assert.equal(stageAttempts.some(key => key.includes(':song:held-audio:')), true);
assert.equal(state.getState().queue, localQueue, 'the original queue remains selected while staging incoming audio');
player.pause(); await settle();
stageWait = null; heldAudio.resolve(); await settle(); await settle();
assert.equal(currentPl.playCalls, playCalls);
assert.equal(state.getState().queue, localQueue);
assert.equal(deviceBodies.some(f => f.get('op') === 'ready' && f.get('move') === 'preparing'), false);
directVerified = true;
player.setDevices(false);

phase = 'pause after receiver preparation while the server is still confirming the move';
const { parsePlayback, playbackStorageKey } = await import('../persist');
const storedSong = () => parsePlayback(storage.get(playbackStorageKey(fixture.id)) ?? null, fixture.id)?.model.items[0]?.songId;
await player.seekTo(17.25);
player.setRate(1.25);
player.cycleRepeat();
const phoneRepeat = state.getState().repeat;
sharedState = { ...sharedState, action: 'move', move: 'unconfirmed', target: phone, queue: 'prepared-track', index: 0,
  position: 0, playing: true, playId: 'prepared', rev: sharedState.rev + 1 };
player.setDevices(true); await settle(); await settle();
assert.equal(deviceBodies.some(f => f.get('op') === 'ready' && f.get('move') === 'unconfirmed'), true);
assert.equal(state.getState().queue[0].songId, 'prepared-track');
assert.equal(storedSong(), 'private-a', 'the unconfirmed track cannot overwrite the saved phone queue');
player.pause(); await settle();
heldReady.resolve(); await settle(); await settle();
assert.equal(state.getState().queue, localQueue, 'a cancelled move restores the phone queue even after the native track is ready');
assert.equal(storedSong(), 'private-a', 'the cancelled track must not become the phone resume item');
assert.equal(recordedListens.includes('private-a'), false, 'cancel must not finalize an independent listen');
assert.equal(state.getState().recentSessions.some(s => s.id === localQueue[0].occurrenceId), false);
assert.equal(state.getState().playIntent, false);
assert.equal(state.getState().rate, 1.25);
assert.equal(state.getState().repeat, phoneRepeat);
assert.equal(progress.getState().positionSec, 17.25);
assert.equal(currentPl.playCalls, playCalls);
player.setDevices(false);

phase = 'a confirmed move keeps the received queue';
sharedState = { ...sharedState, action: 'move', move: 'accepted', target: phone, queue: 'accepted-track', playing: false,
  playId: 'accepted-track', rev: sharedState.rev + 1 };
player.setDevices(true); await settle(); await settle();
assert.equal(sharedPlayback()!.live!.outputs.includes(phone), true);
assert.equal(state.getState().queue[0]?.songId, 'accepted-track');
assert.equal(storedSong(), 'accepted-track');
assert.equal(recordedListens.filter(id => id === 'private-a').length, 1, 'one history entry after confirmed handoff');
assert.equal(state.getState().recentSessions.some(s => s.id === localQueue[0].occurrenceId), true);
player.setDevices(false);
assert.equal(state.getState().queue[0]?.songId, 'accepted-track', 'disconnect does not roll back a confirmed transfer');

phase = 'a paused receiver must seek before confirming an unknown Opus rendition';
settings.setState({ streamQualityWifi: 'opus128' });
localSongs.set('partial-shared', partialSong('partial-shared'));
remoteSongs.set('partial-shared', { ...partialSong('partial-shared'), suffix: '  ' });
sharedState = { ...sharedState, outputs: [desk], action: 'move', move: 'partial', target: phone, queue: 'partial-shared',
  playId: 'partial-shared', position: 13_000, duration: 40_000, playing: false, rev: sharedState.rev + 1 };
currentPl.currentTime = 0;
player.setDevices(true); await settle(); await settle();
assert.equal(songRequests.get('partial-shared'), 1, 'preflight and rebuild share the active metadata lookup');
assert.equal(stageAttempts.filter(key => key.endsWith(':song:partial-shared:opus:128')).length, 1);
assert.match(selectedUri(), /^file:/);
assert.equal(deviceBodies.some(f => f.get('op') === 'ready' && f.get('move') === 'partial'), false);
currentPl.emit({ duration: 40 });
assert.equal(currentPl.seekTargets.at(-1), 13);
assert.equal(state.getState().durationSec, 40, 'a whole file must not acquire 13 seconds of extra duration');
await sharedPlayback()!.share();
const waitingHead = deviceBodies.findLast(f => f.get('op') === 'share');
assert.equal(waitingHead?.get('position'), '0', 'a dispatched seek is not yet an observed playhead');
assert.equal(waitingHead?.get('duration'), '40000');
currentPl.currentTime = 13;
const confirmation = await Promise.race([partialConfirmed.promise, delay(1_000)]);
assert.ok(confirmation instanceof URLSearchParams);
assert.equal(confirmation.get('position'), '13000');
assert.equal(confirmation.get('playing'), '0');
await settle();
assert.equal(sharedPlayback()!.live!.outputs.includes(phone), true);
player.setDevices(false);
currentPl.currentTime = 0;
settings.setState({ streamQualityWifi: 'original' });

// Media3 sends explicit requests via the same headless task, even if the
// phone has no local queue. Never fall back to a generic library selection.
player.clearQueue();
sharedState = { ...sharedState, outputs: [desk], queue: sharedIds.join(','), index: 0, playId: 'first', action: 'share', move: '', target: '' };
player.setDevices(true); await settle();
const results: number[] = [];
const carResumeItems: [string, number][] = [];
mock.module('expo', () => ({ requireNativeModule: () => ({
  isAutoRequestPending: () => true, invalidateAutoLibrary() {}, setAutoPlaybackModes() {},
  finishAutoRequest: (_id: string, _items: string, code: number) => results.push(code),
}) }));
mock.module('../../auto/catalog', () => ({
  onMissingCarArtwork() {}, resolvePlayback: async () => null,
  browse() {}, getItem() {}, isGenericVoice() {}, queueTarget: () => 1, resumeMediaId() {}, search() {},
  resumeItem: (_account: string, id: string, seconds: number) => { carResumeItems.push([id, seconds]); return { id }; },
}));
const { handleCarRequest } = await import('../../auto/task');
for (const action of ['play', 'pause', 'seek', 'next', 'previous', 'stop'] as const) {
  await handleCarRequest({ requestId: action, action, value: action === 'seek' ? '8000' : '', offset: 0, limit: 1 });
  await settle();
}
assert.deepEqual(results, [0, 0, 0, 0, 0, 0]);
assert.deepEqual(deviceOps.slice(-6), ['play', 'pause', 'seek', 'next', 'previous', 'pause']);
sharedState = { ...sharedState, index: 1, playId: 'last', rev: sharedState.rev + 1 };
await sharedPlayback()!.command('read');
const beforeUnsupported = deviceOps.length;
for (const action of ['resumeItem', 'select', 'shuffle', 'repeat', 'next'] as const) {
  await handleCarRequest({ requestId: action, action, value: 'stale-phone-row', offset: 0, limit: 1 });
}
assert.deepEqual(carResumeItems, [['group-b', 8]], 'car Resume follows the room selection and cursor');
assert.deepEqual(results.slice(-5), [0, -6, -6, -6, -6]);
assert.equal(deviceOps.length, beforeUnsupported, 'unsupported car commands do not fall back to the phone');
assert.equal(state.getState().queue.length, 0);
assert.equal(currentPl.playing, false);
phase = 'queue actions across a player switch';
const heldAlbum = deferred<string[]>();
mock.module('expo-clipboard', () => ({ setStringAsync: async () => {} }));
mock.module('expo-router', () => ({ router: {} }));
mock.module('../../db/repo/playlists', () => ({ deletePlaylistLocal() {} }));
mock.module('../../db/sync', () => ({ refreshPlaylist() {} }));
mock.module('../../features/actions/likes', () => ({ MSG_OFFLINE_SAVE: '', toggleLike() {} }));
mock.module('../../features/actions/playlistWrites', () => ({ removeFromPlaylist() {} }));
mock.module('../../features/actions/resolve', () => ({
  albumSongIds: () => heldAlbum.promise, artistSongIds() {}, playlistSongIds() {},
}));
const { queueSongs, runSongAction, runCollectionAction } = await import('../../features/actions/runners');
const subject = { id: 'local-selection', title: 'Local', albumId: null, artistId: null, starred: false };
useUi.getState().hideToast();
await runSongAction('playNext', subject, {});
assert.equal(queueSongs([subject.id], false), false);
assert.equal(state.getState().queue.length, 0);
assert.equal(useUi.getState().toast, null, 'a remote-only queue action must not show success');
player.setDevices(false);
const addingAlbum = runCollectionAction('addToQueue', { ...subject, kind: 'album' });
player.setDevices(true); await settle();
player.setDevices(false);
heldAlbum.resolve(['song-from-a-stale-album']); await addingAlbum;
assert.equal(state.getState().queue.length, 0, 'an album resolving after a player switch cannot edit the old queue');
assert.equal(queueSongs([''], true), false);
assert.equal(useUi.getState().toast, null);
assert.equal(queueSongs([subject.id, ''], false), true);
assert.equal(useUi.getState().toast?.message, 'Added to queue');
assert.deepEqual(state.getState().queue.map(it => it.songId), [subject.id]);
assert.equal(queueSongs([subject.id], true), true);
useUi.getState().hideToast();
await runSongAction('removeFromQueue', subject, { queueIndex: 1, queueOccurrenceId: state.getState().queue[0].occurrenceId });
assert.equal(state.getState().queue.length, 2, 'a stale duplicate song cannot remove a different occurrence');
assert.equal(useUi.getState().toast, null);
await runSongAction('removeFromQueue', subject, { queueIndex: 1, queueOccurrenceId: state.getState().queue[1].occurrenceId });
assert.equal(state.getState().queue.length, 1);
assert.equal(useUi.getState().toast?.message, 'Removed from queue');
console.log('F01 F04 F05 F12 F13 runtime regressions passed');
clearTimeout(watchdog);
console.log('runtime regressions passed');
// Singleton persistence/retry timers are intentional in the app, but must not keep this harness alive.
process.exit(0);
