import assert from 'node:assert/strict';
import { mock } from 'bun:test';

const bodies = new Map<string, Uint8Array>();
const tasks: Transfer[] = [];
const png = Uint8Array.fromBase64('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j/p8AAAAASUVORK5CYII=');
const wav = new Uint8Array(await Bun.file('src/downloads/testing/audio/tone.wav').arrayBuffer());
let holdImages = false;
class Directory {
  uri: string;
  constructor(...parts: (string | { uri: string })[]) { this.uri = parts.map(p => typeof p === 'string' ? p : p.uri).join('/'); }
  get exists() { return true; }
  create() {}
  delete() { for (const path of bodies.keys()) if (path.startsWith(`${this.uri}/`)) bodies.delete(path); }
  list(): (Directory | File)[] {
    const items = new Map<string, Directory | File>();
    for (const path of bodies.keys()) {
      if (!path.startsWith(`${this.uri}/`)) continue;
      const relative = path.slice(this.uri.length + 1);
      const first = relative.split('/')[0];
      items.set(first, relative.includes('/') ? new Directory(this, first) : new File(this, first));
    }
    return [...items.values()];
  }
}
class File {
  uri: string;
  constructor(...parts: (string | { uri: string })[]) { this.uri = parts.map(p => typeof p === 'string' ? p : p.uri).join('/'); }
  get exists() { return bodies.has(this.uri); }
  get name() { return this.uri.split('/').at(-1)!; }
  async move(to: File) { bodies.set(to.uri, bodies.get(this.uri)!); bodies.delete(this.uri); this.uri = to.uri; }
}
class Transfer {
  expectedBytes: number;
  contentType: string;
  cancelled = false;
  finish: (() => void) | null = null;
  constructor(readonly url: string, readonly file: File) {
    this.expectedBytes = url.includes('image') ? png.length : wav.length;
    this.contentType = url.includes('image') ? 'image/png' : 'audio/wav';
    tasks.push(this);
  }
  async downloadAsync() {
    if (holdImages && this.url.includes('image')) await new Promise<void>(resolve => { this.finish = resolve; });
    if (this.cancelled) return null;
    bodies.set(this.file.uri, this.url.includes('image') ? png : wav); return this.file;
  }
  cancel() { this.cancelled = true; this.finish?.(); }
  release() {}
}
mock.module('expo-file-system', () => ({ Directory, File, Paths: { cache: 'file:///cache' } }));
mock.module('../../downloads/safeTransfer', () => ({ SafeTransfer: Transfer }));
mock.module('../../downloads/storage', () => ({
  deleteQuietly: (file: File) => bodies.delete(file.uri), fileSize: (file: File) => bodies.get(file.uri)?.length ?? 0,
  readPrefix: async (file: File, count: number) => bodies.get(file.uri)!.slice(0, count), validateAudioFile: async () => true,
}));
mock.module('../../downloads/network', () => ({ isOfflineNow: () => false }));
mock.module('../../state/session', () => ({ getAccount: () => ({ id: 'fixture-a' }) }));
const { cacheMedia, clearMediaImages, peekMedia, retainMedia } = await import('../mediaCache');
const audio = await cacheMedia('playing-audio', 'https://synthetic.invalid/audio', 'audio', 'fixture-a');
const art = await cacheMedia('cover', 'https://synthetic.invalid/image', 'image', 'fixture-a');
assert(audio && art); retainMedia(['playing-audio', 'cover']);
const original = bodies.get(audio);
holdImages = true;
const pending = cacheMedia('pending-cover', 'https://synthetic.invalid/image', 'image', 'fixture-a');
await Bun.sleep(0);
assert(tasks.at(-1)?.finish);
await clearMediaImages();
assert.equal(await pending, undefined);
assert.equal(peekMedia('cover'), undefined);
assert.equal(bodies.has(art), false);
assert.equal(peekMedia('playing-audio'), audio);
assert.deepEqual(bodies.get(audio), original);
assert.equal(tasks.find(task => task.url.includes('audio'))?.cancelled, false);
assert.equal(tasks.at(-1)?.cancelled, true);
assert.equal([...bodies.keys()].filter(path => path.endsWith('.jpg') || path.includes('.jpg.part')).length, 0);
console.log('image-only cleanup passed');
process.exit(0);
