// Child-process isolation keeps native-boundary mocks out of the ordinary Bun suite.
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { networkAllowed, updateNetworkPolicy } from '../../api/networkPolicy';

const bytesByUri = new Map<string, Uint8Array>();
let openHandles = 0;
class FakeDirectory {
  uri: string;
  constructor(...parts: (string | FakeDirectory)[]) { this.uri = parts.map(p => typeof p === 'string' ? p : p.uri).join('/'); }
  create() {}
  get exists() { return true; }
  delete() { for (const uri of bytesByUri.keys()) if (uri.startsWith(this.uri)) bytesByUri.delete(uri); }
}
class FakeFile {
  uri: string;
  constructor(...parts: (string | FakeDirectory)[]) { this.uri = parts.map(p => typeof p === 'string' ? p : p.uri).join('/'); }
  get name() { return this.uri.split('/').at(-1)!; }
  get exists() { return bytesByUri.has(this.uri); }
  get size() { return bytesByUri.get(this.uri)?.length ?? 0; }
  create() { bytesByUri.set(this.uri, new Uint8Array()); }
  open() {
    bytesByUri.set(this.uri, new Uint8Array()); openHandles++;
    return { writeBytes: async (chunk: Uint8Array) => {
      const before = bytesByUri.get(this.uri) ?? new Uint8Array();
      const next = new Uint8Array(before.length + chunk.length);
      next.set(before); next.set(chunk, before.length); bytesByUri.set(this.uri, next);
    }, close: () => { openHandles--; } };
  }
  async move(target: FakeFile) { bytesByUri.set(target.uri, bytesByUri.get(this.uri)!); bytesByUri.delete(this.uri); this.uri = target.uri; }
  delete() { bytesByUri.delete(this.uri); }
}
mock.module('expo-file-system', () => ({ Directory: FakeDirectory, File: FakeFile, FileMode: { Truncate: 'wt' }, Paths: { cache: 'file:///private' } }));
mock.module('../storage', () => ({
  deleteQuietly: (file: FakeFile) => file.delete(), fileSize: (file: FakeFile) => file.size,
  readPrefix: async (file: FakeFile, count: number) => bytesByUri.get(file.uri)!.slice(0, count),
  validateAudioFile: async () => true,
}));
mock.module('../network', () => ({ isOfflineNow: () => !networkAllowed() }));
let accountId = 'a';
mock.module('../../state/session', () => ({ getAccount: () => ({ id: accountId }) }));
const { SafeTransfer } = await import('../safeTransfer');
const { cacheMedia, peekMedia, clearMedia, retainMedia } = await import('../../player/mediaCache');
const file = (name: string) => new FakeFile(`file:///private/${name}`) as unknown as import('expo-file-system').File;
const audio = new Uint8Array(4096); audio.set(new TextEncoder().encode('fLaC'));
const image = new Uint8Array(4096); image.set([255, 216, 255]);
let leaks = 0;
let requests = 0;
let imageRequests = 0;
let finishSlow!: () => void;
let slow = false;
const sink = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => { leaks++; return new Response(audio); } });
const origin = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: req => {
  requests++;
  if (new URL(req.url).pathname === '/redirect') return new Response(null, { status: 307, headers: { Location: sink.url.toString() } });
  if (slow) return new Response(new ReadableStream({ start(controller) {
    controller.enqueue(audio.slice(0, 100));
    finishSlow = () => { try { controller.enqueue(audio.slice(100)); controller.close(); } catch {} };
  } }), { headers: { 'content-type': 'audio/flac', 'content-length': String(audio.length) } });
  const isImage = new URL(req.url).pathname === '/image';
  if (isImage) imageRequests++;
  return new Response(isImage ? image : audio, { headers: { 'content-type': isImage ? 'image/jpeg' : 'audio/flac', 'content-length': String(audio.length) } });
} });
const url = (path: string) => new URL(path, origin.url).toString();
const tick = () => new Promise(r => setTimeout(r, 10));
try {
  const valid = new SafeTransfer(url('/audio'), file('valid.part'));
  assert.equal((await valid.downloadAsync())?.size, audio.length);
  assert.equal(valid.contentType, 'audio/flac');
  assert.equal(valid.expectedBytes, audio.length);
  assert.equal(openHandles, 0);
  valid.release();

  const redirect = new SafeTransfer(url('/redirect'), file('redirect.part'));
  await assert.rejects(redirect.downloadAsync(), { name: 'RedirectError' });
  assert.equal(leaks, 0);
  assert.equal(openHandles, 0);

  slow = true;
  const paused = new SafeTransfer(url('/slow'), file('paused.part'));
  const work = paused.downloadAsync();
  while (!finishSlow) await tick();
  await tick(); paused.pause();
  assert.equal(await work, null);
  assert.equal(paused.state, 'paused');
  assert.equal(openHandles, 0);
  finishSlow(); slow = false;
  assert.equal((await paused.resumeAsync())?.size, audio.length);

  const coverKey = 'a:cover:cover-id';
  const local = await cacheMedia(coverKey, url('/image'), 'image', 'a');
  assert.match(local!, /^file:\/\//);
  assert.equal(await cacheMedia(coverKey, url('/image'), 'image', 'a'), local);
  assert.equal(imageRequests, 1, 'cover fetched once');
  assert.equal(peekMedia(coverKey), local);
  retainMedia([coverKey]);
  updateNetworkPolicy({ offlineMode: true });
  const before = requests;
  assert.equal(await cacheMedia('a:new', url('/audio'), 'audio', 'a'), undefined);
  assert.equal(requests, before);
  updateNetworkPolicy({ offlineMode: false });

  finishSlow = undefined!; slow = true;
  const stale = cacheMedia('a:stale', url('/slow'), 'audio', 'a');
  while (!finishSlow) await tick();
  accountId = 'b'; clearMedia(); finishSlow();
  assert.equal(await stale, undefined);
  assert.equal(peekMedia('a:stale'), undefined);
  assert.equal(openHandles, 0);

  slow = false;
  const web = await import('../../player/mediaCache.web');
  const webArt = await web.cacheMedia('b:cover:web', url('/image'), 'image', 'b');
  assert.match(webArt!, /^blob:/);
  assert.equal(await web.cacheMedia('b:cover:web', url('/image'), 'image', 'b'), webArt);
  web.clearMedia();
  assert.equal(web.peekMedia('b:cover:web'), undefined);
  console.log('safe transfer and private media regressions passed');
} finally { origin.stop(true); sink.stop(true); }
