// Home data CPU workload only. Bun timings are not native startup or frame timings.
// bun scripts/bench-startup.ts --baseline-root=/tmp/frozen-checkout [--out=/tmp/results.json]
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { discoverShelves, notPlayedLately } from '../src/mixes/shelves';
import { syntheticHistory, syntheticLibrary } from '../src/mixes/synthetic';
import type { ListenEvent, MixTrack } from '../src/mixes/types';

const arg = (name: string) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const baselineRoot = arg('baseline-root');
const baseline: Pick<typeof import('../src/mixes/shelves'), 'discoverShelves'> = baselineRoot
  ? await import(resolve(baselineRoot, 'src/mixes/shelves.ts'))
  : { discoverShelves };
const candidate: Pick<typeof import('../src/mixes/shelves'), 'notPlayedLately'> = arg('candidate-file')
  ? await import(resolve(arg('candidate-file')!)) : { notPlayedLately };
const now = Date.UTC(2026, 9, 26, 12);
const samples = Math.max(5, Number(arg('samples') ?? 31));
const sizes = (arg('sizes') ?? '2044,10000,20000').split(',').map(Number);
const quantile = (values: number[], fraction: number) => values[Math.min(values.length - 1, Math.floor(values.length * fraction))];

function measurePair(tracks: MixTrack[], history: ListenEvent[]) {
  const before = () => baseline.discoverShelves(tracks, history, now).notLately;
  const after = () => candidate.notPlayedLately(tracks, history, now);
  assert.deepEqual(after(), before(), 'The Home shelf must retain the original ids and ordering');
  assert.deepEqual(discoverShelves(tracks, history, now), baseline.discoverShelves(tracks, history, now), 'Other Discover outputs must be unchanged');
  for (let i = 0; i < 5; i++) { before(); after(); }
  const baselineMs: number[] = [], candidateMs: number[] = [];
  for (let i = 0; i < samples; i++) {
    for (const variant of i % 2 ? ['after', 'before'] : ['before', 'after']) {
      const t0 = performance.now();
      const result = variant === 'before' ? before() : after();
      const elapsed = performance.now() - t0;
      assert(result.length <= 12);
      (variant === 'before' ? baselineMs : candidateMs).push(elapsed);
    }
  }
  baselineMs.sort((a, b) => a - b); candidateMs.sort((a, b) => a - b);
  const beforeMedian = quantile(baselineMs, 0.5), afterMedian = quantile(candidateMs, 0.5);
  return { tracks: tracks.length, history: history.length, samples,
    before: { medianMs: beforeMedian, p95Ms: quantile(baselineMs, 0.95), samplesMs: baselineMs },
    after: { medianMs: afterMedian, p95Ms: quantile(candidateMs, 0.95), samplesMs: candidateMs },
    reductionPercent: (1 - afterMedian / beforeMedian) * 100 };
}

const results = sizes.map(size => {
  const tracks = syntheticLibrary(size, { seed: 81 });
  return measurePair(tracks, syntheticHistory(tracks, 2000, now, { seed: 93, days: 180 }));
});
const report = { measuredAt: new Date().toISOString(), runtime: `Bun ${Bun.version}`, platform: process.platform,
  scope: 'Home Rediscover CPU, identical deterministic tracks/history; not app-launch or phone measurements',
  baselineRoot: baselineRoot ?? 'current full Discover function', results };
if (arg('out')) await Bun.write(arg('out')!, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ...report, results: results.map(({ before, after, ...rest }) => ({ ...rest,
  before: { medianMs: before.medianMs, p95Ms: before.p95Ms }, after: { medianMs: after.medianMs, p95Ms: after.p95Ms } })) }, null, 2));
