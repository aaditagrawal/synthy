// Diverse weighted sampling without replacement (prior-art b.7).
//
// Semantics (Side A DiverseWeightedSampler.kt):
// - weighted draw without replacement;
// - recent-artist window = last 3 picks, recent-album window = last 2 picks; blank keys never count;
// - candidate tier = 2·[artist in window] + 1·[album in window]; each draw uses only the best tier present,
//   so spacing holds while alternatives exist and relaxes automatically when they run out;
// - focus (Similar): with probability 1 − variety, draw only from focused candidates in that best tier
//   (variety ≤ 0 always focuses, variety ≥ 1 never does).
//
// `SimpleDiverseSampler` is the O(N)-per-draw reference. `DiverseWeightedSampler` is the
// segment-tree port used in production; with exactly representable weights both make identical
// choices for the same RNG stream (verified in sampler.test.ts).

import type { Rng } from './rng';

export interface SpacingWindows {
  artist: number;
  album: number;
}

export const DEFAULT_WINDOWS: Readonly<SpacingWindows> = Object.freeze({ artist: 3, album: 2 });

export interface WeightedSampler {
  /** Index of the next pick. Throws when every candidate has been drawn. */
  draw(rng: Rng, variety: number): number;
  readonly remaining: number;
}

function validate(weights: ArrayLike<number>, artists: readonly string[], albums: readonly string[], focused?: ArrayLike<boolean | number>): void {
  const n = weights.length;
  if (artists.length !== n || albums.length !== n || (focused && focused.length !== n)) {
    throw new RangeError('Sampler inputs must have the same length');
  }
  for (let i = 0; i < n; i++) {
    const w = weights[i];
    if (!(w > 0) || !Number.isFinite(w)) throw new RangeError(`Sampler weight ${i} must be finite and > 0`);
  }
}

const shouldFocus = (hasFocused: boolean, rng: Rng, variety: number): boolean =>
  hasFocused && (variety <= 0 || (variety < 1 && rng.next() < 1 - variety));

/** Reference implementation: O(N) per draw. */
export class SimpleDiverseSampler implements WeightedSampler {
  private readonly used: Uint8Array;
  private readonly recentArtists: string[] = [];
  private readonly recentAlbums: string[] = [];
  private left: number;

  constructor(
    private readonly weights: ArrayLike<number>,
    private readonly artists: readonly string[],
    private readonly albums: readonly string[],
    private readonly focused?: ArrayLike<boolean | number>,
    private readonly windows: SpacingWindows = DEFAULT_WINDOWS,
  ) {
    validate(weights, artists, albums, focused);
    this.used = new Uint8Array(weights.length);
    this.left = weights.length;
  }

  get remaining(): number {
    return this.left;
  }

  private tier(i: number): number {
    const a = this.artists[i];
    const b = this.albums[i];
    return (a && this.recentArtists.includes(a) ? 2 : 0) + (b && this.recentAlbums.includes(b) ? 1 : 0);
  }

  draw(rng: Rng, variety: number): number {
    if (this.left === 0) throw new RangeError('Sampler is exhausted');
    const n = this.weights.length;
    let best = 4;
    for (let i = 0; i < n && best > 0; i++) if (!this.used[i]) best = Math.min(best, this.tier(i));
    const pool: number[] = [];
    for (let i = 0; i < n; i++) if (!this.used[i] && this.tier(i) === best) pool.push(i);
    const focusPool = this.focused ? pool.filter((i) => this.focused![i]) : [];
    const P = shouldFocus(focusPool.length > 0, rng, variety) ? focusPool : pool;
    let total = 0;
    for (const i of P) total += this.weights[i];
    let r = rng.next() * total;
    let chosen = P[P.length - 1];
    for (const i of P) {
      r -= this.weights[i];
      if (r < 0) {
        chosen = i;
        break;
      }
    }
    this.used[chosen] = 1;
    this.left--;
    remember(this.artists[chosen], this.recentArtists, this.windows.artist);
    remember(this.albums[chosen], this.recentAlbums, this.windows.album);
    return chosen;
  }
}

function remember(value: string, recent: string[], limit: number): void {
  if (!value || limit <= 0) return;
  recent.push(value);
  if (recent.length > limit) recent.shift();
}

const UNUSED_TIER = 4;

/** Candidate indices sharing a non-blank artist or album label; only `get` is used. */
export interface LabelGroups {
  get(label: string): readonly number[] | undefined;
}

/**
 * Groups for a candidate subset of a catalog, derived on demand from catalog-wide groups: a draw
 * only looks up the few labels entering or leaving the spacing windows. `local[position]` is the
 * candidate index of a catalog position, or -1. Each list holds exactly the candidates with that
 * label, so the sampler marks the same set as with `members()` over the candidate labels.
 */
export class SubsetGroups implements LabelGroups {
  private readonly memo = new Map<string, number[]>();
  constructor(
    private readonly catalog: ReadonlyMap<string, readonly number[]>,
    private readonly local: Int32Array,
  ) {}

  get(label: string): readonly number[] | undefined {
    const cached = this.memo.get(label);
    if (cached) return cached;
    const positions = this.catalog.get(label);
    if (!positions) return undefined;
    const out: number[] = [];
    for (const p of positions) {
      const i = this.local[p];
      if (i >= 0) out.push(i);
    }
    this.memo.set(label, out);
    return out;
  }
}

function members(labels: readonly string[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  labels.forEach((v, i) => {
    if (!v) return;
    const list = out.get(v);
    if (list) list.push(i);
    else out.set(v, [i]);
  });
  return out;
}

/**
 * Segment tree: every node stores the best tier below it plus the (focused) weight in that tier.
 * A draw descends one path; a window change updates only members of the affected artist/album,
 * rebuilding in O(N) when the update would be denser than that.
 */
export class DiverseWeightedSampler implements WeightedSampler {
  private readonly size: number;
  private readonly leaves: number;
  private readonly depth: number;
  private readonly tiers: Uint8Array;
  private readonly sums: Float64Array;
  private readonly focusSums: Float64Array | null;
  private readonly used: Uint8Array;
  private readonly byArtist: LabelGroups;
  private readonly byAlbum: LabelGroups;
  private readonly recentArtists: string[] = [];
  private readonly recentAlbums: string[] = [];
  private readonly artistCounts = new Map<string, number>();
  private readonly albumCounts = new Map<string, number>();
  private readonly affectedFlag: Uint8Array;
  private readonly affected: Int32Array;
  private affectedCount = 0;
  private left: number;

  constructor(
    private readonly weights: ArrayLike<number>,
    private readonly artists: readonly string[],
    private readonly albums: readonly string[],
    private readonly focused?: ArrayLike<boolean | number>,
    private readonly windows: SpacingWindows = DEFAULT_WINDOWS,
    /** Precomputed label groups matching `artists`/`albums` (default: built from the labels). */
    groups?: { artists: LabelGroups; albums: LabelGroups },
  ) {
    validate(weights, artists, albums, focused);
    const n = weights.length;
    this.size = n;
    let leaves = 2;
    while (leaves < n) leaves *= 2;
    this.leaves = leaves;
    this.depth = Math.log2(leaves) + 1;
    this.tiers = new Uint8Array(leaves * 2).fill(UNUSED_TIER);
    this.sums = new Float64Array(leaves * 2);
    this.focusSums = focused ? new Float64Array(leaves * 2) : null;
    this.used = new Uint8Array(n);
    this.byArtist = groups?.artists ?? members(artists);
    this.byAlbum = groups?.albums ?? members(albums);
    this.affectedFlag = new Uint8Array(n);
    this.affected = new Int32Array(n);
    this.left = n;
    for (let i = 0; i < n; i++) this.leaf(i, 0);
    this.rebuild();
  }

  get remaining(): number {
    return this.left;
  }

  draw(rng: Rng, variety: number): number {
    if (this.left === 0) throw new RangeError('Sampler is exhausted');
    const fs = this.focusSums;
    const focus = shouldFocus(fs !== null && fs[1] > 0, rng, variety);
    const sums = focus ? fs! : this.sums;
    const tier = this.tiers[1];
    let remaining = rng.next() * sums[1];
    let node = 1;
    while (node < this.leaves) {
      const l = node * 2;
      const r = l + 1;
      const lw = this.tiers[l] === tier ? sums[l] : 0;
      const rw = this.tiers[r] === tier ? sums[r] : 0;
      // The weight guards keep floating-point drift from descending into an empty subtree.
      if ((remaining < lw && lw > 0) || !(rw > 0)) node = l;
      else {
        remaining -= lw;
        node = r;
      }
    }
    const chosen = node - this.leaves;
    if (chosen >= this.size || this.used[chosen]) throw new Error('Sampler tree is inconsistent');
    this.used[chosen] = 1;
    this.left--;
    this.update(chosen, UNUSED_TIER);

    this.affectedCount = 0;
    this.remember(this.artists[chosen], this.recentArtists, this.artistCounts, this.windows.artist, this.byArtist);
    this.remember(this.albums[chosen], this.recentAlbums, this.albumCounts, this.windows.album, this.byAlbum);
    const dense = this.affectedCount * this.depth > this.size;
    for (let k = 0; k < this.affectedCount; k++) {
      const i = this.affected[k];
      this.affectedFlag[i] = 0;
      if (this.used[i]) continue;
      const a = this.artists[i];
      const b = this.albums[i];
      const t = (a && this.artistCounts.has(a) ? 2 : 0) + (b && this.albumCounts.has(b) ? 1 : 0);
      if (dense) this.leaf(i, t);
      else this.update(i, t);
    }
    if (dense) this.rebuild();
    return chosen;
  }

  private leaf(index: number, tier: number): void {
    const node = this.leaves + index;
    this.tiers[node] = tier;
    const w = tier === UNUSED_TIER ? 0 : this.weights[index];
    this.sums[node] = w;
    if (this.focusSums) this.focusSums[node] = this.focused![index] ? w : 0;
  }

  private update(index: number, tier: number): void {
    this.leaf(index, tier);
    for (let node = (this.leaves + index) >> 1; node > 0; node >>= 1) this.combine(node);
  }

  private rebuild(): void {
    for (let node = this.leaves - 1; node >= 1; node--) this.combine(node);
  }

  private combine(node: number): void {
    const l = node * 2;
    const r = l + 1;
    const tl = this.tiers[l];
    const tr = this.tiers[r];
    const best = tl < tr ? tl : tr;
    this.tiers[node] = best;
    this.sums[node] = (tl === best ? this.sums[l] : 0) + (tr === best ? this.sums[r] : 0);
    const fs = this.focusSums;
    if (fs) fs[node] = (tl === best ? fs[l] : 0) + (tr === best ? fs[r] : 0);
  }

  private mark(list: readonly number[] | undefined): void {
    if (!list) return;
    for (const i of list) {
      if (this.affectedFlag[i]) continue;
      this.affectedFlag[i] = 1;
      this.affected[this.affectedCount++] = i;
    }
  }

  private remember(value: string, recent: string[], counts: Map<string, number>, limit: number, byKey: LabelGroups): void {
    if (!value || limit <= 0) return;
    const count = counts.get(value) ?? 0;
    counts.set(value, count + 1);
    recent.push(value);
    if (count === 0) this.mark(byKey.get(value));
    if (recent.length > limit) {
      const old = recent.shift()!;
      const rest = counts.get(old)! - 1;
      if (rest === 0) {
        counts.delete(old);
        this.mark(byKey.get(old));
      } else counts.set(old, rest);
    }
  }
}

/**
 * Uniform-weight specialization (Mixtape shuffle over a whole library): same semantics as the
 * samplers above with every weight equal and no focus — each draw is uniform over the best tier.
 * Draws by rejection from the unused pool (exactly uniform over tier 0) and falls back to a linear
 * best-tier scan when tier 0 is rare or empty, so a full 20k permutation stays O(N) in practice.
 */
export class UniformDiverseSampler implements WeightedSampler {
  private readonly pool: Int32Array;
  private size: number;
  private readonly recentArtists: string[] = [];
  private readonly recentAlbums: string[] = [];
  private readonly artistCounts = new Map<string, number>();
  private readonly albumCounts = new Map<string, number>();
  private scratch: Int32Array;

  constructor(
    private readonly artists: readonly string[],
    private readonly albums: readonly string[],
    private readonly windows: SpacingWindows = DEFAULT_WINDOWS,
    private readonly attempts = 24,
  ) {
    if (artists.length !== albums.length) throw new RangeError('Sampler inputs must have the same length');
    this.size = artists.length;
    this.pool = Int32Array.from({ length: this.size }, (_, i) => i);
    this.scratch = new Int32Array(this.size);
  }

  get remaining(): number {
    return this.size;
  }

  private tier(i: number): number {
    const a = this.artists[i];
    const b = this.albums[i];
    return (a && this.artistCounts.has(a) ? 2 : 0) + (b && this.albumCounts.has(b) ? 1 : 0);
  }

  draw(rng: Rng, _variety?: number): number {
    if (this.size === 0) throw new RangeError('Sampler is exhausted');
    let slot = -1;
    for (let k = 0; k < this.attempts; k++) {
      const s = rng.int(0, this.size - 1);
      if (this.tier(this.pool[s]) === 0) {
        slot = s;
        break;
      }
    }
    if (slot < 0) {
      let best = 4;
      let count = 0;
      for (let s = 0; s < this.size; s++) {
        const t = this.tier(this.pool[s]);
        if (t < best) {
          best = t;
          count = 0;
        }
        if (t === best) this.scratch[count++] = s;
      }
      slot = this.scratch[rng.int(0, count - 1)];
    }
    const chosen = this.pool[slot];
    this.pool[slot] = this.pool[--this.size];
    remember2(this.artists[chosen], this.recentArtists, this.artistCounts, this.windows.artist);
    remember2(this.albums[chosen], this.recentAlbums, this.albumCounts, this.windows.album);
    return chosen;
  }
}

function remember2(value: string, recent: string[], counts: Map<string, number>, limit: number): void {
  if (!value || limit <= 0) return;
  counts.set(value, (counts.get(value) ?? 0) + 1);
  recent.push(value);
  if (recent.length > limit) {
    const old = recent.shift()!;
    const rest = counts.get(old)! - 1;
    if (rest === 0) counts.delete(old);
    else counts.set(old, rest);
  }
}
