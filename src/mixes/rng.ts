// Injectable randomness for shuffles and mixes (prior-art b.1).
// Tests use a seeded xoshiro128**; production uses crypto.getRandomValues when the
// runtime provides it, else Math.random. Never sort with a random comparator (biased).

export interface Rng {
  /** Uniform float in [0, 1) with 53 bits of resolution. */
  next(): number;
  /** Uniform unsigned 32-bit integer. */
  uint32(): number;
  /** Uniform integer in [min, max] (both inclusive), without modulo bias. */
  int(min: number, max: number): number;
}

/** Produces uniformly distributed unsigned 32-bit integers. */
export type Uint32Source = () => number;

const TWO_32 = 0x1_0000_0000;
const TWO_53 = 9_007_199_254_740_992;
const TWO_26 = 67_108_864;

export function rngFromSource(source: Uint32Source): Rng {
  const uint32 = () => source() >>> 0;
  const next = () => ((uint32() >>> 5) * TWO_26 + (uint32() >>> 6)) / TWO_53;
  const int = (min: number, max: number) => {
    const lo = Math.ceil(min);
    const hi = Math.floor(max);
    if (!(hi > lo)) return lo;
    const range = hi - lo + 1;
    if (range > TWO_32) return lo + Math.floor(next() * range);
    // Rejection sampling keeps every value equally likely.
    const limit = TWO_32 - (TWO_32 % range);
    let x = uint32();
    while (x >= limit) x = uint32();
    return lo + (x % range);
  };
  return { next, uint32, int };
}

/** splitmix32: expands one 32-bit seed into well-mixed words. */
function splitmix32(seed: number): Uint32Source {
  let state = seed | 0;
  return () => {
    state = (state + 0x9e3779b9) | 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
    return (z ^ (z >>> 16)) >>> 0;
  };
}

/** cyrb128: 128-bit string hash used to seed xoshiro from text (e.g. account + day). */
export function hashString128(text: string): [number, number, number, number] {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let i = 0; i < text.length; i++) {
    const k = text.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

/** 32-bit FNV-1a with a final avalanche; stable across runs and platforms. */
export function hashString32(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** xoshiro128** over four 32-bit words of state (all-zero state is replaced). */
export function xoshiro128ss(a: number, b: number, c: number, d: number): Uint32Source {
  let s0 = a | 0;
  let s1 = b | 0;
  let s2 = c | 0;
  let s3 = d | 0;
  if ((s0 | s1 | s2 | s3) === 0) s0 = 0x9e3779b9;
  return () => {
    const m = Math.imul(s1, 5);
    const result = Math.imul((m << 7) | (m >>> 25), 9);
    const t = s1 << 9;
    s2 ^= s0;
    s3 ^= s1;
    s1 ^= s2;
    s0 ^= s3;
    s2 ^= t;
    s3 = (s3 << 11) | (s3 >>> 21);
    return result >>> 0;
  };
}

/** Deterministic RNG for tests, previews and per-day mixes. */
export function seededRng(seed: number | string): Rng {
  if (typeof seed === 'string') {
    const [a, b, c, d] = hashString128(seed);
    return rngFromSource(xoshiro128ss(a, b, c, d));
  }
  const mix = splitmix32(Math.floor(seed));
  return rngFromSource(xoshiro128ss(mix(), mix(), mix(), mix()));
}

/** Wraps a `getRandomValues`-style filler (Web Crypto, expo-crypto) with a small buffer. */
export function bufferedSource(fill: (buffer: Uint32Array) => unknown, size = 256): Uint32Source {
  const buffer = new Uint32Array(Math.max(1, size));
  let cursor = buffer.length;
  return () => {
    if (cursor >= buffer.length) {
      fill(buffer);
      cursor = 0;
    }
    return buffer[cursor++];
  };
}

const mathRandomSource: Uint32Source = () => Math.floor(Math.random() * TWO_32) >>> 0;

function detectSource(): Uint32Source {
  const webCrypto = (globalThis as { crypto?: { getRandomValues?: (array: Uint32Array) => Uint32Array } }).crypto;
  if (webCrypto && typeof webCrypto.getRandomValues === 'function') {
    try {
      const probe = new Uint32Array(1);
      webCrypto.getRandomValues(probe);
      return bufferedSource((buffer) => webCrypto.getRandomValues!(buffer));
    } catch {
      // Fall through: some runtimes expose a stub that throws.
    }
  }
  return mathRandomSource;
}

let currentSource: Uint32Source | null = null;
let currentRng: Rng | null = null;

/**
 * Replace the production entropy source (e.g. expo-crypto's getRandomValues via
 * `bufferedSource`). Pass null to restore runtime detection.
 */
export function setDefaultRandomSource(source: Uint32Source | null): void {
  currentSource = source;
  currentRng = null;
}

/** The shared production RNG. */
export function defaultRng(): Rng {
  if (!currentRng) {
    currentSource ??= detectSource();
    currentRng = rngFromSource(currentSource);
  }
  return currentRng;
}
