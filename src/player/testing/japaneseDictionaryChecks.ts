// Isolated native-boundary mocks. Exercise the shipped loader against the real pinned dictionary.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { mock } from 'bun:test';

const files = new Map<string, Uint8Array>();
const encoder = new TextEncoder();
const cache = 'file:///test-cache/rill-japanese-kuromoji-0.1.2';
// A corrupted interrupted cache entry must be discarded and fetched again.
files.set(`${cache}/base.dat.gz`, encoder.encode('not a dictionary'));
class Directory {
  uri: string;
  constructor(base: string, child: string) { this.uri = `${base}/${child}`; }
  create() {}
}
class File {
  uri: string;
  constructor(base: Directory, child: string) { this.uri = `${base.uri}/${child}`; }
  get exists() { return files.has(this.uri); }
  async bytes() { return files.get(this.uri)!; }
  delete() { files.delete(this.uri); }
  create() { files.set(this.uri, new Uint8Array()); }
  write(bytes: Uint8Array | string) { files.set(this.uri, typeof bytes === 'string' ? encoder.encode(bytes) : bytes); }
}
mock.module('expo-file-system', () => ({ Directory, File, Paths: { cache: 'file:///test-cache' } }));
mock.module('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'sha256' },
  digest: async (_algorithm: string, bytes: Uint8Array) => new Uint8Array(createHash('sha256').update(bytes).digest()).buffer,
}));
mock.module('react-native', () => ({ Platform: { OS: 'android' } }));
const fetched: string[] = [];
let corruptDownload = false;
mock.module('../../api/transport', () => ({
  guardedFetch: async (url: string) => {
    assert.match(url, /^https:\/\/cdn\.jsdelivr\.net\/npm\/kuromoji@0\.1\.2\/dict\/[a-z_]+\.dat\.gz$/);
    const name = url.slice(url.lastIndexOf('/') + 1);
    fetched.push(name);
    if (corruptDownload) return new Response('tampered dictionary');
    return new Response(await readFile(`${import.meta.dir}/../../../node_modules/kuromoji/dict/${name}`));
  },
}));
const { loadJapaneseTokenizer } = await import('../japaneseDictionary');
const { japaneseReading } = await import('../lyricsReadingTransforms');
const tokenizer = await loadJapaneseTokenizer();
const result = japaneseReading('私は日本語を話します。', text => tokenizer.tokenize(text));
assert.equal(result.tokens.map(t => t.text).join(''), '私は日本語を話します。');
assert.equal(result.tokens.find(t => t.text === '日本語')?.reading, 'にほんご');
assert.match(result.romanized, /watashi wa nihongo o hanashi masu/);
assert.equal(fetched.length, 12);
assert.match(new TextDecoder().decode(files.get(`${cache}/NOTICE.txt`)), /Nara Institute of Science/);
assert.match(new TextDecoder().decode(files.get(`${cache}/LICENSE.txt`)), /Apache License/);
const again = await loadJapaneseTokenizer();
assert.equal(again.tokenize('音楽')[0].reading, 'オンガク');
assert.equal(fetched.length, 12, 'valid cached dictionaries work without the network');
await assert.rejects(loadJapaneseTokenizer(AbortSignal.abort()), { name: 'AbortError' });
assert.equal(fetched.length, 12);
files.delete(`${cache}/base.dat.gz`);
corruptDownload = true;
await assert.rejects(loadJapaneseTokenizer(), /integrity check failed/);
assert.equal(files.has(`${cache}/base.dat.gz`), false, 'unverified data is never cached');
console.log('Japanese dictionary checks passed');
