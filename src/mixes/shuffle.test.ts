import { describe, expect, test } from 'bun:test';

import { profileOf } from './profile';
import { rngFromSource, seededRng, setDefaultRandomSource, defaultRng, bufferedSource, hashString32 } from './rng';
import { fisherYates, mixtapeShuffle, sampleUniform, separateRuns, shuffleAll } from './shuffle';
import { syntheticLibrary } from './synthetic';
import type { MixTrack } from './types';

describe('rng', () => {
  test('seeded streams are deterministic and seed-dependent', () => {
    const a = seededRng(42);
    const b = seededRng(42);
    const c = seededRng('42');
    const xs = Array.from({ length: 10 }, () => a.uint32());
    expect(Array.from({ length: 10 }, () => b.uint32())).toEqual(xs);
    expect(Array.from({ length: 10 }, () => c.uint32())).not.toEqual(xs);
  });

  test('next() is in [0, 1) and int() is inclusive and unbiased', () => {
    const rng = seededRng(7);
    const counts = new Array(6).fill(0);
    for (let i = 0; i < 60_000; i++) {
      const x = rng.next();
      expect(x >= 0 && x < 1).toBe(true);
      counts[rng.int(1, 6) - 1]++;
    }
    for (const n of counts) expect(Math.abs(n - 10_000)).toBeLessThan(450);
    expect(rng.int(3, 3)).toBe(3);
    expect(rng.int(5, 2)).toBe(5);
  });

  test('pluggable default source', () => {
    let calls = 0;
    setDefaultRandomSource(() => {
      calls++;
      return 0;
    });
    expect(defaultRng().next()).toBe(0);
    expect(calls).toBe(2);
    setDefaultRandomSource(bufferedSource((buf) => buf.fill(0xffffffff), 4));
    expect(defaultRng().uint32()).toBe(0xffffffff);
    setDefaultRandomSource(null);
    const x = defaultRng().next();
    expect(x >= 0 && x < 1).toBe(true);
  });

  test('rejection sampling never returns out-of-range values for awkward ranges', () => {
    let k = 0;
    const rng = rngFromSource(() => [0xffffffff, 0xfffffffe, 5][k++ % 3]);
    for (let i = 0; i < 30; i++) {
      const v = rng.int(0, 2 ** 31 + 7);
      expect(v >= 0 && v <= 2 ** 31 + 7).toBe(true);
    }
  });

  test('string hash is stable', () => {
    expect(hashString32('beatly')).toBe(hashString32('beatly'));
    expect(hashString32('beatly')).not.toBe(hashString32('beatlz'));
  });
});

describe('shuffleAll / fisherYates', () => {
  test('is a permutation of the distinct ids', () => {
    const out = shuffleAll(['a', 'b', 'a', 'c', 'd', 'c'], seededRng(1));
    expect([...out].sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  test('every permutation of 4 items is equally likely', () => {
    const rng = seededRng(99);
    const counts = new Map<string, number>();
    const runs = 48_000;
    for (let i = 0; i < runs; i++) {
      const p = fisherYates([1, 2, 3, 4], rng).join('');
      counts.set(p, (counts.get(p) ?? 0) + 1);
    }
    expect(counts.size).toBe(24);
    for (const n of counts.values()) expect(Math.abs(n - runs / 24)).toBeLessThan(200);
  });

  test('sampleUniform returns k distinct items with uniform inclusion', () => {
    const rng = seededRng(5);
    const items = Array.from({ length: 10 }, (_, i) => i);
    const hits = new Array(10).fill(0);
    for (let r = 0; r < 20_000; r++) {
      const s = sampleUniform(items, 3, rng);
      expect(new Set(s).size).toBe(3);
      for (const x of s) hits[x]++;
    }
    for (const n of hits) expect(Math.abs(n - 6000)).toBeLessThan(300);
    expect(sampleUniform(items, 0, rng)).toEqual([]);
    expect(sampleUniform(items, 50, rng)).toHaveLength(10);
  });
});

const adjacentRuns = (keys: string[]) => keys.filter((k, i) => i > 0 && k !== '' && k === keys[i - 1]).length;

describe('separateRuns', () => {
  test('removes every adjacent run whenever an arrangement without runs exists', () => {
    const rng = seededRng(17);
    for (let trial = 0; trial < 400; trial++) {
      const n = rng.int(1, 40);
      const distinct = rng.int(1, 6);
      const keys = Array.from({ length: n }, () => (rng.next() < 0.08 ? '' : `k${Math.floor(Math.pow(rng.next(), 2) * distinct)}`));
      const order = Array.from({ length: n }, (_, i) => i);
      const out = separateRuns(order, (i) => keys[i], rng);
      expect([...out].sort((a, b) => a - b)).toEqual(order);
      const counts = new Map<string, number>();
      for (const k of keys) if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
      const max = Math.max(0, ...counts.values());
      const avoidable = max <= Math.ceil(n / 2);
      const runs = adjacentRuns(out.map((i) => keys[i]));
      if (avoidable) expect(runs).toBe(0);
    }
  });

  test('leaves unavoidable runs but still returns a permutation', () => {
    const keys = ['a', 'a', 'a', 'b'];
    const out = separateRuns([0, 1, 2, 3], (i) => keys[i], seededRng(1));
    expect(out.map((i) => keys[i])).toEqual(['a', 'b', 'a', 'a']);
  });
});

describe('mixtapeShuffle', () => {
  test('is a full permutation of distinct tracks', () => {
    const lib = syntheticLibrary(500, { seed: 3 });
    const out = mixtapeShuffle([...lib, lib[0], lib[1]], seededRng(1));
    expect(out).toHaveLength(500);
    expect(new Set(out.map((t) => t.id)).size).toBe(500);
  });

  test('no adjacent same-artist runs on a skewed library (one artist owns half)', () => {
    const tracks: MixTrack[] = [];
    for (let i = 0; i < 100; i++) {
      const dominant = i < 50;
      tracks.push({
        id: `t${i}`, title: `T${i}`, artist: dominant ? 'Dominant' : `Artist ${i}`, albumArtist: '', album: dominant ? `Album ${i % 5}` : `Solo ${i}`,
        albumId: '', artistId: '', year: 2000, genres: [], duration: 200, starred: false, playCount: 0, playedAt: null, rating: 0, explicit: false,
      });
    }
    for (let seed = 1; seed <= 10; seed++) {
      const out = mixtapeShuffle(tracks, seededRng(seed));
      expect(adjacentRuns(out.map((t) => profileOf(t).artist))).toBe(0);
    }
  });

  test('keeps artists 3 apart on a balanced library', () => {
    const tracks = syntheticLibrary(600, { seed: 8, artists: 40, skew: 0 });
    const out = mixtapeShuffle(tracks, seededRng(2));
    const artists = out.map((t) => profileOf(t).artist);
    let violations = 0;
    for (let i = 0; i < artists.length; i++) for (let b = 1; b <= 3 && i - b >= 0; b++) if (artists[i] === artists[i - b]) violations++;
    // Spacing can only relax in the final stretch, when few artists remain.
    expect(violations).toBeLessThan(15);
    expect(adjacentRuns(artists)).toBe(0);
  });

  test('is deterministic for a seed and varies across seeds', () => {
    const lib = syntheticLibrary(200, { seed: 4 });
    const a = mixtapeShuffle(lib, seededRng(10)).map((t) => t.id);
    expect(mixtapeShuffle(lib, seededRng(10)).map((t) => t.id)).toEqual(a);
    expect(mixtapeShuffle(lib, seededRng(11)).map((t) => t.id)).not.toEqual(a);
  });

  test('each track is equally likely to open the mixtape (uniform weights)', () => {
    const lib = syntheticLibrary(8, { seed: 1, artists: 8, skew: 0 });
    const rng = seededRng(77);
    const first = new Map<string, number>();
    for (let r = 0; r < 8000; r++) {
      const id = mixtapeShuffle(lib, rng)[0].id;
      first.set(id, (first.get(id) ?? 0) + 1);
    }
    for (const n of first.values()) expect(Math.abs(n - 1000)).toBeLessThan(150);
  });
});
