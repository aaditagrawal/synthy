// Uniform shuffles (prior-art b.3) and the artist-spaced "Mixtape shuffle".

import { uniqueById, uniqueProfiles } from './profile';
import { defaultRng, type Rng } from './rng';
import { DEFAULT_WINDOWS, UniformDiverseSampler } from './sampler';
import type { MixTrack } from './types';

/** In-place uniform Fisher–Yates. */
export function fisherYatesInPlace<T>(items: T[], rng: Rng = defaultRng()): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    const t = items[i];
    items[i] = items[j];
    items[j] = t;
  }
  return items;
}

/** Uniform permutation (copy). */
export function fisherYates<T>(items: readonly T[], rng: Rng = defaultRng()): T[] {
  return fisherYatesInPlace(items.slice(), rng);
}

/**
 * Uniform random k-subset in random order (partial forward Fisher–Yates): same distribution as
 * `fisherYates(items).slice(0, k)` with O(n) copy and O(k) draws.
 */
export function sampleUniform<T>(items: readonly T[], k: number, rng: Rng = defaultRng()): T[] {
  const a = items.slice();
  const take = Math.max(0, Math.min(Math.floor(k), a.length));
  for (let i = 0; i < take; i++) {
    const j = rng.int(i, a.length - 1);
    const t = a[i];
    a[i] = a[j];
    a[j] = t;
  }
  a.length = take;
  return a;
}

/** "Shuffle all": whole distinct list, uniform, no cap, no weights, no spacing. Starts at the permutation head. */
export function shuffleAll(ids: readonly string[], rng: Rng = defaultRng()): string[] {
  return fisherYatesInPlace([...new Set(ids)], rng);
}

/** Track variant of `shuffleAll` (distinct by id). */
export function shuffleTracks<T extends { id: string }>(tracks: readonly T[], rng: Rng = defaultRng()): T[] {
  return fisherYatesInPlace(uniqueById(tracks), rng);
}

/**
 * Removes adjacent same-key runs where an alternative exists. Scans forward keeping the prefix
 * run-free: a conflicting item is swapped for the nearest later item with a different key, or, when
 * only same-key items remain, moved into a random earlier gap whose neighbours both differ.
 * Blank keys never conflict. Returns a new order (a permutation of `order`).
 */
export function separateRuns(order: readonly number[], keyOf: (index: number) => string, rng: Rng = defaultRng()): number[] {
  const out = order.slice();
  const key = (pos: number) => keyOf(out[pos]);
  let i = 1;
  while (i < out.length) {
    const k = key(i);
    if (!k || k !== key(i - 1)) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < out.length && key(j) === k) j++;
    if (j < out.length) {
      // Pull the alternative forward; the rest keeps its relative order.
      const moved = out[j];
      out.copyWithin(i + 1, i, j);
      out[i] = moved;
      i++;
      continue;
    }
    // Tail run: everything from i on shares key k. Re-home out[i] into an earlier gap.
    const gaps: number[] = [];
    for (let g = 0; g <= i - 1; g++) {
      const before = g > 0 ? key(g - 1) : '';
      if (before !== k && key(g) !== k) gaps.push(g);
    }
    if (gaps.length === 0) break; // unavoidable
    const at = gaps[rng.int(0, gaps.length - 1)];
    const moved = out[i];
    out.copyWithin(at + 1, at, i);
    out[at] = moved;
    i++;
  }
  return out;
}

/**
 * "Mixtape shuffle": a full permutation drawn with uniform weights through the diverse sampler
 * (`UniformDiverseSampler`: no same artist within 3 picks, no same album within 2, while
 * alternatives exist), then adjacent
 * same-artist runs are separated wherever an alternative arrangement exists.
 */
export function mixtapeShuffle(tracks: readonly MixTrack[], rng: Rng = defaultRng()): MixTrack[] {
  const items = uniqueById(tracks);
  if (items.length < 2) return items;
  const profiles = uniqueProfiles(items);
  const artists = profiles.map((p) => p.artist);
  const albums = profiles.map((p) => p.album);
  const sampler = new UniformDiverseSampler(artists, albums, DEFAULT_WINDOWS);
  const order = new Array<number>(items.length);
  for (let k = 0; k < items.length; k++) order[k] = sampler.draw(rng);
  return separateRuns(order, (i) => artists[i], rng).map((i) => items[i]);
}
