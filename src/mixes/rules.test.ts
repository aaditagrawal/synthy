import { describe, expect, test } from 'bun:test';

import { createMixRule, describeRule, deserializeRule, MixRuleValidationError, ruleFromOptions, serializeRule, startRule, validateRule } from './index';
import { seededRng } from './rng';
import { syntheticLibrary } from './synthetic';
import { DAY, mixOptions, SOURCE_DOWNLOADED, type MixTrack } from './types';
import { runMix } from './engine';

const now = 1_800_000_000_000;
const base = syntheticLibrary(1)[0];
const track = (id: string, extra: Partial<MixTrack> = {}): MixTrack => ({
  ...base, id, title: id, artist: id, albumArtist: id, accountId: 'A', musicFolderId: 'one',
  year: 1995, genres: ['Rock'], starred: true, playCount: 0, playedAt: null, ...extra,
});
const ctx = {
  learnFromHistory: true,
  scope: { accountId: 'A', musicFolderId: null, offline: false, readyIds: new Set<string>() },
};

describe('MixRule model', () => {
  test('defaults and Tune conversion preserve the recipe, not the generated queue', () => {
    const r = createMixRule({ id: 'rule', name: ' Road songs ' });
    expect(r).toMatchObject({ version: 1, id: 'rule', name: 'Road songs', mode: 'discovery', limit: 50,
      sort: 'mix', order: 'asc', variety: 35, avoidRecent: true,
      filters: { genres: [], decades: [], played: 'all', favoritesOnly: false, source: { kind: 'library', musicFolderId: null } } });
    const converted = ruleFromOptions('Offline', mixOptions({ mode: 'random', genre: 'Rock', fromYear: 1990, toYear: 2000,
      sourceId: SOURCE_DOWNLOADED, limit: 20, sort: 'title', order: 'desc', played: 'played' }), { musicFolderId: 'one' }, 'offline');
    expect(converted).toMatchObject({ id: 'offline', mode: 'random', sort: 'title', order: 'desc', limit: 20,
      filters: { genres: ['rock'], fromYear: 1990, toYear: 2000, played: 'played', source: { kind: 'downloaded', musicFolderId: 'one' } } });
    expect(serializeRule(converted)).not.toContain('songIds');
  });

  test('serialization is versioned, detached and stable across key and set ordering', () => {
    const a = createMixRule({ id: 'a', name: 'Rules', filters: { genres: ['Rock', ' POP ', 'rock'], decades: [2000, 1990, 2000] } });
    const b = { ...a, filters: { ...a.filters, genres: ['pop', 'rock'], decades: [1990, 2000] } };
    expect(serializeRule(a)).toBe(serializeRule(b));
    const parsed = deserializeRule(serializeRule(a));
    expect(parsed).toEqual(a);
    expect(parsed).not.toBe(a);
    expect(parsed.filters.genres).not.toBe(a.filters.genres);
    expect(JSON.parse(serializeRule(a)).version).toBe(1);
  });

  test('numeric music-folder ids serialize canonically and still match scoped tracks', () => {
    const r = createMixRule({ id: 'numeric', name: 'Folder', filters: { source: { musicFolderId: 7 } } });
    expect(r.filters.source.musicFolderId).toBe('7');
    expect(startRule(r, [track('yes', { musicFolderId: 7 }), track('no', { musicFolderId: 8 })], [],
      { ...ctx, scope: { ...ctx.scope, musicFolderId: 7 } }).result.songIds).toEqual(['yes']);
  });

  test('server seed ids remain opaque through serialization and Start', () => {
    const id = 'Ｓeed';
    const r = createMixRule({ name: 'Similar', mode: 'similar', seedTrackId: id });
    expect(deserializeRule(serializeRule(r)).seedTrackId).toBe(id);
    expect(startRule(r, [track(id), track('other')], [], ctx).result.songIds).toEqual(['other']);
  });

  test('unknown fields never enter persisted rules', () => {
    const r = validateRule({ ...createMixRule({ name: 'Safe' }), token: 'private', tracks: [base], url: 'secret' });
    expect(serializeRule(r)).not.toContain('private');
    expect(serializeRule(r)).not.toContain('secret');
    expect(serializeRule(r)).not.toContain('tracks');
  });

  test('rejects malformed data and unknown versions without silently widening filters', () => {
    const r = createMixRule({ id: 'r', name: 'Valid' });
    const invalid: unknown[] = [null, [], { ...r, version: 2 }, { ...r, name: '' }, { ...r, name: 'Two\nlines' },
      { ...r, mode: 'sonic' }, { ...r, mode: 'similar' }, { ...r, limit: 201 }, { ...r, limit: 1.5 },
      { ...r, variety: NaN }, { ...r, avoidRecent: 'true' }, { ...r, sort: 'bpm' }, { ...r, order: 'random' },
      { ...r, filters: { ...r.filters, genres: 'Rock' } }, { ...r, filters: { ...r.filters, decades: [1991] } },
      { ...r, filters: { ...r.filters, fromYear: 2020, toYear: 2000 } },
      { ...r, filters: { ...r.filters, fromYear: 0 } },
      { ...r, mode: 'unplayed', filters: { ...r.filters, played: 'played' } },
      { ...r, filters: { ...r.filters, source: { kind: 'downloaded', musicFolderId: null, sourceId: 'stream' } } },
    ];
    for (const value of invalid) expect(() => validateRule(value)).toThrow(MixRuleValidationError);
    expect(() => deserializeRule('{')).toThrow(MixRuleValidationError);
    expect(() => deserializeRule('{"version":2}')).toThrow(MixRuleValidationError);
  });

  test('description states the upper bound, filters, source and order without analysis claims', () => {
    const r = createMixRule({ name: 'Familiar', mode: 'similar', seedTrackId: 'seed', sort: 'playCount', order: 'desc',
      filters: { genres: ['Rock'], decades: [1990], favoritesOnly: true, source: { kind: 'downloaded', musicFolderId: 'one' } } });
    const copy = describeRule(r);
    for (const part of ['Shared metadata', 'up to 50 songs', 'rock', '1990s', 'favorites only', 'downloaded songs only',
      'music folder one', 'Server play count, descending']) expect(copy).toContain(part);
    expect(copy).not.toMatch(/\n|acoustic|BPM|mood|AI|never played/u);
  });
});

describe('explicit rule Start', () => {
  test('genre and decade choices are OR within their group and AND with year/favorites filters', () => {
    const r = createMixRule({ name: 'Strict', mode: 'random', filters: { genres: ['Rock', 'Pop'], decades: [1990, 2000],
      fromYear: 1995, toYear: 2001, favoritesOnly: true } });
    const tracks = [track('rock'), track('pop', { genres: ['Pop'], year: 2001 }), track('old', { year: 1990 }),
      track('jazz', { genres: ['Jazz'] }), track('unknown', { year: 0 }), track('late', { year: 2002 }),
      track('not-liked', { starred: false })];
    const outcome = startRule(r, tracks, [], ctx, seededRng(1), now);
    expect(outcome.result.songIds.sort()).toEqual(['pop', 'rock']);
    expect(outcome.result.eligibleCount).toBe(2);
  });

  test('no match stays empty rather than widening any filter', () => {
    const r = createMixRule({ name: 'Strict', filters: { decades: [1980] } });
    const outcome = startRule(r, [track('nineties')], [], ctx, seededRng(1), now);
    expect(outcome.result.songIds).toEqual([]);
    expect(outcome.message).toBe('No songs match. Try widening the filters.');
  });

  test('offline and downloaded-only rules accept READY files only within the account/folder', () => {
    const r = createMixRule({ name: 'Offline', mode: 'random', filters: { source: { kind: 'downloaded', musicFolderId: 'one' } } });
    const tracks = [track('same', { accountId: 'B' }), track('same'), track('queued'), track('other', { musicFolderId: 'two' }),
      track('unknown', { accountId: undefined })];
    const scope = { ...ctx.scope, readyIds: new Set(['same', 'other', 'unknown']) };
    for (const offline of [false, true]) {
      const outcome = startRule(r, tracks, [], { ...ctx, scope: { ...scope, offline } }, seededRng(2), now);
      expect(outcome.result.songIds).toEqual(['same']);
      expect(outcome.result.tracks[0].accountId).toBe('A');
      expect(outcome.result.tracks[0].sources).toEqual([SOURCE_DOWNLOADED]);
      expect(outcome.sourceId).toBe(SOURCE_DOWNLOADED);
    }
    const all = createMixRule({ name: 'Library', mode: 'random' });
    expect(startRule(all, tracks, [], { ...ctx, scope: { ...scope, offline: true, musicFolderId: 'one' } }).result.songIds).toEqual(['same']);
  });

  test('saved and current music folders intersect, never replace one another', () => {
    const r = createMixRule({ name: 'Folder one', filters: { source: { musicFolderId: 'one' } } });
    const outcome = startRule(r, [track('one'), track('two', { musicFolderId: 'two' })], [],
      { ...ctx, scope: { ...ctx.scope, musicFolderId: 'two' } });
    expect(outcome.result.songIds).toEqual([]);
  });

  test('offline Similar may use a streaming seed from the same account/folder as metadata', () => {
    const r = createMixRule({ name: 'Similar', mode: 'similar', seedTrackId: 'seed', filters: { genres: ['Rock'] } });
    const tracks = [track('seed', { genres: ['Pop'], artist: 'Band' }), track('ready', { artist: 'Band' }), track('partial', { artist: 'Band' })];
    const offline = { ...ctx, scope: { ...ctx.scope, offline: true, readyIds: new Set(['ready']) } };
    expect(startRule(r, tracks, [], offline).result.songIds).toEqual(['ready']);
    tracks[0] = { ...tracks[0], accountId: 'B' };
    expect(startRule(r, tracks, [], offline).result.songIds).toEqual([]);
  });

  test.each(['random', 'discovery'] as const)('%s field sorting selects before the limit across more than 200 eligible songs', (mode) => {
    const r = createMixRule({ name: 'Most played', mode, sort: 'playCount', order: 'desc', limit: 20 });
    const tracks = Array.from({ length: 501 }, (_, i) => track(`t${i}`, { playCount: i }));
    const outcome = startRule(r, tracks, [], ctx, seededRng(3), now);
    expect(outcome.result.songIds).toEqual(Array.from({ length: 20 }, (_, i) => `t${500 - i}`));
    expect(outcome.result.eligibleCount).toBe(501);
  });

  test('unknown years and last-played timestamps sort last in both directions; ties use ids', () => {
    for (const sort of ['year', 'lastPlayed'] as const) for (const order of ['asc', 'desc'] as const) {
      const r = createMixRule({ name: 'Ordered', mode: 'random', sort, order });
      const tracks = [track('unknown', { year: 0, playedAt: null }), track('b', { playedAt: now }), track('a', { playedAt: now })];
      expect(startRule(r, tracks, [], ctx).result.songIds).toEqual(['a', 'b', 'unknown']);
    }
  });

  test('played-state filters and learning/demo guards stay honest', () => {
    const r = createMixRule({ name: 'Unheard', mode: 'random', filters: { played: 'unplayed' } });
    const tracks = [track('heard', { playedAt: now - DAY }), track('unheard')];
    expect(startRule(r, tracks, [], ctx).result.songIds).toEqual(['unheard']);
    expect(startRule(r, tracks, [], { ...ctx, learnFromHistory: false }).message)
      .toBe('Turn on Learn from listening to use history-based mixes.');
    expect(startRule(r, tracks, [], { ...ctx, demo: true }).result.songIds).toEqual([]);
  });

  test('saving Tune options preserves full-library listening weights before hard rule eligibility', () => {
    const options = mixOptions({ mode: 'discovery', genre: 'Rock', limit: 3 });
    const r = ruleFromOptions('Rock mix', options);
    const tracks = Array.from({ length: 10 }, (_, i) => track(`rock${i}`, { artist: `Band ${i}` }));
    tracks.push(track('heard-jazz', { artist: 'Band 1', genres: ['Jazz'] }));
    const history = Array.from({ length: 20 }, (_, i) => ({ trackId: 'heard-jazz', completed: true, skipped: false,
      listenedMs: 200_000, endReason: 'ended', playedAt: now - (i + 1) * DAY }));
    for (let seed = 0; seed < 25; seed++) {
      const tuned = runMix(tracks, history, options, ctx, seededRng(seed), now);
      const saved = startRule(r, tracks, history, ctx, seededRng(seed), now);
      expect(saved.result).toEqual(tuned.result);
    }
  });

  test('a started queue stays stable when inputs/rules change; the next explicit Start re-evaluates', () => {
    const r = createMixRule({ name: 'Favorites', mode: 'favorites', sort: 'title' });
    const tracks = [track('first', { genres: ['Rock'] }), track('second', { starred: false })];
    const started = startRule(r, tracks, [], ctx, seededRng(4), now);
    tracks[0].starred = false;
    tracks[0].title = 'Changed';
    tracks[1].starred = true;
    r.limit = 1;
    expect(started.result.songIds).toEqual(['first']);
    expect(started.result.tracks[0].title).toBe('first');
    expect(started.rule.limit).toBe(50);
    expect(startRule(r, tracks, [], ctx, seededRng(4), now + 1).result.songIds).toEqual(['second']);
  });
});
