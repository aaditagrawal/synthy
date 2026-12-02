// Matched desktop/Bun measurements, not phone frame/startup claims. An optional frozen
// baseline module allows alternating A/B order in one process with identical file-backed inputs.
import { mkdtempSync, rmSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { detachCurrentDb, setCurrentDb } from '../src/db/core';
import { CONNECTION_PRAGMAS, migrate } from '../src/db/schema';
import { createBunDb } from '../src/db/testing/bunSqlite';
import { loadPersistentIndex } from '../src/features/search/persistentIndex';
import { searchShards } from '../src/features/search/shardedIndex';

const counts = (process.argv[2] ?? '2044,20000').split(',').map(Number);
const rounds = Number(process.argv[3] ?? 7);
if (!counts.every(n => Number.isSafeInteger(n) && n > 0 && n <= 100_000) || !Number.isSafeInteger(rounds) || rounds < 1 || rounds > 30) {
  throw new Error('Usage: bun scripts/bench-search-hillclimb.ts [counts,comma,separated] [rounds<=30]');
}
const baselineRoot = process.env.SEARCH_BASELINE_ROOT;
const dir = mkdtempSync(join(tmpdir(), 'rill-search-hillclimb-'));
let baselinePath = process.env.SEARCH_BASELINE_PATH;
if (baselineRoot) {
  // Resolve frozen aliases to frozen sources too; otherwise Bun can silently compare the
  // candidate fuzzy engine against itself through the current checkout's tsconfig paths.
  for (const module of ['persistentIndex', 'shardedIndex']) {
    const source = await Bun.file(join(baselineRoot, `src/features/search/${module}.ts`)).text();
    await Bun.write(join(dir, `${module}.ts`), source
      .replaceAll('@/db/core', join(import.meta.dir, '../src/db/core'))
      .replaceAll('@/', `${baselineRoot}/src/`));
  }
  baselinePath = join(dir, 'persistentIndex.ts');
}
const baseline: typeof loadPersistentIndex = baselinePath ? (await import(baselinePath)).loadPersistentIndex : loadPersistentIndex;
const fingerprint = async (path: string) => createHash('sha256').update(new Uint8Array(await Bun.file(path).arrayBuffer())).digest('hex');
const sourceHashes = {
  candidateIndex: await fingerprint(join(import.meta.dir, '../src/features/search/persistentIndex.ts')),
  candidateFuzzy: await fingerprint(join(import.meta.dir, '../src/search/fuzzy.ts')),
  baselineIndex: baselineRoot ? await fingerprint(join(baselineRoot, 'src/features/search/persistentIndex.ts')) : baselinePath ? await fingerprint(baselinePath) : null,
  baselineFuzzy: baselineRoot ? await fingerprint(join(baselineRoot, 'src/search/fuzzy.ts')) : baselinePath ? await fingerprint(join(dirname(baselinePath), 'fuzzy.ts')) : null,
};
if (baselineRoot) assert.equal(await fingerprint(join(baselineRoot, 'src/db/core.ts')),
  await fingerprint(join(import.meta.dir, '../src/db/core.ts')), 'The shared database coordinator changed since the baseline snapshot.');
const queries = ['rdhd', 'parnod andrd', 'bjork joga', 'pf', 'teardrp', '不存在'];
const songs = [
  ['Paranoid Android', 'Radiohead', 'OK Computer'], ['Teardrop', 'Massive Attack', 'Mezzanine'],
  ['Jóga', 'Björk', 'Homogenic'], ['Time', 'Pink Floyd', 'Dark Side of the Moon'],
  ['Says', 'Nils Frahm', 'Spaces'], ['Merry Christmas', 'Ryuichi Sakamoto', 'B-2 Unit'],
];
const variants = { baseline, candidate: loadPersistentIndex };
type Variant = keyof typeof variants;
type Metric = { ms: number; calls: number };
type Sample = { count: number; round: number; variant: Variant; cold: Metric; restore: Metric; unchanged: Metric;
  oneEdit: Metric; firstQueriesMs: number; repeatedQueriesMs: number; cacheBytes: number; shards: number; restored: number; rebuiltAfterEdit: number };
const samples: Sample[] = [];
const matching = new Map<string, string>();
const round = (value: number) => Math.round(value * 1000) / 1000;
try {
  for (const count of counts) for (let run = 0; run < rounds; run++) {
    const order: Variant[] = run % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate'];
    for (const variant of order) {
      const conn = createBunDb(join(dir, `${count}-${run}-${variant}.db`));
      try {
        await conn.execAsync(CONNECTION_PRAGMAS); await migrate(conn); setCurrentDb(conn, 'bench');
        await conn.execAsync('BEGIN');
        for (let i = 0; i < count; i++) {
          const [title, artist, album] = songs[i % songs.length];
          await conn.runAsync('INSERT INTO songs(id,title,display_artist,album) VALUES (?,?,?,?)',
            [`s${i}`, `${title} take ${i}`, artist, `${album} volume ${Math.floor(i / 12)}`]);
        }
        await conn.execAsync('COMMIT');
        const measure = async <T>(fn: () => Promise<T>) => {
          const calls = conn.stats.calls, started = performance.now(); const value = await fn();
          return { metric: { ms: round(performance.now() - started), calls: conn.stats.calls - calls }, value };
        };
        const cold = await measure(() => variants[variant](conn));
        const restore = await measure(() => variants[variant](conn));
        const unchanged = await measure(() => variants[variant](conn, restore.value.shards));
        const search = async () => {
          const out = [];
          for (const query of queries) out.push(await searchShards(restore.value.shards, query,
            { kinds: ['song', 'album', 'artist', 'playlist'], limit: 20 }));
          return out;
        };
        let started = performance.now(); const firstHits = await search(); const firstQueriesMs = round(performance.now() - started);
        const key = `${count}:${run}`, signature = JSON.stringify(firstHits);
        if (matching.has(key)) assert.equal(signature, matching.get(key), 'ranked hits differ between baseline and candidate');
        else matching.set(key, signature);
        started = performance.now(); for (let i = 0; i < 20; i++) await search();
        const repeatedQueriesMs = round((performance.now() - started) / 20);
        await conn.runAsync("UPDATE songs SET title='Changed title' WHERE id='s3'");
        const edit = await measure(() => variants[variant](conn, restore.value.shards));
        assert.equal(restore.value.stats.documentsRead, 0); assert.equal(restore.value.stats.rebuilt, 0);
        assert.equal(edit.value.stats.rebuilt, 1);
        assert.equal(unchanged.value.stats.reused, restore.value.shards.length);
        const bytes = await conn.getFirstAsync<{ bytes: number }>('SELECT SUM(length(payload) + length(vectors)) AS bytes FROM search_shards');
        samples.push({ count, round: run, variant, cold: cold.metric, restore: restore.metric, unchanged: unchanged.metric,
          oneEdit: edit.metric, firstQueriesMs, repeatedQueriesMs, cacheBytes: bytes?.bytes ?? 0,
          shards: cold.value.shards.length, restored: restore.value.stats.restored, rebuiltAfterEdit: edit.value.stats.rebuilt });
      } finally { await detachCurrentDb(); await conn.closeAsync(); }
    }
  }
  const median = (values: number[]) => { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)]; };
  const summary = counts.map(count => ({ count, variants: (['baseline', 'candidate'] as const).map(variant => {
    const s = samples.filter(sample => sample.count === count && sample.variant === variant);
    return { variant, coldMs: median(s.map(v => v.cold.ms)), coldCalls: median(s.map(v => v.cold.calls)),
      restoreMs: median(s.map(v => v.restore.ms)), restoreCalls: median(s.map(v => v.restore.calls)),
      unchangedMs: median(s.map(v => v.unchanged.ms)), unchangedCalls: median(s.map(v => v.unchanged.calls)),
      oneEditMs: median(s.map(v => v.oneEdit.ms)), oneEditCalls: median(s.map(v => v.oneEdit.calls)),
      firstQueriesMs: median(s.map(v => v.firstQueriesMs)), repeatedQueriesMs: median(s.map(v => v.repeatedQueriesMs)),
      cacheBytes: median(s.map(v => v.cacheBytes)) };
  }) }));
  console.log(JSON.stringify({ runtime: `Bun ${Bun.version}; desktop SQLite WAL`, rounds,
    baselineRoot: baselineRoot ?? null, baselinePath: baselinePath ?? 'same implementation, noise control', sourceHashes, queries, summary, samples }, null, 2));
} finally { rmSync(dir, { recursive: true, force: true }); }
