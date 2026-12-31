import { expect, test } from 'bun:test';

import type { Live } from './devices';
import { RemoteVolume, volumeTarget, type VolumeFeedback } from './remoteVolume';

const session = (volume = 52): Live => ({
  me: 'phone', owner: 'tv', devices: [{ id: 'tv', name: 'Sonora TV', volume, app: 'Sonora', levelSeq: 1 }],
  outputs: ['tv'], epoch: 1, seq: 4, rev: 9, at: 5, playId: 'song', queue: 'a,b', index: 0, position: 0,
  duration: 200000, playing: true, rate: 1, title: '', artist: '', repeat: 'off', move: '', target: '',
  joining: false, start: 0, deadline: 0, problem: '', action: 'share',
});

function fixture(level?: number) {
  const calls: number[] = [];
  const hints: (VolumeFeedback | null)[] = [];
  let done!: (success: boolean) => void;
  let valid!: () => boolean;
  const client = {
    live: session(level),
    command(op: string, args: Record<string, string | number> = {}, current?: () => boolean) {
      expect(op).toBe('volume');
      expect(args.target).toBe('tv');
      calls.push(Number(args.volume));
      valid = current!;
      return new Promise<boolean>(resolve => { done = resolve; });
    },
  };
  let enabled = true;
  const keys = new RemoteVolume(() => enabled ? client : null, value => hints.push(value));
  const route = keys.sync()!;
  return {
    keys, route, client, hints, calls, valid: () => valid(),
    disconnect: () => { enabled = false; keys.sync(); },
    async finish(ok = true) {
      if (ok) client.live.devices[0]!.volume = calls.at(-1)!;
      done(ok);
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

test('only a confirmed single remote output with app volume owns the buttons, including while paused', () => {
  expect(volumeTarget({ ...session(), playing: false })?.name).toBe('Sonora TV');
  for (const patch of [
    { owner: 'phone', outputs: ['phone'] }, { outputs: ['tv', 'phone'] }, { outputs: ['tv', 'speaker'] },
    { owner: '' }, { me: '' }, { outputs: [] }, { outputs: ['speaker'] }, { queue: '' }, { devices: [] },
    { move: 'new' }, { target: 'speaker' }, { joining: true },
  ]) expect(volumeTarget({ ...session(), ...patch })).toBeNull();
  for (const n of [-1, 101, NaN, 2.5]) expect(volumeTarget(session(n))).toBeNull();
  expect(volumeTarget(null)).toBeNull();
});

test('a hold folds taps into one pending level, including direction reversal', async () => {
  const f = fixture();
  for (const d of [1, 1, 1, 1, -1]) f.keys.step(f.route, d);
  expect(f.calls).toEqual([57]);
  expect(f.hints.at(-1)).toEqual({ name: 'Sonora TV', volume: 67 });
  await f.finish();
  expect(f.calls).toEqual([57, 67]);
  await f.finish();
  f.client.live.devices[0]!.volume = 18;
  f.keys.step(f.route, -1);
  expect(f.calls).toEqual([57, 67, 13]);
});

test('a held key cannot follow a handover, a group, a return to the same TV, or a sign out', async () => {
  const f = fixture();
  f.keys.step(f.route, -1);
  f.keys.step(f.route, -1);
  expect(f.valid()).toBe(true);
  f.client.live.move = 'moving';
  expect(f.valid()).toBe(false);
  f.client.live.move = '';
  const next = f.keys.sync()!;
  expect(next).not.toBe(f.route);
  f.keys.step(f.route, 1);
  await f.finish();
  expect(f.calls).toEqual([47]);
  f.keys.step(next, -1);
  f.disconnect();
  expect(f.valid()).toBe(false);
  expect(f.hints.at(-1)).toBeNull();
});

test('clamps at both ends, ignores invalid directions, and drops a failed burst', async () => {
  const f = fixture(98);
  f.keys.step(f.route, 0);
  f.keys.step(f.route, 42);
  f.keys.step(f.route, 1);
  f.keys.step(f.route, 1);
  await f.finish();
  f.keys.step(f.route, 1);
  expect(f.calls).toEqual([100]);
  f.client.live.devices[0]!.volume = 2;
  f.keys.step(f.route, -1);
  f.keys.step(f.route, 1);
  await f.finish(false);
  expect(f.hints.at(-1)).toMatchObject({ failed: true, volume: 2 });
  f.keys.step(f.route, 1);
  expect(f.calls).toEqual([100, 0, 7]);
});

test('manual slider changes supersede any buffered key volume', async () => {
  const f = fixture();
  f.keys.step(f.route, 1);
  f.keys.step(f.route, 1);
  f.keys.cancel();
  expect(f.valid()).toBe(false);
  await f.finish();
  expect(f.calls).toEqual([57]);
  expect(f.hints.at(-1)).toBeNull();
});
