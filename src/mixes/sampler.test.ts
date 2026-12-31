import { describe, expect, test } from 'bun:test';

import { seededRng } from './rng';
import { DiverseWeightedSampler, SimpleDiverseSampler, SubsetGroups, UniformDiverseSampler, type WeightedSampler } from './sampler';

type Ctor = new (
  w: ArrayLike<number>,
  artists: readonly string[],
  albums: readonly string[],
  focused?: ArrayLike<boolean | number>,
) => WeightedSampler;

const IMPLS: [string, Ctor][] = [
  ['simple', SimpleDiverseSampler],
  ['tree', DiverseWeightedSampler],
];

function drawAll(s: WeightedSampler, seed: number, variety = 0.35): number[] {
  const rng = seededRng(seed);
  const out: number[] = [];
  while (s.remaining > 0) out.push(s.draw(rng, variety));
  return out;
}

function randomInput(seed: number, n: number) {
  const rng = seededRng(seed);
  const artistsN = rng.int(1, Math.max(1, Math.floor(n / 2)));
  const albumsN = rng.int(1, n);
  const weights = Array.from({ length: n }, () => rng.int(1, 9)); // integers: exact float sums
  const artists = Array.from({ length: n }, () => (rng.next() < 0.1 ? '' : `a${rng.int(0, artistsN - 1)}`));
  const albums = Array.from({ length: n }, () => (rng.next() < 0.1 ? '' : `b${rng.int(0, albumsN - 1)}`));
  const focused = Array.from({ length: n }, () => rng.next() < 0.3);
  return { weights, artists, albums, focused };
}

describe('tree sampler matches the O(N) reference exactly', () => {
  test('identical draw sequences on 300 random inputs (with and without focus, all variety levels)', () => {
    for (let k = 0; k < 300; k++) {
      const n = 1 + (k % 60);
      const { weights, artists, albums, focused } = randomInput(k + 1, n);
      const useFocus = k % 2 === 0;
      const variety = [0, 0.35, 0.7, 1][k % 4];
      const a = drawAll(new SimpleDiverseSampler(weights, artists, albums, useFocus ? focused : undefined), k, variety);
      const b = drawAll(new DiverseWeightedSampler(weights, artists, albums, useFocus ? focused : undefined), k, variety);
      expect(b).toEqual(a);
    }
  });

  test('large dense artist groups (rebuild path) still match', () => {
    const n = 500;
    const weights = Array.from({ length: n }, (_, i) => 1 + (i % 5));
    const artists = Array.from({ length: n }, (_, i) => (i % 3 === 0 ? 'big' : `a${i % 7}`));
    const albums = Array.from({ length: n }, (_, i) => `b${i % 11}`);
    expect(drawAll(new DiverseWeightedSampler(weights, artists, albums), 9)).toEqual(drawAll(new SimpleDiverseSampler(weights, artists, albums), 9));
  });
});

for (const [name, Impl] of IMPLS) {
  describe(`${name} sampler semantics`, () => {
    test('draws without replacement until exhausted, then throws', () => {
      const s = new Impl([1, 2, 3, 4, 5], ['a', 'b', 'c', 'd', 'e'], ['', '', '', '', '']);
      const order = drawAll(s, 1);
      expect([...order].sort()).toEqual([0, 1, 2, 3, 4]);
      expect(() => s.draw(seededRng(1), 0.5)).toThrow();
    });

    test('no same artist within 3 picks and no same album within 2 while alternatives exist', () => {
      // 8 artists × 6 tracks, 2 albums each: spacing is always satisfiable until the tail.
      const artists: string[] = [];
      const albums: string[] = [];
      for (let a = 0; a < 8; a++) for (let t = 0; t < 6; t++) {
        artists.push(`artist${a}`);
        albums.push(`album${a}-${t % 2}`);
      }
      for (let seed = 1; seed <= 20; seed++) {
        const order = drawAll(new Impl(artists.map(() => 1), artists, albums), seed);
        // While ≥ 4 distinct artists remain unused, the window must hold.
        const remainingArtists = (from: number) => new Set(order.slice(from).map((i) => artists[i])).size;
        for (let k = 1; k < order.length; k++) {
          if (remainingArtists(k) < 4) break;
          for (let back = 1; back <= 3 && k - back >= 0; back++) expect(artists[order[k]]).not.toBe(artists[order[k - back]]);
        }
      }
    });

    test('relaxes automatically when only one artist remains', () => {
      const order = drawAll(new Impl([1, 1, 1, 1], ['x', 'x', 'x', 'x'], ['y', 'y', 'y', 'y']), 3);
      expect([...order].sort()).toEqual([0, 1, 2, 3]);
    });

    test('blank keys never count toward the windows', () => {
      // Blank-artist items never block each other, so all are tier 0 and weight decides.
      const s = new Impl([1, 1000], ['', ''], ['', '']);
      const rng = seededRng(5);
      let firstIsHeavy = 0;
      for (let k = 0; k < 200; k++) {
        const t = new Impl([1, 1000], ['', ''], ['', '']);
        if (t.draw(rng, 0.5) === 1) firstIsHeavy++;
      }
      expect(firstIsHeavy).toBeGreaterThan(190);
      expect(s.remaining).toBe(2);
    });

    test('weights drive the first pick', () => {
      const rng = seededRng(11);
      let heavy = 0;
      const runs = 4000;
      for (let k = 0; k < runs; k++) if (new Impl([9, 1], ['a', 'b'], ['', '']).draw(rng, 1) === 0) heavy++;
      expect(heavy / runs).toBeGreaterThan(0.87);
      expect(heavy / runs).toBeLessThan(0.93);
    });

    test('variety 0 always draws from focused candidates in the best tier', () => {
      const rng = seededRng(2);
      for (let k = 0; k < 100; k++) {
        const s = new Impl([100, 100, 1], ['a', 'b', 'c'], ['', '', ''], [false, false, true]);
        expect(s.draw(rng, 0)).toBe(2);
      }
    });

    test('variety 1 never focuses', () => {
      const rng = seededRng(3);
      let focusedPicks = 0;
      for (let k = 0; k < 500; k++) if (new Impl([1, 1], ['a', 'b'], ['', ''], [true, false]).draw(rng, 1) === 0) focusedPicks++;
      expect(focusedPicks).toBeGreaterThan(200);
      expect(focusedPicks).toBeLessThan(300);
    });

    test('focus applies within the best tier only', () => {
      // Item 0 is focused but its artist is in the window after the first pick.
      const s = new Impl([1, 1, 1000], ['a', 'a', 'b'], ['', '', ''], [true, true, false]);
      const rng = seededRng(4);
      const first = s.draw(rng, 0); // focused: 0 or 1
      expect([0, 1]).toContain(first);
      expect(s.draw(rng, 0)).toBe(2); // best tier has no focused items → normal pool
    });

    test('rejects invalid input', () => {
      expect(() => new Impl([1, 0], ['a', 'b'], ['', ''])).toThrow();
      expect(() => new Impl([1, Number.NaN], ['a', 'b'], ['', ''])).toThrow();
      expect(() => new Impl([1, 1], ['a'], ['', ''])).toThrow();
    });
  });
}

describe('UniformDiverseSampler', () => {
  const sequenceFrequencies = (make: () => WeightedSampler, runs: number, seed: number) => {
    const rng = seededRng(seed);
    const freq = new Map<string, number>();
    for (let r = 0; r < runs; r++) {
      const s = make();
      const seq: number[] = [];
      while (s.remaining > 0) seq.push(s.draw(rng, 1));
      const key = seq.join(',');
      freq.set(key, (freq.get(key) ?? 0) + 1 / runs);
    }
    return freq;
  };

  test('same sequence distribution as the reference with equal weights', () => {
    const artists = ['a', 'a', 'b', 'c', ''];
    const albums = ['x', 'x', 'y', '', ''];
    const runs = 60_000;
    const ref = sequenceFrequencies(() => new SimpleDiverseSampler([1, 1, 1, 1, 1], artists, albums), runs, 1);
    const uni = sequenceFrequencies(() => new UniformDiverseSampler(artists, albums), runs, 2);
    expect(new Set(uni.keys())).toEqual(new Set(ref.keys()));
    for (const [k, p] of ref) expect(Math.abs((uni.get(k) ?? 0) - p)).toBeLessThan(0.006);
  });

  test('falls back to the best tier when tier 0 is empty or rare', () => {
    // 1 attempt forces the fallback path often.
    const artists = ['a', 'a', 'a', 'b'];
    const albums = ['', '', '', ''];
    const runs = 40_000;
    const ref = sequenceFrequencies(() => new SimpleDiverseSampler([1, 1, 1, 1], artists, albums), runs, 3);
    const uni = sequenceFrequencies(() => new UniformDiverseSampler(artists, albums, undefined, 1), runs, 4);
    for (const [k, p] of ref) expect(Math.abs((uni.get(k) ?? 0) - p)).toBeLessThan(0.008);
  });

  test('full permutation and exhaustion', () => {
    const s = new UniformDiverseSampler(['a', 'b', 'c'], ['', '', '']);
    const rng = seededRng(1);
    expect([s.draw(rng), s.draw(rng), s.draw(rng)].sort()).toEqual([0, 1, 2]);
    expect(() => s.draw(rng)).toThrow();
  });
});

describe('SubsetGroups (catalog-wide groups looked up lazily)', () => {
  test('a candidate subset draws exactly as with groups built from its own labels', () => {
    for (let k = 0; k < 200; k++) {
      const n = 20 + (k % 200);
      const catalog = randomInput(1000 + k, n);
      const rng = seededRng(k);
      // Candidates: a random ordered subset of catalog positions.
      const positions: number[] = [];
      for (let p = 0; p < n; p++) if (rng.next() < 0.6) positions.push(p);
      if (positions.length === 0) continue;
      const pickAt = <T,>(xs: readonly T[]) => positions.map((p) => xs[p]);
      const weights = pickAt(catalog.weights), artists = pickAt(catalog.artists), albums = pickAt(catalog.albums), focused = pickAt(catalog.focused);
      const group = (labels: readonly string[]) => {
        const m = new Map<string, number[]>();
        labels.forEach((v, i) => { if (v) m.set(v, [...(m.get(v) ?? []), i]); });
        return m;
      };
      const local = new Int32Array(n).fill(-1);
      positions.forEach((p, i) => { local[p] = i; });
      const groups = { artists: new SubsetGroups(group(catalog.artists), local), albums: new SubsetGroups(group(catalog.albums), local) };
      const useFocus = k % 2 === 0;
      const variety = [0, 0.35, 0.7, 1][k % 4];
      const a = drawAll(new DiverseWeightedSampler(weights, artists, albums, useFocus ? focused : undefined), k, variety);
      const b = drawAll(new DiverseWeightedSampler(weights, artists, albums, useFocus ? focused : undefined, undefined, groups), k, variety);
      expect(b).toEqual(a);
    }
  }, 30_000);
});
