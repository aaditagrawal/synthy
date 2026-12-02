import { describe, expect, test } from 'bun:test';

import { MAX_PERSISTED_ITEMS, parsePlayback, parseServerTime, remoteIsNewer, serializePlayback } from './persist';
import { assertInvariants, createIdGen, createQueue, setShuffle, skipTo } from './queue';

describe('persisted playback', () => {
  test('round-trips queue, shuffle permutation, modes and session without URLs', () => {
    const gen = createIdGen('p');
    let model = skipTo(createQueue(['a', 'b', 'c', 'a'], { contextId: 'al1' }, gen), 2);
    model = setShuffle(model, true, () => 0.3);
    const raw = serializePlayback({
      accountId: 'acc',
      model: { ...model, repeat: 'all' },
      positionSec: 42.5,
      context: { kind: 'album', id: 'al1', title: 'Album' },
      rate: 1.25,
      changedAt: 1000,
      session: { occurrenceId: model.items[0].occurrenceId, songId: 'c', startedAt: 5, listenedMs: 900, path: 'report', queued: false, stopSent: false },
      now: 2000,
    });
    expect(raw).not.toContain('http');
    const r = parsePlayback(raw, 'acc')!;
    assertInvariants(r.model);
    expect(r.model.items).toEqual(model.items);
    expect(r.model.original).toEqual(model.original);
    expect(r.model.index).toBe(model.index);
    expect(r.model.repeat).toBe('all');
    expect(r.positionSec).toBe(42.5);
    expect(r.rate).toBe(1.25);
    expect(r.context).toEqual({ kind: 'album', id: 'al1', title: 'Album' });
    expect(r.session?.listenedMs).toBe(900);
  });

  test('rejects other accounts, corrupt data and future versions', () => {
    const raw = serializePlayback({
      accountId: 'acc',
      model: createQueue(['a'], {}, createIdGen('x')),
      positionSec: 0,
      context: null,
      rate: 1,
      changedAt: 0,
      session: null,
    });
    expect(parsePlayback(raw, 'other')).toBeNull();
    expect(parsePlayback('{not json', 'acc')).toBeNull();
    expect(parsePlayback(JSON.stringify({ ...JSON.parse(raw), v: 99 }), 'acc')).toBeNull();
    expect(parsePlayback(null, 'acc')).toBeNull();
  });

  test('retains the selected occurrence and its neighbors deep in a large queue', () => {
    const ids = Array.from({ length: 30_000 }, (_, i) => `song-${i}`);
    const model = createQueue(ids, { startIndex: 21_654 }, createIdGen('large'));
    const restored = parsePlayback(serializePlayback({
      accountId: 'acc', model, positionSec: 36, context: null, rate: 1, changedAt: 0, session: null,
    }), 'acc')!;
    expect(restored.positionSec).toBe(36);
    expect(restored.model.items).toHaveLength(MAX_PERSISTED_ITEMS);
    expect(restored.model.items.slice(restored.model.index - 1, restored.model.index + 2))
      .toEqual(model.items.slice(model.index - 1, model.index + 2));
  });

  test('context is whitelisted and credentialed addresses are stripped', () => {
    const context = { kind: 'queue' as const, title: 'https://music.invalid/rest/stream?u=user&t=secret',
      token: 'must-not-be-persisted' };
    const raw = serializePlayback({ accountId: 'acc', model: createQueue(['a'], {}, createIdGen('x')),
      context, positionSec: 0, rate: 1, changedAt: 0, session: null });
    expect(raw).not.toContain('must-not-be-persisted');
    expect(raw).not.toContain('secret');
    expect(parsePlayback(raw, 'acc')?.context?.title).toBe('[address]');
  });

  test('sanitises garbage entries', () => {
    const r = parsePlayback(
      JSON.stringify({
        v: 1,
        accountId: 'acc',
        items: [['o1', 's1'], 'junk', [1, 2], ['o2', 's2', 7]],
        index: 'x',
        repeat: 'sometimes',
        context: { kind: 'nope', title: 'x' },
      }),
      'acc',
    )!;
    assertInvariants(r.model);
    expect(r.model.items).toEqual([
      { occurrenceId: 'o1', songId: 's1' },
      { occurrenceId: 'o2', songId: 's2' },
    ]);
    expect(r.model.repeat).toBe('off');
    expect(r.context).toBeNull();
  });
});

describe('remote queue offer', () => {
  const base = { clientName: 'beatly', localChangedAt: 10_000, localEmpty: false, sameContent: false };

  test('another client saved a newer queue', () => {
    expect(remoteIsNewer({ ...base, remoteChangedAt: 20_000, remoteChangedBy: 'NavidromeUI' })).toBe(true);
    expect(remoteIsNewer({ ...base, remoteChangedAt: 5_000, remoteChangedBy: 'NavidromeUI' })).toBe(false);
  });

  test('our own save is not offered back unless clearly newer', () => {
    expect(remoteIsNewer({ ...base, remoteChangedAt: 10_500, remoteChangedBy: 'beatly' })).toBe(false);
    expect(remoteIsNewer({ ...base, remoteChangedAt: 60_000, remoteChangedBy: 'beatly' })).toBe(true);
  });

  test('empty local queue takes any remote; identical content is never offered', () => {
    expect(remoteIsNewer({ ...base, localEmpty: true, remoteChangedAt: 1, remoteChangedBy: 'beatly' })).toBe(true);
    expect(remoteIsNewer({ ...base, sameContent: true, remoteChangedAt: 99_999, remoteChangedBy: 'x' })).toBe(false);
    expect(remoteIsNewer({ ...base, remoteChangedAt: 0, remoteChangedBy: 'x' })).toBe(false);
  });

  test('parseServerTime handles nanoseconds and Go zero time', () => {
    expect(parseServerTime('2026-10-25T10:44:05.61180503Z')).toBe(Date.UTC(2026, 9, 25, 10, 44, 5, 611));
    expect(parseServerTime('0001-01-01T00:00:00Z')).toBe(0);
    expect(parseServerTime('nope')).toBe(0);
  });
});
