// Fuzzy search benchmark (not a test). Run: `bun src/search/bench.ts`
// Method: synthetic catalog (songs + albums + artists from src/mixes/synthetic.ts); each case runs
// warmups then timed samples on a fresh or warm index as labelled; reports median and p95 ms.

import { measure } from '../mixes/measure';
import { seededRng } from '../mixes/rng';
import { syntheticLibrary } from '../mixes/synthetic';
import { FuzzyIndex } from './fuzzy';
import { catalogDocs, searchCatalog } from './index';

function typo(word: string, k: number): string {
  if (word.length < 5) return word;
  const i = 1 + (k % (word.length - 2));
  return word.slice(0, i) + word[i + 1] + word[i] + word.slice(i + 2); // adjacent transposition
}

function run(size: number): void {
  console.log(`\n== ${size.toLocaleString('en-US')} songs (+ albums, artists) ==`);
  const lib = syntheticLibrary(size, { seed: 3 });
  const albums = new Map<string, { id: string; name: string; artist: string }>();
  const artists = new Map<string, { id: string; name: string }>();
  for (const t of lib) {
    albums.set(t.albumId, { id: t.albumId, name: t.album, artist: t.artist });
    artists.set(t.artistId, { id: t.artistId, name: t.artist });
  }
  const docs = catalogDocs({ songs: lib, albums: [...albums.values()], artists: [...artists.values()] });
  console.log(`docs ${docs.length}`);
  const rng = seededRng(5);
  const pick = () => lib[rng.int(0, lib.length - 1)];
  const typoQueries = Array.from({ length: 8 }, (_, k) => typo(pick().title.split(' ')[0].toLowerCase(), k));
  const abbrQueries = Array.from({ length: 4 }, () => pick().artist.toLowerCase().replace(/[aeiou]/g, '').slice(0, 5));

  measure('index build (normalize + intern fields)', () => new FuzzyIndex(docs), { warmup: 2, samples: 9 });
  measure('first fuzzy query incl. lazy dictionary build', (i) => new FuzzyIndex(docs).find(typoQueries[i % 8]), { warmup: 2, samples: 9 });
  const warm = new FuzzyIndex(docs);
  warm.find('warmup');
  const fresh = () => new FuzzyIndex(docs);
  const prepared = Array.from({ length: 20 }, () => {
    const idx = fresh();
    idx.find('x'); // build dictionary
    return idx;
  });
  measure('8 typo queries, warm dictionary, empty cache (total)', (i) => {
    const idx = prepared[i % prepared.length];
    for (const q of typoQueries) idx.findHits(q, { limit: 100 + (i % 7) });
  }, { warmup: 2, samples: 15 });
  measure('4 abbreviation queries, warm dictionary (total)', (i) => {
    const idx = prepared[i % prepared.length];
    for (const q of abbrQueries) idx.findHits(q, { limit: 90 + (i % 9) });
  }, { warmup: 2, samples: 15 });
  measure('repeated query (result cache)', () => warm.find(typoQueries[0]), { warmup: 2, samples: 50 });
  measure('exact search "ra" (searchCatalog, per-kind top 100)', (i) => prepared[i % prepared.length].exactHits('ra', { perKind: true, limit: 50 + (i % 9) }));
  measure('searchCatalog typo → fuzzy fallback (warm dictionary)', (i) => searchCatalog(prepared[i % prepared.length], typoQueries[i % 8], { limitPerKind: 40 + (i % 9) }));
  const ids = new Set(lib.slice(0, 32).map((t) => t.id));
  measure('8 searches restricted to 32 songs (ids facet)', () => {
    for (const q of typoQueries) warm.find(q, { ids });
  });
  console.log(`queries: typo=${JSON.stringify(typoQueries)} abbr=${JSON.stringify(abbrQueries)}`);
}

if (process.argv[1]?.endsWith('bench.ts')) {
  console.log(`bun ${process.versions.bun ?? '?'} on ${process.platform}/${process.arch}`);
  run(2000);
  run(20000);
}
