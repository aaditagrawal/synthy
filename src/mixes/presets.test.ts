import { describe, expect, test } from 'bun:test';

import { MIX_MESSAGES } from './engine';
import { buildPresets, decadePresets, findPreset, genrePresets, GRADIENT_KEYS, PRESETS, runPreset } from './presets';
import { seededRng } from './rng';
import { syntheticHistory, syntheticLibrary } from './synthetic';
import { DAY, type MixTrack } from './types';

const NOW = Date.UTC(2026, 9, 25, 12);
const lib = syntheticLibrary(1500, { seed: 21 });
const history = syntheticHistory(lib, 800, NOW, { seed: 22 });

describe('static presets', () => {
  test('cover the documented set with honest subtitles and valid gradients', () => {
    expect(PRESETS.map((p) => p.title)).toEqual(['Mixtape shuffle', 'Daily mixtape', 'Discovery mix', 'On repeat', 'Rediscover', 'Unplayed', 'Favorites mix']);
    for (const p of PRESETS) {
      expect(p.subtitle.length).toBeGreaterThan(10);
      expect(GRADIENT_KEYS).toContain(p.gradient);
    }
    expect(new Set(PRESETS.map((p) => p.id)).size).toBe(PRESETS.length);
  });
});

describe('generated presets', () => {
  test('decade mixes only for decades present, newest first', () => {
    const tracks = [...Array.from({ length: 12 }, (_, i) => t(`a${i}`, 1994)), ...Array.from({ length: 12 }, (_, i) => t(`b${i}`, 2013)), ...Array.from({ length: 3 }, (_, i) => t(`c${i}`, 1972)), t('z', 0)];
    const d = decadePresets(tracks);
    expect(d.map((p) => p.title)).toEqual(['2010s mix', '1990s mix']);
    expect(d[0].recipe).toEqual({ kind: 'mix', options: { mode: 'discovery', fromYear: 2010, toYear: 2019, limit: 50 } });
  });

  test('genre mixes for top genres with the most common spelling', () => {
    const tracks = [
      ...Array.from({ length: 15 }, (_, i) => t(`r${i}`, 2000, [i % 3 === 0 ? 'rock' : 'Rock'])),
      ...Array.from({ length: 11 }, (_, i) => t(`j${i}`, 2000, ['Jazz'])),
      ...Array.from({ length: 4 }, (_, i) => t(`p${i}`, 2000, ['Polka'])),
      ...Array.from({ length: 20 }, (_, i) => t(`u${i}`, 2000, ['Unknown'])),
    ];
    const g = genrePresets(tracks);
    expect(g.map((p) => p.title)).toEqual(['Rock mix', 'Jazz mix']);
    expect(g[0].id).toBe('genre-rock');
  });

  test('buildPresets can hide personal presets', () => {
    const all = buildPresets(lib);
    expect(all.length).toBeGreaterThan(PRESETS.length);
    expect(buildPresets(lib, { includePersonal: false }).some((p) => p.personal)).toBe(false);
    expect(findPreset(all, 'mixtape')?.title).toBe('Mixtape shuffle');
  });
});

describe('runPreset', () => {
  const ctx = { learnFromHistory: true };
  const input = { tracks: lib, history, ctx, accountId: 'acc', rng: seededRng(1), now: NOW };

  test('mixtape shuffle plays the whole library', () => {
    const r = runPreset(findPreset(PRESETS, 'mixtape')!, input);
    expect(r.result.songIds).toHaveLength(lib.length);
    expect(r.message).toBeNull();
  });

  test('discovery, favorites, decade and genre presets produce bounded unique mixes', () => {
    for (const p of buildPresets(lib)) {
      if (p.recipe.kind !== 'mix') continue;
      const r = runPreset(p, input);
      expect(new Set(r.result.songIds).size).toBe(r.result.songIds.length);
      expect(r.result.songIds.length).toBeLessThanOrEqual(200);
      if (r.result.songIds.length === 0) expect(r.message).not.toBeNull();
    }
  });

  test('decade preset respects its years', () => {
    const decade = decadePresets(lib)[0];
    const r = runPreset(decade, input);
    const { fromYear, toYear } = decade.recipe.kind === 'mix' ? decade.recipe.options : { fromYear: 0, toYear: 0 };
    expect(r.result.tracks.every((x) => x.year >= fromYear! && x.year <= toYear!)).toBe(true);
  });

  test('daily mixtape is 10 songs and stable for the day', () => {
    const p = findPreset(PRESETS, 'daily')!;
    const a = runPreset(p, input).result.songIds;
    expect(a).toHaveLength(10);
    expect(runPreset(p, { ...input, rng: seededRng(99), now: NOW + 60_000 }).result.songIds).toEqual(a);
  });

  test('on repeat uses the last 30 days', () => {
    const r = runPreset(findPreset(PRESETS, 'on-repeat')!, input);
    expect(r.result.tracks.length).toBeGreaterThan(0);
    const empty = runPreset(findPreset(PRESETS, 'on-repeat')!, { ...input, history: [] });
    expect(empty.message).toBe(MIX_MESSAGES.emptyOnRepeat);
  });

  test('personal presets are blocked with honest copy when learning is off', () => {
    for (const id of ['on-repeat', 'rediscover', 'unplayed']) {
      const r = runPreset(findPreset(PRESETS, id)!, { ...input, ctx: { learnFromHistory: false } });
      expect(r).toEqual({ result: { tracks: [], songIds: [], eligibleCount: 0, preview: [] }, message: MIX_MESSAGES.learningOff });
    }
  });

  test('rediscover only returns songs last heard over a week ago', () => {
    const r = runPreset(findPreset(PRESETS, 'rediscover')!, input);
    const last = new Map<string, number>();
    for (const e of history) last.set(e.trackId, Math.max(last.get(e.trackId) ?? 0, e.playedAt));
    for (const id of r.result.songIds) expect(NOW - last.get(id)!).toBeGreaterThan(7 * DAY);
  });

  test('empty library and demo messages', () => {
    expect(runPreset(findPreset(PRESETS, 'mixtape')!, { ...input, tracks: [] }).message).toBe(MIX_MESSAGES.emptyLibrary);
    expect(runPreset(findPreset(PRESETS, 'discovery')!, { ...input, ctx: { learnFromHistory: true, demo: true } }).message).toBe(MIX_MESSAGES.demoLibrary);
  });
});

function t(id: string, year: number, genres: string[] = ['Rock']): MixTrack {
  return { id, title: id, artist: `A ${id}`, albumArtist: '', album: `Al ${id}`, albumId: id, artistId: id, year, genres, duration: 200, starred: false, playCount: 0, playedAt: null, rating: 0, explicit: false };
}
