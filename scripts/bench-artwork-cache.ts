// Host/Bun measurements of production artwork code with explicit native adapters.
// Usage: bun --tsconfig-override tsconfig.json scripts/bench-artwork-cache.ts [source-root]
// The optional root permits matched comparisons with a frozen checkout. No network is used.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { mock } from 'bun:test';
import { create } from 'zustand';

import { detachCurrentDb, setCurrentDb, subscribe } from '../src/db/core';
import { CONNECTION_PRAGMAS, migrate } from '../src/db/schema';
import { createBunDb } from '../src/db/testing/bunSqlite';

const root = resolve(import.meta.dir, '..');
const source = resolve(process.argv[2] ?? root);
const dir = mkdtempSync(join(tmpdir(), 'rill-artwork-bench-'));
const moduleDir = join(dir, 'artwork');
mkdirSync(moduleDir);
const hash = createHash('sha256');
// Only import locations change in this temporary copy, so frozen code uses the same DB/native mocks.
for (const file of readdirSync(join(source, 'src/artwork')).filter(file => file.endsWith('.ts') && !file.endsWith('.test.ts')).sort()) {
  const original = readFileSync(join(source, 'src/artwork', file), 'utf8');
  hash.update(file).update(original);
  const runnable = original.replaceAll("from '@/", `from '${root}/src/`)
    .replaceAll("from 'react-native'", `from '${join(root, 'node_modules/react-native')}'`)
    .replaceAll("from 'expo-crypto'", `from '${join(root, 'node_modules/expo-crypto')}'`)
    .replaceAll("from 'zustand'", `from '${join(root, 'node_modules/zustand')}'`);
  writeFileSync(join(moduleDir, file), runnable);
}
const sourceHash = hash.digest('hex');
const account = { id: 'artwork-benchmark' };
const session = create(() => ({ account }));
let lookups = 0;
let requests = 0;
let savedIds: string[] = [];
mock.module('react-native', () => ({ AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) } }));
mock.module('expo-crypto', () => ({ CryptoDigestAlgorithm: { SHA256: 'SHA-256' }, randomUUID: () => crypto.randomUUID(),
  digest: (algorithm: string, input: BufferSource) => crypto.subtle.digest(algorithm, input) }));
mock.module(join(root, 'src/state/session'), () => ({ useSession: session }));
mock.module(join(root, 'src/db/sync'), () => ({ useSyncStore: create(() => ({ running: false })) }));
mock.module(join(root, 'src/downloads/manager'), () => ({ downloads: {
  artworkIds: () => savedIds, replaceSavedArtwork: async () => { throw new Error('Unexpected cover replacement'); },
  clearArtworkCache: async () => {},
} }));
mock.module(join(moduleDir, 'files'), () => ({
  artworkFile: (id: string, name: string | null) => { lookups++; return name ? `file:///${id}/${name}` : null; },
  writeArtworkFile: async () => { throw new Error('Unexpected file write'); }, removeArtworkFile() {},
  clearArtworkFiles: async () => {}, pruneArtworkFiles: async () => {},
}));
mock.module(join(root, 'src/api/artwork'), () => ({ fetchArtwork: async () => {
  requests++; return { unchanged: true, etag: 'same-etag', lastModified: null };
} }));

const runtime: typeof import('../src/artwork/runtime') = await import(join(moduleDir, 'runtime.ts'));
const repository: typeof import('../src/artwork/repository') & {
  registerArtwork?: (conn: ReturnType<typeof createBunDb>, ids: readonly string[]) => Promise<void>;
} = await import(join(moduleDir, 'repository.ts'));
runtime.holdAutomaticArtwork(true);
const conn = createBunDb(join(dir, 'library.db'));
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const rounded = (value: number) => Math.round(value * 1000) / 1000;

async function seed(ids: string[]) {
  await conn.execAsync('BEGIN');
  try {
    for (const id of ids) await conn.runAsync(`INSERT INTO artwork_cache(cover_art,revision,file_name,digest,etag,used_at)
      VALUES (?, 'same-revision', ?, 'same-digest', 'same-etag', 100)`, [id, `${id}.img`]);
    await conn.execAsync('COMMIT');
  } catch (error) { await conn.execAsync('ROLLBACK'); throw error; }
}

// Current runtimes keep mutable Maps and a version counter; frozen checkouts may still use Records.
type ViewMaps = Pick<ReturnType<typeof runtime.useArtworkStore.getState>, 'revisions' | 'files'>;
function viewMaps(entries: [string, string][], files: [string, string][]): ViewMaps {
  const mapped = runtime.useArtworkStore.getState().revisions instanceof Map;
  return (mapped ? { revisions: new Map(entries), files: new Map(files) }
    : { revisions: Object.fromEntries(entries), files: Object.fromEntries(files) }) as unknown as ViewMaps;
}

async function measure<T>(work: () => Promise<T>) {
  const before = { calls: conn.stats.calls, lookups, requests };
  let notifications = 0;
  let artworkNotifications = 0;
  let metadataInvalidations = 0;
  const offTables = subscribe(['artwork_cache'], () => { metadataInvalidations++; });
  const off = runtime.useArtworkStore.subscribe((state, previous) => {
    notifications++;
    // Frozen checkouts without a version counter signal artwork changes by replacing the maps.
    const now: { version?: number; revisions: unknown; files: unknown } = state;
    const before: typeof now = previous;
    if (now.version !== undefined ? now.version !== before.version : now.revisions !== before.revisions || now.files !== before.files) artworkNotifications++;
  });
  const start = performance.now();
  try {
    const value = await work();
    return { ms: rounded(performance.now() - start), sqlCalls: conn.stats.calls - before.calls,
      fileLookups: lookups - before.lookups, requests: requests - before.requests, notifications, artworkNotifications, metadataInvalidations, value };
  } finally { off(); offTables(); }
}

try {
  await conn.execAsync(CONNECTION_PRAGMAS); await migrate(conn); setCurrentDb(conn, account.id);
  const known = Array.from({ length: 2000 }, (_, i) => `known-${i}`);
  const visible = Array.from({ length: 100 }, (_, i) => `visible-${i}`);
  await seed([...known, ...visible]);
  await runtime.initializeArtwork();
  const revisions = known.map((id): [string, string] => [id, 'same-revision']);
  const files = known.map((id): [string, string] => [id, `file:///${account.id}/${id}.img`]);
  const visibleRuns = [];
  for (let run = 0; run < 7; run++) {
    runtime.useArtworkStore.setState(viewMaps(revisions, files));
    visibleRuns.push(await measure(async () => {
      for (const id of visible) runtime.observeArtwork(account.id, id);
      await runtime.flushObserved();
    }));
  }
  const visibleRepeat = await measure(async () => {
    for (const id of visible) runtime.observeArtwork(account.id, id);
    await runtime.flushObserved();
  });

  await detachCurrentDb();
  await conn.execAsync('DELETE FROM artwork_cache');
  setCurrentDb(conn, account.id);
  savedIds = Array.from({ length: 512 }, (_, i) => `saved-${i}`);
  await seed(savedIds); await runtime.initializeArtwork();
  runtime.useArtworkStore.setState(viewMaps(savedIds.map(id => [id, 'same-revision']),
    savedIds.map(id => [id, `file:///${account.id}/${id}.img`])));
  const warmPasses = [];
  for (let run = 0; run < 3; run++) warmPasses.push(await measure(() => runtime.revalidateArtwork()));

  const ids = Array.from({ length: 20_000 }, (_, i) => `registration-${i}`);
  const register = async () => {
    for (let at = 0; at < ids.length; at += 100) {
      const batch = ids.slice(at, at + 100);
      if (repository.registerArtwork) await repository.registerArtwork(conn, batch);
      else await repository.touchArtwork(conn, batch, 0);
    }
  };
  const coldRegistration = await measure(register);
  const warmRegistration = await measure(register);
  const withoutValue = <T>({ value: _value, ...metrics }: Awaited<ReturnType<typeof measure<T>>>) => metrics;
  console.log(JSON.stringify({ runtime: `Bun ${Bun.version}, host SQLite WAL, native adapters; no phone timing claim`,
    source, sourceHash, visibleWorkingSet: known.length, visibleBatch: visible.length,
    visibleRegistration: { medianMs: rounded(median(visibleRuns.map(value => value.ms))), samples: visibleRuns.map(withoutValue) },
    unchangedVisibleRegistration: withoutValue(visibleRepeat),
    unchangedCoverPass: { covers: savedIds.length, samples: warmPasses.map(withoutValue) },
    savedRegistration: { covers: ids.length, cold: withoutValue(coldRegistration), warm: withoutValue(warmRegistration) } }, null, 2));
} finally {
  await detachCurrentDb(); await conn.closeAsync(); rmSync(dir, { recursive: true, force: true });
}
