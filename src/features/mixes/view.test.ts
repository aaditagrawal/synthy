import { describe, expect, test } from 'bun:test';

import { MIX_MESSAGES } from '@/mixes/engine';
import { buildPresets, GRADIENT_KEYS, PRESETS } from '@/mixes/presets';
import { mixOptions, type MixTrack } from '@/mixes/types';

import { debounce, runWhenIdle } from './idle';
import { setGenre, setMode, setLength, tuneOptions } from './tune';
import {
  gradientFor,
  MIX_TILE_GRADIENTS,
  modeDisabled,
  presetLocked,
  presetLockMessage,
  presetSections,
  previewRows,
  shortReason,
  previewSummary,
  seedLabel,
  stepYear,
  tunedMixId,
  tunedMixTitle,
  varietyFromX,
  varietyLabels,
  yearBounds,
  yearRangeLabel,
} from './view';

function track(id: string, over: Partial<MixTrack> = {}): MixTrack {
  return {
    id,
    title: `Song ${id}`,
    artist: `Artist ${id}`,
    albumArtist: '',
    album: 'Album',
    albumId: 'al',
    artistId: 'ar',
    year: 2001,
    genres: ['Rock'],
    duration: 200,
    starred: false,
    playCount: 0,
    playedAt: null,
    rating: 0,
    explicit: false,
    ...over,
  };
}

describe('gradients', () => {
  test('every engine gradient key has a two-stop pair', () => {
    for (const k of GRADIENT_KEYS) {
      expect(MIX_TILE_GRADIENTS[k]).toHaveLength(2);
      expect(gradientFor(k)).toBe(MIX_TILE_GRADIENTS[k]);
    }
  });
});

describe('presetSections', () => {
  test('groups core, decade and genre in order and drops empty groups', () => {
    const tracks = Array.from({ length: 12 }, (_, i) => track(`t${i}`, { year: 1995, genres: ['Jazz'] }));
    const sections = presetSections(buildPresets(tracks));
    expect(sections.map((s) => s.key)).toEqual(['core', 'decade', 'genre']);
    expect(sections[1].presets[0].title).toBe('1990s mix');
    expect(sections[2].presets[0].title).toBe('Jazz mix');
    expect(presetSections(PRESETS).map((s) => s.key)).toEqual(['core']);
  });

  test('personal presets lock with honest copy when learning is off', () => {
    const onRepeat = PRESETS.find((p) => p.id === 'on-repeat')!;
    const mixtape = PRESETS.find((p) => p.id === 'mixtape')!;
    expect(presetLocked(onRepeat, false)).toBe(true);
    expect(presetLocked(onRepeat, true)).toBe(false);
    expect(presetLocked(mixtape, false)).toBe(false);
    expect(presetLockMessage(onRepeat, false)).toBe(MIX_MESSAGES.learningOff);
    expect(presetLockMessage(onRepeat, true)).toBeNull();
  });

  test('history modes are disabled only with learning off', () => {
    expect(modeDisabled('unplayed', false)).toBe(true);
    expect(modeDisabled('rediscover', false)).toBe(true);
    expect(modeDisabled('discovery', false)).toBe(false);
    expect(modeDisabled('unplayed', true)).toBe(false);
  });
});

describe('previewRows', () => {
  const tracks = Array.from({ length: 9 }, (_, i) => track(`t${i}`));
  test('first six rows with engine reasons and Similar match %', () => {
    const rows = previewRows({
      tracks,
      preview: tracks.map((t, i) => ({ trackId: t.id, reason: 'Shared artist', similarity: i === 0 ? 81.6 : undefined })),
    });
    expect(rows).toHaveLength(6);
    expect(rows[0]).toMatchObject({ trackId: 't0', title: 'Song t0', artist: 'Artist t0', reason: 'Shared artist', match: '82% match' });
    expect(rows[1].match).toBeNull();
    expect(new Set(rows.map((r) => r.key)).size).toBe(6);
  });
  test('missing reasons stay empty, never invented; null result gives no rows', () => {
    expect(previewRows({ tracks: tracks.slice(0, 2), preview: [] }).map((r) => r.reason)).toEqual(['', '']);
    expect(previewRows(null)).toEqual([]);
  });
  test('falls back to album artist when the track artist is blank', () => {
    expect(previewRows({ tracks: [track('x', { artist: '', albumArtist: 'AA' })], preview: [] })[0].artist).toBe('AA');
  });
  test('summary', () => {
    expect(previewSummary({ tracks: tracks.slice(0, 1), eligibleCount: 1 })).toBe('1 song');
    expect(previewSummary({ tracks, eligibleCount: 1240 })).toBe('9 songs · 1,240 match');
    expect(previewSummary({ tracks: [], eligibleCount: 0 })).toBeNull();
  });
});

describe('titles and labels', () => {
  test('seed label (b.9)', () => {
    expect(seedLabel({ title: 'Starboy' })).toBe('Like Starboy');
    expect(seedLabel(null)).toBeNull();
  });
  test('tuned mix title / id', () => {
    expect(tunedMixTitle(mixOptions({ mode: 'similar', seedTrackId: 's' }), { title: 'Starboy' })).toBe('Mix like Starboy');
    expect(tunedMixTitle(mixOptions({ mode: 'similar' }), null)).toBe('Similar mix');
    expect(tunedMixTitle(mixOptions({ mode: 'discovery', genre: 'Rock' }), null)).toBe('Rock discovery mix');
    expect(tunedMixTitle(mixOptions({ mode: 'random', fromYear: 1990, toYear: 1999 }), null)).toBe('1990s random mix');
    expect(tunedMixTitle(mixOptions({ mode: 'favorites' }), null)).toBe('Favorites mix');
    expect(tunedMixId(mixOptions({ mode: 'similar', seedTrackId: 's1' }))).toContain('s1');
  });
  test('variety labels per mode', () => {
    expect(varietyLabels('similar')).toEqual(['Close', 'Wide']);
    expect(varietyLabels('discovery')).toEqual(['Familiar', 'Explore']);
  });
  test('year range label', () => {
    expect(yearRangeLabel({})).toBeNull();
    expect(yearRangeLabel({ fromYear: 1990, toYear: 1999 })).toBe('1990s');
    expect(yearRangeLabel({ fromYear: 1995, toYear: 2004 })).toBe('1995–2004');
    expect(yearRangeLabel({ fromYear: 2001, toYear: 2001 })).toBe('2001');
    expect(yearRangeLabel({ fromYear: 2001 })).toBe('From 2001');
    expect(yearRangeLabel({ toYear: 2001 })).toBe('Until 2001');
  });
});

describe('variety fader + year steppers', () => {
  test('x to snapped value, clamped', () => {
    expect(varietyFromX(0, 200)).toBe(0);
    expect(varietyFromX(200, 200)).toBe(100);
    expect(varietyFromX(71, 200)).toBe(35);
    expect(varietyFromX(-20, 200)).toBe(0);
    expect(varietyFromX(500, 200)).toBe(100);
    expect(varietyFromX(50, 0)).toBe(0);
  });
  test('year bounds ignore unknown years', () => {
    expect(yearBounds([{ year: 0 }, { year: 1987 }, { year: 2020 }, { year: -1 }])).toEqual({ min: 1987, max: 2020 });
    expect(yearBounds([{ year: 0 }])).toBeNull();
  });
  test('stepYear keeps from ≤ until within bounds', () => {
    const b = { min: 1980, max: 2020 };
    expect(stepYear({}, 'from', 1, b)).toEqual({ from: 1981, to: 2020 });
    expect(stepYear({}, 'from', -1, b)).toEqual({ from: 1980, to: 2020 });
    expect(stepYear({ fromYear: 2000, toYear: 2000 }, 'from', 1, b)).toEqual({ from: 2000, to: 2000 });
    expect(stepYear({ fromYear: 2000, toYear: 2000 }, 'to', -1, b)).toEqual({ from: 2000, to: 2000 });
    expect(stepYear({ fromYear: 2000, toYear: 2019 }, 'to', 5, b)).toEqual({ from: 2000, to: 2020 });
  });
});

describe('tuneOptions', () => {
  test('returns the same object when nothing changed', () => {
    const o = mixOptions({ mode: 'discovery' });
    expect(tuneOptions(o, (s) => setMode(s, 'discovery'))).toBe(o);
    expect(tuneOptions(o, (s) => setLength(s, 50))).toBe(o);
  });
  test('applies a transition and drops cleared keys', () => {
    const o = mixOptions({ mode: 'discovery', genre: 'Rock' });
    const next = tuneOptions(o, (s) => setGenre(s, null));
    expect(next).not.toBe(o);
    expect('genre' in next).toBe(false);
    expect(tuneOptions(o, (s) => setLength(s, 20)).limit).toBe(20);
  });
});

describe('idle helpers', () => {
  test('runWhenIdle resolves and rejects', async () => {
    expect(await runWhenIdle(() => 42)).toBe(42);
    await expect(
      runWhenIdle(() => {
        throw new Error('x');
      }),
    ).rejects.toThrow('x');
  });
  test('debounce runs once per burst and can cancel', async () => {
    let n = 0;
    const d = debounce(() => n++, 5);
    d();
    d();
    d();
    await new Promise((r) => setTimeout(r, 20));
    expect(n).toBe(1);
    d();
    d.cancel();
    await new Promise((r) => setTimeout(r, 20));
    expect(n).toBe(1);
  });
});

describe('tuner flow over a 2,000-song library', () => {
  test('preview, option change invalidates, Play reuses the same prepared result', async () => {
    const { MixSession } = await import('@/mixes/session');
    const { runMix } = await import('@/mixes/engine');
    const { syntheticLibrary, syntheticHistory } = await import('@/mixes/synthetic');
    const now = Date.UTC(2026, 9, 25, 12);
    const lib = syntheticLibrary(2000, { seed: 3 });
    const history = syntheticHistory(lib, 500, now, { seed: 4 });
    const session = new MixSession(mixOptions({ mode: 'discovery' }), true);
    const compute = (o: Parameters<typeof runMix>[2]) => runMix(lib, history, o, { learnFromHistory: true });

    const t0 = performance.now();
    const first = await session.build(compute);
    expect(performance.now() - t0).toBeLessThan(500);
    expect(first.status).toBe('ready');
    if (first.status !== 'ready') return;
    const rows = previewRows(first.prepared.result);
    expect(rows).toHaveLength(6);
    expect(rows.every((r) => r.reason.length > 0)).toBe(true);
    expect(session.forSave().ok).toBe(true);

    const play = await session.build(compute, { autoplay: true });
    expect(play.status === 'ready' && play.prepared === first.prepared).toBe(true);

    const next = tuneOptions(session.getState().options, (s) => setLength(s, 20));
    session.reset(next);
    expect(session.preparedFor()).toBeNull();
    expect(session.forSave().ok).toBe(false);
    const second = await session.build(compute);
    expect(second.status === 'ready' && second.prepared.result.tracks.length).toBe(20);
  });
});

describe('shortReason', () => {
  test('long engine reasons get compact pill copy; others pass through', () => {
    expect(shortReason('Not in saved listening history')).toBe('Not in your history');
    expect(shortReason('Favorite')).toBe('Favorite');
    expect(shortReason('')).toBe('');
  });
});
