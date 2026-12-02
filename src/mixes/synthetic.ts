// Deterministic synthetic libraries for tests and benchmarks (never used in production paths).

import { seededRng } from './rng';
import { DAY, type ListenEvent, type MixTrack } from './types';

const GENRES = ['Rock', 'Pop', 'Jazz', 'Electronic', 'Hip-Hop', 'Classical', 'Folk', 'Metal', 'Soul', 'Indie', 'Ambient', 'Blues'];
const SYLLABLES = ['ra', 'di', 'o', 'hed', 'pin', 'flo', 'yd', 'be', 'yon', 'ce', 'ka', 'ma', 'po', 'li', 'son', 'ar', 'tic', 'mon', 'key', 'blu'];

export interface SyntheticOptions {
  seed?: number;
  artists?: number;
  /** Zipf-like skew: higher = a few artists own most tracks. */
  skew?: number;
  albumsPerArtist?: number;
}

export function syntheticLibrary(count: number, opts: SyntheticOptions = {}): MixTrack[] {
  const rng = seededRng(opts.seed ?? 1);
  const artistCount = Math.max(1, opts.artists ?? Math.max(1, Math.round(count / 12)));
  const skew = opts.skew ?? 0.8;
  const word = () => {
    const n = rng.int(2, 4);
    let w = '';
    for (let i = 0; i < n; i++) w += SYLLABLES[rng.int(0, SYLLABLES.length - 1)];
    return w[0].toUpperCase() + w.slice(1);
  };
  const artists = Array.from({ length: artistCount }, (_, i) => ({ id: `ar${i}`, name: `${word()} ${word()}`, genre: GENRES[i % GENRES.length], year: 1960 + rng.int(0, 64) }));
  // Zipf-ish weights for artist ownership.
  const weights = artists.map((_, i) => 1 / Math.pow(i + 1, skew));
  const total = weights.reduce((s, w) => s + w, 0);
  const cumulative: number[] = [];
  let acc = 0;
  for (const w of weights) cumulative.push((acc += w / total));
  const pickArtist = () => {
    const r = rng.next();
    let lo = 0;
    let hi = cumulative.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cumulative[mid] < r) lo = mid + 1;
      else hi = mid;
    }
    return artists[lo];
  };
  const albumsPerArtist = opts.albumsPerArtist ?? 4;
  const tracks: MixTrack[] = [];
  for (let i = 0; i < count; i++) {
    const a = pickArtist();
    const albumNo = rng.int(0, albumsPerArtist - 1);
    const year = a.year + albumNo * 2;
    tracks.push({
      id: `t${i}`,
      title: `${word()} ${word()}`,
      artist: a.name,
      albumArtist: a.name,
      album: `${a.name} ${albumNo + 1}`,
      albumId: `${a.id}-al${albumNo}`,
      artistId: a.id,
      year: rng.next() < 0.05 ? 0 : year,
      genres: rng.next() < 0.3 ? [a.genre, GENRES[rng.int(0, GENRES.length - 1)]] : [a.genre],
      duration: rng.int(90, 420),
      starred: rng.next() < 0.08,
      playCount: 0,
      playedAt: null,
      rating: 0,
      explicit: false,
    });
  }
  return tracks;
}

/** Plausible local history over the last `days` (completions, skips, partial listens). */
export function syntheticHistory(tracks: readonly MixTrack[], events: number, now: number, opts: { seed?: number; days?: number } = {}): ListenEvent[] {
  const rng = seededRng(opts.seed ?? 2);
  const days = opts.days ?? 90;
  const favored = tracks.slice(0, Math.max(1, Math.floor(tracks.length / 10)));
  const out: ListenEvent[] = [];
  for (let i = 0; i < events; i++) {
    const t = rng.next() < 0.6 ? favored[rng.int(0, favored.length - 1)] : tracks[rng.int(0, tracks.length - 1)];
    const r = rng.next();
    const completed = r < 0.65;
    const skipped = !completed && r < 0.85;
    out.push({
      trackId: t.id,
      playedAt: now - Math.floor(rng.next() * days * DAY),
      completed,
      skipped,
      listenedMs: completed ? t.duration * 1000 : skipped ? rng.int(1000, 20_000) : rng.int(30_000, 90_000),
      endReason: completed ? 'ended' : skipped ? 'skip' : 'transition',
    });
  }
  return out.sort((a, b) => a.playedAt - b.playedAt);
}
