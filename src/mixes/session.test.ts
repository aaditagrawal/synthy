import { describe, expect, test } from 'bun:test';

import { emptyMixResult, MIX_MESSAGES, runMix, type MixOutcome } from './engine';
import { seededRng } from './rng';
import { MixSession, optionsEqual } from './session';
import { syntheticLibrary } from './synthetic';
import { mixOptions } from './types';

const lib = syntheticLibrary(300, { seed: 1 });
const compute = (o: Parameters<typeof runMix>[2]): MixOutcome => runMix(lib, [], o, { learnFromHistory: true }, seededRng(1), 0);

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe('MixSession', () => {
  test('preview then play reuses the same ordered result', async () => {
    const s = new MixSession({ mode: 'discovery', limit: 20 });
    const preview = await s.build(compute);
    expect(preview.status).toBe('ready');
    let calls = 0;
    const play = await s.build((o) => {
      calls++;
      return compute(o);
    }, { autoplay: true });
    expect(calls).toBe(0);
    expect(play).toMatchObject({ status: 'ready', autoplay: true });
    if (play.status === 'ready' && preview.status === 'ready') expect(play.prepared.result.songIds).toEqual(preview.prepared.result.songIds);
  });

  test('an old completion cannot revive a stale result after options change', async () => {
    const s = new MixSession({ mode: 'discovery', limit: 20 });
    const gate = deferred<MixOutcome>();
    const pending = s.build(() => gate.promise);
    await Promise.resolve();
    expect(s.getState().generating).toBe(true);
    s.configure({ limit: 50 });
    expect(s.getState().generating).toBe(false);
    gate.resolve(compute(mixOptions({ mode: 'discovery', limit: 20 })));
    expect(await pending).toEqual({ status: 'stale' });
    expect(s.getState().prepared).toBeNull();
    expect(s.preparedFor()).toBeNull();
  });

  test('invalidate (library/sources/history setting changed) bumps the version', async () => {
    const s = new MixSession({ mode: 'discovery', limit: 10 });
    await s.build(compute);
    const v = s.getState().version;
    expect(s.preparedFor()).not.toBeNull();
    s.invalidate();
    expect(s.getState().version).toBe(v + 1);
    expect(s.preparedFor()).toBeNull();
    expect(s.forSave()).toEqual({ ok: false, message: MIX_MESSAGES.saveBeforePreview });
  });

  test('autoplay requires the playback intent captured at start', async () => {
    const s = new MixSession({ mode: 'discovery', limit: 10 });
    const gate = deferred<MixOutcome>();
    const pending = s.build(() => gate.promise, { autoplay: true });
    s.notePlaybackIntent(); // user pressed Next meanwhile
    gate.resolve(compute(mixOptions({ mode: 'discovery', limit: 10 })));
    const out = await pending;
    expect(out).toMatchObject({ status: 'ready', autoplay: false });
  });

  test('empty results never autoplay and keep their message', async () => {
    const s = new MixSession({ mode: 'favorites' });
    const out = await s.build(() => ({ result: emptyMixResult(), message: MIX_MESSAGES.emptyFavorites }), { autoplay: true });
    expect(out).toMatchObject({ status: 'ready', autoplay: false });
    expect(s.getState().message).toBe(MIX_MESSAGES.emptyFavorites);
  });

  test('configure ignores no-op changes and resets hidden filters', () => {
    const s = new MixSession({ mode: 'discovery', played: 'played' });
    const v = s.getState().version;
    s.configure({ mode: 'discovery' });
    expect(s.getState().version).toBe(v);
    s.configure({ mode: 'unplayed' });
    expect(s.getState().options.played).toBe('all');
    expect(s.getState().version).toBe(v + 1);
    s.configure({}, false); // learning switched off
    expect(s.getState().version).toBe(v + 2);
  });

  test('errors surface the honest error copy', async () => {
    const s = new MixSession({ mode: 'discovery' });
    const out = await s.build(() => {
      throw new Error('boom');
    });
    expect(out).toEqual({ status: 'failed', message: MIX_MESSAGES.error });
    expect(s.getState()).toMatchObject({ generating: false, message: MIX_MESSAGES.error });
  });

  test('quick actions cancel a running preview and clear its busy flag', async () => {
    const s = new MixSession({ mode: 'discovery' });
    const gate = deferred<MixOutcome>();
    const pending = s.build(() => gate.promise);
    await Promise.resolve();
    expect(s.getState().generating).toBe(true);
    const quick = await s.quick(() => 'shuffled');
    expect(quick).toEqual({ status: 'ready', value: 'shuffled', autoplay: true });
    expect(s.getState().generating).toBe(false);
    gate.resolve(compute(mixOptions({ mode: 'discovery' })));
    expect(await pending).toEqual({ status: 'stale' });
  });

  test('subscribers see immutable snapshots', async () => {
    const s = new MixSession({ mode: 'discovery', limit: 5 });
    const seen: unknown[] = [];
    const off = s.subscribe(() => seen.push(s.getState()));
    const before = s.getState();
    await s.build(compute);
    off();
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(s.getState()).not.toBe(before);
  });

  test('optionsEqual compares every field', () => {
    expect(optionsEqual(mixOptions({ mode: 'discovery' }), mixOptions({ mode: 'discovery' }))).toBe(true);
    expect(optionsEqual(mixOptions({ mode: 'discovery' }), mixOptions({ mode: 'discovery', genre: 'Rock' }))).toBe(false);
  });
});
