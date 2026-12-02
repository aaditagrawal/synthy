// Pinned IPADIC data is downloaded only on the first Japanese reading request. Lyrics never leave
// the device. Keep the compressed dictionaries in the disposable cache, not in the APK or at boot.
import { CryptoDigestAlgorithm, digest } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { gunzipSync } from 'fflate';
import DynamicDictionaries from 'kuromoji/src/dict/DynamicDictionaries';
import Tokenizer from 'kuromoji/src/Tokenizer';
import { Platform } from 'react-native';

import { guardedFetch } from '@/api/transport';
import { JAPANESE_DICTIONARY_NOTICE, KUROMOJI_LICENSE } from './japaneseDictionaryNotice';

const HASHES = {
  base: '0803327762e1c93ca731e4319ab8343340f2806bb84941207782cde9d2d5a8eb',
  check: '193ae0035fff6fe812b58d9ee730e7a7d7ee601d918481ce51075c58114f6cc9',
  tid: 'd43d831cb6fb0f0a411739cd287a6d5e998e121a8daca614df14a81a0dcac586',
  tid_pos: '60dbfc99a6ab993f30c5dab648bec6ad7f9aaefa5c14e1843837d95e509f8895',
  tid_map: '33efd5ffd87a70f669add093fa39dee44341d58f940844ef107c8fd98bb795b2',
  cc: '02b7631be0d4de3a1a75cd9f9cc51536e4f94c9e6b389b813e06ba0f6e7de765',
  unk: 'f7f991cdeb9bfd3e9c0e4577cc50ee0815a11c508cccd444a9d3ab3c81521100',
  unk_pos: '5b183a29f281acc7e0542beca47b83f7985047c0a2d27e78a66f32276be5ad11',
  unk_map: '6df12460e5477230bb6fd9641def918b699fc0a8868016b6c9f794488630509b',
  unk_char: '9a8e86fd9aff32d323fbb59f5a7006f05927a11f8173c90712cc56293aeb3225',
  unk_compat: '50f60aa29bc2e86c2903ab8c825bb6fa604d2b294d96941c1d3924259791899d',
  unk_invoke: '6b210889548457c3006913afd12c8b525562255f2709e404604be9614a25e94c',
} as const;
type Name = keyof typeof HASHES;
const pause = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const checkAbort = (signal?: AbortSignal) => { if (signal?.aborted) { const error = new Error('Reading cancelled.'); error.name = 'AbortError'; throw error; } };

async function verified(bytes: Uint8Array, name: Name): Promise<boolean> {
  const hash = await digest(CryptoDigestAlgorithm.SHA256, new Uint8Array(bytes));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('') === HASHES[name];
}

async function dictionaryBytes(name: Name, signal?: AbortSignal): Promise<ArrayBuffer> {
  checkAbort(signal);
  const folder = Platform.OS === 'web' ? null : new Directory(Paths.cache, 'rill-japanese-kuromoji-0.1.2');
  folder?.create({ intermediates: true, idempotent: true });
  if (folder) {
    for (const [name, contents] of [['NOTICE.txt', JAPANESE_DICTIONARY_NOTICE], ['LICENSE.txt', KUROMOJI_LICENSE]]) {
      const notice = new File(folder, name);
      if (!notice.exists) { notice.create(); notice.write(contents); }
    }
  }
  const file = folder ? new File(folder, `${name}.dat.gz`) : null;
  let bytes = file?.exists ? await file.bytes() : null;
  if (bytes && !await verified(bytes, name)) { file?.delete(); bytes = null; }
  if (!bytes) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort);
    if (signal?.aborted) abort();
    const timer = setTimeout(abort, 45_000);
    try {
      const response = await guardedFetch(`https://cdn.jsdelivr.net/npm/kuromoji@0.1.2/dict/${name}.dat.gz`, { signal: controller.signal });
      if (!response.ok) throw new Error('Could not download the Japanese reading dictionary.');
      const reader = response.body?.getReader();
      if (!reader) throw new Error('Dictionary download is unavailable.');
      const chunks: Uint8Array[] = []; let size = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          size += chunk.value.length;
          if (size > 8 * 1024 * 1024) throw new Error('Dictionary download is too large.');
          chunks.push(chunk.value);
        }
      } finally { await reader.cancel().catch(() => undefined); }
      bytes = new Uint8Array(size); let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      if (!await verified(bytes, name)) throw new Error('Japanese dictionary integrity check failed.');
      checkAbort(signal);
      file?.create({ overwrite: true });
      if (file) await file.write(bytes);
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
  }
  checkAbort(signal);
  await pause();
  // fflate returns an exact-length Uint8Array here; copy to guarantee an aligned, private buffer.
  return new Uint8Array(gunzipSync(bytes)).buffer;
}

/** The caller owns the tokenizer. Releasing the sheet also releases the large decoded dictionary. */
export async function loadJapaneseTokenizer(signal?: AbortSignal): Promise<Tokenizer> {
  const dict = new DynamicDictionaries();
  const bytes = (name: Name) => dictionaryBytes(name, signal);
  const base = new Int32Array(await bytes('base'));
  dict.loadTrie(base, new Int32Array(await bytes('check')));
  dict.loadTokenInfoDictionaries(new Uint8Array(await bytes('tid')), new Uint8Array(await bytes('tid_pos')), new Uint8Array(await bytes('tid_map')));
  dict.loadConnectionCosts(new Int16Array(await bytes('cc')));
  dict.loadUnknownDictionaries(new Uint8Array(await bytes('unk')), new Uint8Array(await bytes('unk_pos')), new Uint8Array(await bytes('unk_map')),
    new Uint8Array(await bytes('unk_char')), new Uint32Array(await bytes('unk_compat')), new Uint8Array(await bytes('unk_invoke')));
  checkAbort(signal);
  return new Tokenizer(dict);
}
