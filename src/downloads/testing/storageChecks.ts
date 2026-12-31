// storage.ts against a fake expo-file-system (run in a child process: module mocks are global).
import assert from 'node:assert/strict';
import { mock } from 'bun:test';

const files = new Map<string, number>();
let listings = 0;
let sizeWalks = 0;
const join = (parts: (string | { uri: string })[]) => parts.map((p) => (typeof p === 'string' ? p : p.uri)).join('/');
class FakeFile {
  uri: string;
  constructor(...parts: (string | { uri: string })[]) { this.uri = join(parts); }
  get name() { return this.uri.split('/').at(-1)!; }
  get exists() { return files.has(this.uri); }
  get size() { return files.get(this.uri) ?? 0; }
  delete() { files.delete(this.uri); }
}
class FakeDirectory {
  uri: string;
  constructor(...parts: (string | { uri: string })[]) { this.uri = join(parts); }
  get exists() { return [...files.keys()].some((u) => u.startsWith(`${this.uri}/`)); }
  list() {
    listings++;
    return [...files.keys()].filter((u) => u.startsWith(`${this.uri}/`) && !u.slice(this.uri.length + 1).includes('/')).map((u) => new FakeFile(u));
  }
  get size() {
    sizeWalks++;
    let total = 0;
    for (const [u, n] of files) if (u.startsWith(`${this.uri}/`)) total += n;
    return total;
  }
}
mock.module('expo-file-system', () => ({
  File: FakeFile, Directory: FakeDirectory, FileMode: { ReadOnly: 'r' },
  Paths: { document: 'file:///doc', cache: 'file:///cache', availableDiskSpace: 1000, totalDiskSpace: 5000 },
}));
mock.module('expo-image', () => ({ Image: {} }));
mock.module('react-native', () => ({ Platform: { OS: 'android' } }));
const storage = await import('../storage');

const music = 'file:///doc/beatly/acct/music';
files.set(`${music}/a.flac`, 10);
files.set(`${music}/b.mp3`, 20);
files.set(`${music}/c.flac.part`, 5);
files.set('file:///doc/beatly/acct/art/cov-600.jpg', 7);
files.set('file:///doc/beatly/acct/art/cov2-600.jpg.part', 3);
files.set('file:///cache/rill-artwork/x.jpg', 11);

const found = storage.scanMusicFiles('acct');
assert.deepEqual([...found.keys()].sort(), ['a.flac', 'b.mp3']);
assert.equal(listings, 1, 'the music folder is listed once');
assert.equal(files.has(`${music}/c.flac.part`), false, 'leftover music .part files are deleted in the same listing');
storage.removeArtPartFiles('acct');
assert.equal(files.has('file:///doc/beatly/acct/art/cov2-600.jpg.part'), false);
assert.equal(files.has('file:///doc/beatly/acct/art/cov-600.jpg'), true);

sizeWalks = 0;
const tracked = storage.storageUsage('acct', { musicBytes: 123 });
assert.equal(tracked.musicBytes, 123);
assert.equal(tracked.artBytes, 7);
assert.equal(tracked.imageCacheBytes, 11);
assert.equal(sizeWalks, 2, 'with tracked music bytes only the art and cache folders are walked');
assert.equal(storage.storageUsage('acct').musicBytes, 30, 'without them the music folder is still measured');
console.log('storage regressions passed');
process.exit(0);
