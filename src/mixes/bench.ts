// Mix engine benchmark (not a test). Run: `bun src/mixes/bench.ts`
// Method: synthetic Zipf-skewed library (src/mixes/synthetic.ts), fixed clock, seeded RNG;
// each case runs `warmup` untimed iterations then `samples` timed ones; reports median and p95 ms.

import { dailyMixtape, mix } from './engine';
import { catalogMap } from './adapters';
import { uniqueProfiles } from './profile';
import { radioFromServer } from './radio';
import { seededRng } from './rng';
import { DiverseWeightedSampler, SimpleDiverseSampler } from './sampler';
import { mixtapeShuffle } from './shuffle';
import { syntheticHistory, syntheticLibrary } from './synthetic';
import type { MixTrack } from './types';
import { measure } from './measure';

const NOW = Date.UTC(2026, 9, 25, 12);

function run(size: number): void {
  console.log(`\n== ${size.toLocaleString('en-US')} tracks, 2,000 history events ==`);
  const lib = syntheticLibrary(size, { seed: 7 });
  const history = syntheticHistory(lib, 2000, NOW, { seed: 8 });
  const fresh = () => lib.map((t) => ({ ...t })); // defeats the per-object profile memo

  measure('profiles cold (uniqueProfiles on fresh objects)', () => uniqueProfiles(fresh()), { samples: 9 });
  const coldLibs: MixTrack[][] = Array.from({ length: 12 }, fresh);
  measure('Discovery 100, cold profiles (first mix after sync)', (i) => mix(coldLibs[i], history, { mode: 'discovery', limit: 100 }, seededRng(i), NOW), { warmup: 3, samples: 9 });
  measure('Discovery 100, warm profiles', (i) => mix(lib, history, { mode: 'discovery', limit: 100 }, seededRng(i), NOW));
  measure('Discovery 80 (quick key), warm', (i) => mix(lib, history, { mode: 'discovery', limit: 80 }, seededRng(i), NOW));
  measure('Similar 100, warm', (i) => mix(lib, history, { mode: 'similar', seedTrackId: lib[i % 50].id, limit: 100 }, seededRng(i), NOW));
  measure('Random 100 (fast path)', (i) => mix(lib, history, { mode: 'random', limit: 100 }, seededRng(i), NOW));
  measure('Random 100 + genre filter (profiled path)', (i) => mix(lib, history, { mode: 'random', limit: 100, genre: 'Rock' }, seededRng(i), NOW));
  measure('Rediscover 50', (i) => mix(lib, history, { mode: 'rediscover', limit: 50 }, seededRng(i), NOW));
  measure('Daily mixtape (10, id-sorted, seeded)', (i) => dailyMixtape(lib, history, { learnFromHistory: true }, { accountId: 'a', now: NOW + i }));
  measure(`Mixtape shuffle (full ${size.toLocaleString('en-US')})`, (i) => mixtapeShuffle(lib, seededRng(i)), { warmup: 2, samples: 7 });
  const catalog = catalogMap(lib);
  const serverIds = lib.slice(0, 60).map((t) => t.id);
  measure('radioFromServer 50 (25 server + library fill)', (i) => radioFromServer({ songId: lib[i].id }, serverIds.slice(0, 25), catalog, new Set(), 50, seededRng(i), { history, now: NOW }));

  // Sampler alone: 100 draws, simple O(N) reference vs segment tree.
  const profiles = uniqueProfiles(lib);
  const artists = profiles.map((p) => p.artist);
  const albums = profiles.map((p) => p.album);
  const rng = seededRng(1);
  const weights = Float64Array.from(profiles, () => 0.5 + rng.next() * 3);
  measure('sampler 100 draws — SimpleDiverseSampler (O(N))', (i) => {
    const s = new SimpleDiverseSampler(weights, artists, albums);
    const r = seededRng(i);
    for (let k = 0; k < 100; k++) s.draw(r, 0.35);
  });
  measure('sampler 100 draws — DiverseWeightedSampler (tree)', (i) => {
    const s = new DiverseWeightedSampler(weights, artists, albums);
    const r = seededRng(i);
    for (let k = 0; k < 100; k++) s.draw(r, 0.35);
  });
}

if (process.argv[1]?.endsWith('bench.ts')) {
  console.log(`bun ${process.versions.bun ?? '?'} on ${process.platform}/${process.arch}`);
  run(2000);
  run(20000);
}
