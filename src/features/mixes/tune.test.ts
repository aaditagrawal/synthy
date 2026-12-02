import { describe, expect, test } from 'bun:test';

import type { MixTrack } from '@/mixes/types';

import {
  activeFilterCount,
  applyPersonalization,
  clearFilters,
  decadeFacets,
  describeOptions,
  genreFacets,
  initialTune,
  mixMessage,
  sameOptions,
  setGenre,
  setLength,
  setMode,
  setPlayed,
  setSeed,
  setVariety,
  setYearRange,
} from './tune';

const track = (id: string, year: number, genres: string[]): MixTrack => ({
  id,
  title: id,
  artist: 'A',
  albumArtist: 'A',
  album: 'X',
  albumId: 'x',
  artistId: 'a',
  year,
  genres,
  duration: 200,
  starred: false,
  playCount: 0,
  playedAt: null,
  rating: 0,
  explicit: false,
});

describe('tune state', () => {
  test('initial with seed opens Similar', () => {
    const s = initialTune('song1');
    expect(s.options.mode).toBe('similar');
    expect(s.options.seedTrackId).toBe('song1');
    expect(s.options.limit).toBe(50);
    expect(s.options.variety).toBe(35);
    expect(s.options.avoidRecent).toBe(true);
  });
  test('every change bumps the version; no-ops do not', () => {
    let s = initialTune();
    s = setLength(s, 100);
    expect(s.version).toBe(1);
    expect(setLength(s, 100)).toBe(s);
    expect(setLength(s, 33)).toBe(s);
    s = setVariety(s, 140);
    expect(s.options.variety).toBe(100);
    expect(s.version).toBe(2);
  });
  test('switching to a history mode resets the Played filter (b.12)', () => {
    let s = setPlayed(initialTune(), 'played');
    expect(s.options.played).toBe('played');
    s = setMode(s, 'unplayed');
    expect(s.options.played).toBe('all');
    // choosing a Played filter while in a history mode moves back to Discovery
    s = setPlayed(s, 'unplayed');
    expect(s.options.mode).toBe('discovery');
  });
  test('leaving Similar drops the seed; setSeed enters Similar', () => {
    let s = initialTune('x');
    s = setMode(s, 'random');
    expect(s.options.seedTrackId).toBeUndefined();
    s = setSeed(s, 'y');
    expect(s.options.mode).toBe('similar');
    expect(s.options.seedTrackId).toBe('y');
  });
  test('year range normalizes order and clears', () => {
    let s = setYearRange(initialTune(), 1999, 1990);
    expect([s.options.fromYear, s.options.toYear]).toEqual([1990, 1999]);
    expect(describeOptions(s.options)).toBe('Discovery · 50 songs · 1990s');
    s = setYearRange(s, null, null);
    expect(s.options.fromYear).toBeUndefined();
  });
  test('clearFilters and counts', () => {
    let s = setGenre(initialTune(), 'Rock');
    s = setYearRange(s, 1980, 1989);
    s = setVariety(s, 80);
    expect(activeFilterCount(s.options)).toBe(3);
    s = clearFilters(s);
    expect(activeFilterCount(s.options)).toBe(0);
    expect(s.options.genre).toBeUndefined();
  });
  test('learning off resets history modes', () => {
    const s = applyPersonalization(setMode(initialTune(), 'rediscover'), false);
    expect(s.options.mode).toBe('discovery');
    const same = initialTune();
    expect(applyPersonalization(same, false)).toBe(same);
  });
  test('sameOptions', () => {
    const a = initialTune().options;
    expect(sameOptions(a, { ...a })).toBe(true);
    expect(sameOptions(a, { ...a, genre: 'Pop' })).toBe(false);
  });
});

describe('facets', () => {
  const tracks = [track('1', 1991, ['Rock', 'Pop']), track('2', 1995, ['rock']), track('3', 2004, ['Jazz']), track('4', 0, [])];
  test('genres counted case-insensitively', () => {
    expect(genreFacets(tracks)).toEqual([
      { value: 'Rock', count: 2 },
      { value: 'Jazz', count: 1 },
      { value: 'Pop', count: 1 },
    ]);
  });
  test('decades skip unknown years', () => {
    expect(decadeFacets(tracks)).toEqual([
      { decade: 1990, label: '1990s', count: 2 },
      { decade: 2000, label: '2000s', count: 1 },
    ]);
  });
});

describe('messages (b.10 strings)', () => {
  const o = initialTune().options;
  const ctx = { personalized: true, catalogSize: 10 };
  test('variants', () => {
    expect(mixMessage(o, { tracks: [] }, ctx)).toBe('No songs match. Try widening the filters.');
    expect(mixMessage({ ...o, mode: 'rediscover' }, { tracks: [] }, ctx)).toBe('No older listens match. Try another mix.');
    expect(mixMessage({ ...o, mode: 'favorites' }, { tracks: [] }, ctx)).toBe('No favorites match these filters.');
    expect(mixMessage({ ...o, mode: 'similar' }, null, ctx)).toBe('Choose a song to start from.');
    expect(mixMessage(o, null, { ...ctx, catalogSize: 0 })).toBe('Your library is empty. Sync your server to make a mix.');
    expect(mixMessage(o, null, { ...ctx, error: true })).toBe('This mix could not be made. Try again.');
    expect(mixMessage({ ...o, mode: 'unplayed' }, null, { ...ctx, personalized: false })).toContain('Personalized mixes');
    expect(mixMessage(o, { tracks: [track('1', 2000, [])] }, ctx)).toBeNull();
  });
});
