import { describe, expect, test } from 'bun:test';

import { dailyMixtape, historyFor, localDay, mix, MIX_MESSAGES, onRepeatMix, runMix, sanitizeOptions } from './engine';
import { seededRng } from './rng';
import { syntheticHistory, syntheticLibrary } from './synthetic';
import { DAY, HOUR, SOURCE_DOWNLOADED, SOURCE_SERVER, type ListenEvent, type MixTrack } from './types';

const NOW = Date.UTC(2026, 9, 25, 12, 0, 0);

let n = 0;
function track(over: Partial<MixTrack> = {}): MixTrack {
  n++;
  return {
    id: `t${n}`, title: `Song ${n}`, artist: `Artist ${n}`, albumArtist: `Artist ${n}`, album: `Album ${n}`, albumId: `al${n}`, artistId: `ar${n}`,
    year: 2000, genres: ['Rock'], duration: 200, starred: false, playCount: 0, playedAt: null, rating: 0, explicit: false, ...over,
  };
}

const listen = (trackId: string, agoMs: number, over: Partial<ListenEvent> = {}): ListenEvent => ({
  trackId, playedAt: NOW - agoMs, completed: true, skipped: false, listenedMs: 200_000, endReason: 'ended', ...over,
});

const ids = (ts: { id: string }[]) => ts.map((t) => t.id);
const unique = (xs: string[]) => new Set(xs).size === xs.length;

describe('random (fast path)', () => {
  const lib = syntheticLibrary(400, { seed: 1 });

  test('uniform pick of unique tracks, bounded and honest', () => {
    const r = mix(lib, [], { mode: 'random', limit: 50 }, seededRng(1), NOW);
    expect(r.tracks).toHaveLength(50);
    expect(r.songIds).toEqual(ids(r.tracks));
    expect(unique(r.songIds)).toBe(true);
    expect(r.eligibleCount).toBe(400);
    expect(r.preview.every((p) => p.reason === 'Random pick' && p.similarity === undefined)).toBe(true);
  });

  test('limit clamps to 200; zero or negative is empty', () => {
    expect(mix(lib, [], { mode: 'random', limit: 1000 }, seededRng(1), NOW).tracks).toHaveLength(200);
    expect(mix(lib, [], { mode: 'random', limit: 0 }, seededRng(1), NOW).tracks).toHaveLength(0);
    expect(mix(lib, [], { mode: 'random', limit: -5 }, seededRng(1), NOW)).toMatchObject({ tracks: [], eligibleCount: 400 });
  });

  test('year range is hard and excludes unknown years', () => {
    const r = mix(lib, [], { mode: 'random', limit: 200, fromYear: 1990, toYear: 1999 }, seededRng(2), NOW);
    expect(r.tracks.every((t) => t.year >= 1990 && t.year <= 1999)).toBe(true);
    expect(r.eligibleCount).toBe(lib.filter((t) => t.year >= 1990 && t.year <= 1999).length);
  });

  test('source restriction keeps only playable tracks', () => {
    const a = track({ sources: [SOURCE_SERVER, SOURCE_DOWNLOADED] });
    const b = track();
    const r = mix([a, b], [], { mode: 'random', limit: 10, sourceId: SOURCE_DOWNLOADED }, seededRng(1), NOW);
    expect(ids(r.tracks)).toEqual([a.id]);
  });

  test('random with a tag filter takes the profiled path but stays unweighted', () => {
    const r = mix(lib, [], { mode: 'random', limit: 30, genre: 'jazz' }, seededRng(3), NOW);
    expect(r.tracks.length).toBeGreaterThan(0);
    expect(r.tracks.every((t) => t.genres.some((g) => g.toLowerCase() === 'jazz'))).toBe(true);
  });

  test('every eligible track is equally likely', () => {
    const small = Array.from({ length: 5 }, () => track());
    const counts = new Map<string, number>();
    const rng = seededRng(9);
    for (let i = 0; i < 10_000; i++) {
      const id = mix(small, [], { mode: 'random', limit: 1 }, rng, NOW).songIds[0];
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    for (const c of counts.values()) expect(Math.abs(c - 2000)).toBeLessThan(150);
  });
});

describe('hard filters are never relaxed', () => {
  test('a short result is valid', () => {
    const lib = [track({ genres: ['Jazz'] }), track({ genres: ['Rock'] }), track({ genres: ['Rock'] })];
    const r = mix(lib, [], { mode: 'discovery', limit: 50, genre: 'JAZZ' }, seededRng(1), NOW);
    expect(r.tracks).toHaveLength(1);
    expect(r.eligibleCount).toBe(1);
  });

  test('placeholder genres never match', () => {
    const lib = [track({ genres: ['Unknown'] })];
    expect(mix(lib, [], { mode: 'discovery', limit: 5, genre: 'Unknown' }, seededRng(1), NOW).tracks).toHaveLength(0);
  });

  test('language and release type filters', () => {
    const a = track({ languages: ['hin'], releaseTypes: ['Single'] });
    const b = track({ languages: ['English'], releaseTypes: ['Album'] });
    expect(ids(mix([a, b], [], { mode: 'discovery', limit: 5, language: 'hi' }, seededRng(1), NOW).tracks)).toEqual([a.id]);
    expect(ids(mix([a, b], [], { mode: 'discovery', limit: 5, musicType: 'album' }, seededRng(1), NOW).tracks)).toEqual([b.id]);
  });
});

describe('history-based modes', () => {
  const heardRecent = track();
  const heardOld = track();
  const never = track();
  const replacedOnly = track();
  const lib = [heardRecent, heardOld, never, replacedOnly];
  const history = [
    listen(heardRecent.id, 2 * DAY),
    listen(heardOld.id, 20 * DAY),
    listen(replacedOnly.id, 1 * DAY, { endReason: 'replaced', completed: false, listenedMs: 5_000 }),
  ];

  test('unplayed excludes anything heard', () => {
    const r = mix(lib, history, { mode: 'unplayed', limit: 10 }, seededRng(1), NOW);
    expect(ids(r.tracks).sort()).toEqual([never.id, replacedOnly.id].sort());
    expect(r.preview.every((p) => p.reason === 'Not in saved listening history')).toBe(true);
  });

  test('replaced/error listens below the threshold are not "heard"; above it they are', () => {
    const h = [listen(replacedOnly.id, DAY, { endReason: 'error', completed: false, listenedMs: 60_000 })];
    expect(mix(lib, h, { mode: 'unplayed', limit: 10 }, seededRng(1), NOW).songIds).not.toContain(replacedOnly.id);
  });

  test('rediscover needs a last listen more than 7 days ago', () => {
    const r = mix(lib, history, { mode: 'rediscover', limit: 10 }, seededRng(1), NOW);
    expect(ids(r.tracks)).toEqual([heardOld.id]);
    expect(r.preview[0].reason).toBe('Last played 20 days ago');
  });

  test('played filter', () => {
    const r = mix(lib, history, { mode: 'discovery', limit: 10, played: 'played' }, seededRng(1), NOW);
    expect(ids(r.tracks).sort()).toEqual([heardRecent.id, heardOld.id].sort());
    const u = mix(lib, history, { mode: 'discovery', limit: 10, played: 'unplayed' }, seededRng(1), NOW);
    expect(ids(u.tracks).sort()).toEqual([never.id, replacedOnly.id].sort());
  });

  test('server last-played evidence marks heard without teaching taste', () => {
    const serverPlayed = track({ playedAt: NOW - 30 * DAY, playCount: 4 });
    const all = [...lib, serverPlayed];
    const evidence = historyFor(all, history, { learnFromHistory: true });
    const r = mix(all, evidence, { mode: 'rediscover', limit: 10 }, seededRng(1), NOW);
    expect(r.songIds).toContain(serverPlayed.id);
    expect(r.preview.find((p) => p.trackId === serverPlayed.id)!.reason).toBe('Last played 30 days ago');
    expect(historyFor(all, history, { learnFromHistory: true, includeServerPlays: false })).toBe(history);
    expect(historyFor(all, history, { learnFromHistory: false })).toEqual([]);
    // Discovery reason does not claim a completion the server never reported.
    const d = mix(all, evidence, { mode: 'discovery', limit: 10 }, seededRng(1), NOW);
    expect(d.preview.find((p) => p.trackId === serverPlayed.id)!.reason).not.toBe('Previously completed');
  });
});

describe('favorites', () => {
  test('only starred tracks', () => {
    const a = track({ starred: true });
    const lib = [a, track(), track()];
    const r = mix(lib, [], { mode: 'favorites', limit: 10 }, seededRng(1), NOW);
    expect(ids(r.tracks)).toEqual([a.id]);
    expect(r.preview[0].reason).toBe('Favorite');
  });
});

describe('similar', () => {
  const seed = track({ artist: 'Radiohead', albumArtist: 'Radiohead', genres: ['Alternative'], year: 1997, album: 'OK Computer' });
  const sameArtist = track({ artist: 'Radiohead', albumArtist: 'Radiohead', genres: ['Rock'], year: 2000, album: 'Kid A' });
  const sameGenre = track({ artist: 'Muse', albumArtist: 'Muse', genres: ['alternative'], year: 1999 });
  const sameYearOnly = track({ artist: 'Spice Girls', albumArtist: 'Spice Girls', genres: ['Pop'], year: 1997, releaseTypes: [] });
  const lib = [seed, sameArtist, sameGenre, sameYearOnly];

  test('needs a seed from the catalog', () => {
    expect(mix(lib, [], { mode: 'similar', limit: 10 }, seededRng(1), NOW)).toMatchObject({ tracks: [], eligibleCount: 0 });
    expect(mix(lib, [], { mode: 'similar', limit: 10, seedTrackId: 'missing' }, seededRng(1), NOW).tracks).toEqual([]);
  });

  test('shared signal is required; era alone never qualifies; seed excluded', () => {
    const r = mix(lib, [], { mode: 'similar', seedTrackId: seed.id, limit: 10 }, seededRng(1), NOW);
    expect(ids(r.tracks).sort()).toEqual([sameArtist.id, sameGenre.id].sort());
    const reasons = Object.fromEntries(r.preview.map((p) => [p.trackId, p.reason]));
    expect(reasons[sameArtist.id]).toBe('Shared artist');
    expect(reasons[sameGenre.id]).toBe('Shared genre');
    for (const p of r.preview) expect(p.similarity! >= 0 && p.similarity! <= 100).toBe(true);
  });

  test('close variety draws only strong matches (focus), wide variety mixes in weaker ones', () => {
    const s = track({ artist: 'Seed', albumArtist: 'Seed', genres: ['Jazz', 'Bebop'], year: 1960 });
    const strong = Array.from({ length: 5 }, (_, i) => track({ artist: `S${i}`, albumArtist: `S${i}`, genres: ['Jazz', 'Bebop'], year: 1960 }));
    const weak = Array.from({ length: 200 }, (_, i) => track({ artist: `W${i}`, albumArtist: `W${i}`, genres: ['Jazz', 'Swing', 'Big Band'], year: 2010 }));
    const strongIds = new Set(ids(strong));
    const close = mix([s, ...strong, ...weak], [], { mode: 'similar', seedTrackId: s.id, limit: 5, variety: 0 }, seededRng(4), NOW);
    expect(close.songIds.filter((id) => strongIds.has(id))).toHaveLength(5);
    let wideStrong = 0;
    for (let k = 0; k < 20; k++) {
      const wide = mix([s, ...strong, ...weak], [], { mode: 'similar', seedTrackId: s.id, limit: 5, variety: 100 }, seededRng(k), NOW);
      wideStrong += wide.songIds.filter((id) => strongIds.has(id)).length;
    }
    expect(wideStrong).toBeLessThan(50);
  });

  test('spacing outranks focus: one strong artist is not repeated back to back', () => {
    const base = { artist: 'X', albumArtist: 'X', genres: ['Jazz', 'Bebop'], year: 1960 };
    const s = track({ ...base, album: 'Seed' });
    const strong = Array.from({ length: 5 }, () => track({ ...base, album: 'Strong' }));
    const weak = Array.from({ length: 50 }, (_, i) => track({ artist: `W${i}`, albumArtist: `W${i}`, genres: ['Jazz'], year: 2010 }));
    const r = mix([s, ...strong, ...weak], [], { mode: 'similar', seedTrackId: s.id, limit: 8, variety: 0 }, seededRng(4), NOW);
    const artists = r.tracks.map((t) => t.artist);
    for (let i = 1; i < artists.length; i++) for (let b = 1; b <= 3 && i - b >= 0; b++) expect(artists[i]).not.toBe(artists[i - b]);
    expect(artists[0]).toBe('X');
  });

  test('the seed resolves before source filtering', () => {
    const local = track({ artist: 'Radiohead', albumArtist: 'Radiohead', sources: [SOURCE_SERVER, SOURCE_DOWNLOADED] });
    const r = mix([seed, local, sameArtist], [], { mode: 'similar', seedTrackId: seed.id, limit: 10, sourceId: SOURCE_DOWNLOADED }, seededRng(1), NOW);
    expect(ids(r.tracks)).toEqual([local.id]);
  });
});

describe('discovery', () => {
  const lib = syntheticLibrary(2000, { seed: 5 });
  const history = syntheticHistory(lib, 1500, NOW, { seed: 6 });

  test('bounded, unique, every preview has a known reason', () => {
    const r = mix(lib, history, { mode: 'discovery', limit: 100 }, seededRng(1), NOW);
    expect(r.tracks).toHaveLength(100);
    expect(unique(r.songIds)).toBe(true);
    const allowed = new Set(['Favorite', 'Not in saved listening history', 'Previously completed', 'Artists from your history', 'Genres from your history', 'More variety']);
    for (const p of r.preview) expect(allowed.has(p.reason)).toBe(true);
    expect(r.preview.map((p) => p.trackId)).toEqual(r.songIds);
  });

  test('deterministic with a seeded rng and fixed clock', () => {
    const a = mix(lib, history, { mode: 'discovery', limit: 50 }, seededRng(3), NOW).songIds;
    expect(mix(lib, history, { mode: 'discovery', limit: 50 }, seededRng(3), NOW).songIds).toEqual(a);
  });

  test('artist spacing: no same artist within 3 picks when alternatives exist', () => {
    const r = mix(lib, history, { mode: 'discovery', limit: 100 }, seededRng(2), NOW);
    const artists = r.tracks.map((t) => t.artist);
    for (let i = 1; i < artists.length; i++) for (let b = 1; b <= 3 && i - b >= 0; b++) expect(artists[i]).not.toBe(artists[i - b]);
  });

  test('favorites are preferred over identical non-favorites', () => {
    const fav = Array.from({ length: 50 }, (_, i) => track({ starred: true, artist: `F${i}`, albumArtist: `F${i}` }));
    const plain = Array.from({ length: 50 }, (_, i) => track({ artist: `P${i}`, albumArtist: `P${i}` }));
    let favCount = 0;
    for (let s = 0; s < 20; s++) {
      const r = mix([...fav, ...plain], [], { mode: 'discovery', limit: 10 }, seededRng(s), NOW);
      favCount += r.tracks.filter((t) => t.starred).length;
    }
    expect(favCount / 200).toBeGreaterThan(0.6);
  });

  test('fewer repeats suppresses songs played in the last hour', () => {
    const recent = Array.from({ length: 50 }, (_, i) => track({ artist: `R${i}`, albumArtist: `R${i}` }));
    const old = Array.from({ length: 50 }, (_, i) => track({ artist: `O${i}`, albumArtist: `O${i}` }));
    const h = [...recent.map((t) => listen(t.id, 10 * 60_000)), ...old.map((t) => listen(t.id, 3 * HOUR))];
    let recentOn = 0;
    let recentOff = 0;
    for (let s = 0; s < 30; s++) {
      recentOn += mix([...recent, ...old], h, { mode: 'discovery', limit: 10, avoidRecent: true }, seededRng(s), NOW).tracks.filter((t) => t.artist.startsWith('R')).length;
      recentOff += mix([...recent, ...old], h, { mode: 'discovery', limit: 10, avoidRecent: false }, seededRng(s), NOW).tracks.filter((t) => t.artist.startsWith('R')).length;
    }
    expect(recentOn).toBeLessThan(recentOff * 0.7);
  });

  test('skipped songs are drawn less often than completed ones', () => {
    const loved = Array.from({ length: 30 }, (_, i) => track({ artist: `L${i}`, albumArtist: `L${i}`, genres: [`g${i}`] }));
    const skipped = Array.from({ length: 30 }, (_, i) => track({ artist: `S${i}`, albumArtist: `S${i}`, genres: [`h${i}`] }));
    const h = [
      ...loved.flatMap((t) => [listen(t.id, 5 * DAY), listen(t.id, 6 * DAY)]),
      ...skipped.flatMap((t) => [listen(t.id, 5 * DAY, { completed: false, skipped: true, listenedMs: 3000, endReason: 'skip' })]),
    ];
    let lovedPicks = 0;
    for (let s = 0; s < 30; s++) lovedPicks += mix([...loved, ...skipped], h, { mode: 'discovery', limit: 10 }, seededRng(s), NOW).tracks.filter((t) => t.artist.startsWith('L')).length;
    expect(lovedPicks / 300).toBeGreaterThan(0.75);
  });

  test('reasons follow the documented order', () => {
    const fav = track({ starred: true });
    const fresh = track();
    const completed = track();
    const lib2 = [fav, fresh, completed];
    const r = mix(lib2, [listen(completed.id, 3 * DAY), listen(fav.id, 3 * DAY)], { mode: 'discovery', limit: 3 }, seededRng(1), NOW);
    const reasons = Object.fromEntries(r.preview.map((p) => [p.trackId, p.reason]));
    expect(reasons[fav.id]).toBe('Favorite');
    expect(reasons[fresh.id]).toBe('Not in saved listening history');
    expect(reasons[completed.id]).toBe('Previously completed');
  });
});

describe('runMix guards and copy', () => {
  const lib = [track({ starred: true }), track(), track()];

  test('learning off blocks history modes and the played filter', () => {
    expect(runMix(lib, [], { mode: 'unplayed' }, { learnFromHistory: false }).message).toBe(MIX_MESSAGES.learningOff);
    expect(runMix(lib, [], { mode: 'rediscover' }, { learnFromHistory: false }).message).toBe(MIX_MESSAGES.learningOff);
    expect(runMix(lib, [], { mode: 'discovery', played: 'played' }, { learnFromHistory: false }).message).toBe(MIX_MESSAGES.learningOff);
  });

  test('learning off: Discovery reasons read "Library variety" or "Favorite"', () => {
    const r = runMix(lib, [listen(lib[1].id, DAY)], { mode: 'discovery', limit: 3 }, { learnFromHistory: false }, seededRng(1), NOW);
    expect(r.message).toBeNull();
    for (const p of r.result.preview) expect(p.reason).toBe(p.trackId === lib[0].id ? 'Favorite' : 'Library variety');
  });

  test('honest empty-state messages', () => {
    const ctx = { learnFromHistory: true };
    expect(runMix(lib, [], { mode: 'similar' }, ctx).message).toBe('Choose a song to start from.');
    expect(runMix(lib, [], { mode: 'rediscover' }, ctx).message).toBe('No older listens match. Try another mix.');
    expect(runMix([track()], [], { mode: 'favorites' }, ctx).message).toBe('No favorites match these filters.');
    expect(runMix(lib, [], { mode: 'discovery', genre: 'Polka' }, ctx).message).toBe('No songs match. Try widening the filters.');
    expect(runMix(lib, [], { mode: 'discovery' }, { learnFromHistory: true, demo: true }).message).toBe('Connect your music to make a mix.');
  });

  test('sanitizeOptions resets contradictory hidden filters', () => {
    expect(sanitizeOptions({ mode: 'unplayed', played: 'played' }, true).played).toBe('all');
    expect(sanitizeOptions({ mode: 'discovery', played: 'played' }, false).played).toBe('all');
    expect(sanitizeOptions({ mode: 'discovery', played: 'played' }, true).played).toBe('played');
    expect(sanitizeOptions({ mode: 'discovery', seedTrackId: 'x', limit: 999, variety: 140 }, true)).toMatchObject({ limit: 200, variety: 100 });
    expect(sanitizeOptions({ mode: 'discovery', seedTrackId: 'x' }, true).seedTrackId).toBeUndefined();
  });
});

describe('onRepeatMix', () => {
  test('most-completed songs of the last 30 days with counts in the reason', () => {
    const a = track();
    const b = track();
    const c = track();
    const d = track();
    const h = [
      listen(a.id, DAY), listen(a.id, 2 * DAY), listen(a.id, 3 * DAY),
      listen(b.id, DAY),
      listen(c.id, 40 * DAY), // outside the window
      listen(d.id, DAY, { completed: false, skipped: true, endReason: 'skip', listenedMs: 2000 }),
    ];
    const r = onRepeatMix([a, b, c, d], h, { limit: 10 }, seededRng(1), NOW);
    expect(ids(r.tracks).sort()).toEqual([a.id, b.id].sort());
    const reasons = Object.fromEntries(r.preview.map((p) => [p.trackId, p.reason]));
    expect(reasons[a.id]).toBe('Completed 3 times in the last 30 days');
    expect(reasons[b.id]).toBe('Completed once in the last 30 days');
  });

  test('limit keeps the top songs', () => {
    const ts = Array.from({ length: 10 }, () => track());
    const h = ts.flatMap((t, i) => Array.from({ length: i + 1 }, () => listen(t.id, DAY)));
    const r = onRepeatMix(ts, h, { limit: 3 }, seededRng(1), NOW);
    expect(ids(r.tracks).sort()).toEqual(ids(ts.slice(7)).sort());
    expect(r.eligibleCount).toBe(10);
  });
});

describe('dailyMixtape', () => {
  const lib = syntheticLibrary(800, { seed: 12 });
  const history = syntheticHistory(lib, 400, NOW, { seed: 13 });
  const ctx = { learnFromHistory: true };
  const day = localDay(NOW);

  test('10 songs, stable across the day, catalog order and later listens', () => {
    const morning = dailyMixtape(lib, history, ctx, { accountId: 'acc', now: day.start + 8 * HOUR });
    const evening = dailyMixtape([...lib].reverse(), [...history, listen(lib[0].id, 0)], ctx, { accountId: 'acc', now: day.start + 20 * HOUR });
    expect(morning.result.tracks).toHaveLength(10);
    expect(evening.result.songIds).toEqual(morning.result.songIds);
    expect(morning.dayKey).toBe(day.key);
  });

  test('changes with the day and the account', () => {
    const today = dailyMixtape(lib, history, ctx, { accountId: 'acc', now: NOW }).result.songIds;
    expect(dailyMixtape(lib, history, ctx, { accountId: 'acc', now: NOW + DAY }).result.songIds).not.toEqual(today);
    expect(dailyMixtape(lib, history, ctx, { accountId: 'other', now: NOW }).result.songIds).not.toEqual(today);
  });

  test('learning off still works (library variety)', () => {
    const r = dailyMixtape(lib, history, { learnFromHistory: false }, { accountId: 'acc', now: NOW });
    expect(r.result.tracks).toHaveLength(10);
    expect(r.result.preview.every((p) => p.reason === 'Library variety' || p.reason === 'Favorite')).toBe(true);
  });

  test('localDay key format', () => {
    expect(day.key).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(day.start).toBeLessThanOrEqual(NOW);
    expect(NOW - day.start).toBeLessThan(DAY + HOUR);
  });
});

describe('shared catalog structures (profiles, id map, spacing groups, listening)', () => {
  // CJK, Korean, accented and blank artist/album names exercise every spacing-key path.
  const NAMES = ['夜に駆ける', '봄날', 'Beyoncé', 'Sigur Rós', '月亮代表我的心', '사랑했나봐', ''];
  const base = syntheticLibrary(3000, { seed: 21 }).map((t, i) => {
    if (i % 5 !== 0) return t;
    const name = NAMES[i % NAMES.length];
    return { ...t, title: `${name} ${i}`, artist: name, albumArtist: name, album: i % 3 ? `${name} アルバム` : 'Unknown Album', languages: i % 2 ? ['ja'] : ['ko'] };
  });
  // Duplicate ids: first occurrence wins.
  const lib = [...base, { ...base[10], title: 'duplicate' }, { ...base[20], title: 'duplicate' }];
  const history = syntheticHistory(lib, 1500, NOW, { seed: 22 });
  const copy = () => lib.map((t) => ({ ...t, genres: [...t.genres] }));
  const modes = ['discovery', 'similar', 'favorites', 'rediscover', 'unplayed', 'random'] as const;

  test('repeated mixes over the same arrays equal mixes over fresh copies, seed for seed', () => {
    for (let k = 0; k < 36; k++) {
      const mode = modes[k % modes.length];
      const options = {
        mode, limit: [10, 50, 200][k % 3], variety: (k * 17) % 101, avoidRecent: k % 2 === 0,
        played: (['all', 'unplayed', 'played'] as const)[k % 3],
        ...(mode === 'similar' ? { seedTrackId: lib[(k * 97) % lib.length].id } : {}),
        ...(k % 4 === 0 ? { genre: 'Rock' } : {}),
      };
      const h = k % 3 === 2 ? history.slice(0, 700) : history;
      // Listening decays with `now`; a changing clock must never reuse an older model.
      const now = NOW + (k % 4) * 3 * DAY;
      const cached = mix(lib, h, options, seededRng(k), now);
      const again = mix(lib, h, options, seededRng(k), now);
      const fresh = mix(copy(), h.map((e) => ({ ...e })), options, seededRng(k), now);
      expect(again).toEqual(cached);
      expect(cached).toEqual(fresh);
      const ctx = { learnFromHistory: k % 5 !== 0, includeServerPlays: k % 2 === 0 ? undefined : false };
      expect(runMix(lib, h, options, ctx, seededRng(k), now)).toEqual(runMix(copy(), [...h], options, ctx, seededRng(k), now));
    }
  }, 60_000);

  test('daily mixtape and history evidence are reused without changing results', () => {
    const ctx = { learnFromHistory: true };
    for (let d = 0; d < 3; d++) {
      const now = NOW + d * DAY;
      const a = dailyMixtape(lib, history, ctx, { accountId: 'acct', now, limit: 30 });
      const b = dailyMixtape(lib, history, ctx, { accountId: 'acct', now, limit: 30 });
      const c = dailyMixtape(copy(), [...history], ctx, { accountId: 'acct', now, limit: 30 });
      expect(b).toEqual(a);
      expect(c).toEqual(a);
    }
    const withServer = lib.map((t, i) => (i % 7 === 0 ? { ...t, playedAt: NOW - i * HOUR } : t));
    expect(historyFor(withServer, history, ctx)).toBe(historyFor(withServer, history, ctx));
    expect(historyFor(withServer, history, ctx)).toEqual(historyFor([...withServer], history, ctx));
  }, 60_000);

  test('a catalog array that grows is re-profiled', () => {
    const grown = lib.slice(0, 200);
    expect(mix(grown, [], { mode: 'discovery', limit: 200 }, seededRng(1), NOW).eligibleCount).toBe(200);
    grown.push(track({ starred: true }));
    expect(mix(grown, [], { mode: 'favorites', limit: 200 }, seededRng(1), NOW).songIds).toContain(grown[200].id);
  });
});
