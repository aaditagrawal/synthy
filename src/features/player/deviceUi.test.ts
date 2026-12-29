import { describe, expect, test } from 'bun:test';

import type { SongRow } from '@/db/types';
import type { Devices, Live } from '@/player/devices';

import {
  adjustVolume, choices, chooseDevice, deviceIcon, deviceName, deviceOrder, deviceRowLayout, deviceStatus,
  outputStatus, playingSeparately, remoteControl, trackInfo,
} from './deviceUi';

const me = 'phone-0001', owner = 'desk-0002', other = 'desk-0003';
function room(): Live {
  return {
    me, owner, outputs: [owner], epoch: 2, rev: 12, seq: 5, playId: 'third',
    devices: [me, owner, other].map(id => ({
      id, name: id === me ? 'Synthy' : 'Kitchen', app: id === me ? 'Android' : 'Crinkle',
      levelSeq: 1, volume: 78,
    })),
    queue: 'a,b,a,c', index: 2, title: 'Marker', artist: 'Sine Wave', duration: 32903, position: 6500,
    repeat: 'off', rate: 1, playing: true, at: 12000, start: 0, deadline: 0,
    target: '', move: '', joining: false, problem: '', action: 'share',
  };
}

function controller(live: Live) {
  const sent: unknown[][] = [];
  const client: Pick<Devices, 'live' | 'command'> = {
    live,
    command: async (...args) => {
      sent.push(args);
      return true;
    },
  };
  return { client, sent };
}

describe('Now Playing with remote audio', () => {
  test('title and artist work with an empty local queue and never reuse the previous local artwork', () => {
    const s = room();
    const ids = s.queue.split(',');
    const previous = { id: 'b', title: 'Unrelated', coverArt: 'previous' } as SongRow;
    const resolved = { id: 'a', title: 'Library title', artist: 'Library artist', coverArt: 'current' } as SongRow;
    for (const local of [null, undefined, previous]) {
      const info = trackInfo(s, ids, local);
      expect(info.id).toBe('a');
      expect(info.title).toBe(s.title);
      expect(info.artist).toBe(s.artist);
      expect(info.row).toBeUndefined();
      expect(info.hasNext).toBe(true);
    }
    const info = trackInfo({ ...s, title: '', artist: '' }, ids, resolved);
    expect(info.title).toBe('Library title');
    expect(info.artist).toBe('Library artist');
    expect(info.row?.coverArt).toBe('current');
    expect(trackInfo({ ...s, index: 3 }, ids, null).hasNext).toBe(false);
    expect(trackInfo({ ...s, index: 3, repeat: 'all' }, ids, null).hasNext).toBe(true);
  });

  test('shows the named receiver, disambiguates duplicates and summarizes groups', () => {
    const s = room();
    expect(outputStatus(s)).toBe('Playing on Kitchen · 0002');
    expect(outputStatus({ ...s, playing: false })).toBe('Paused on Kitchen · 0002');
    expect(outputStatus({ ...s, outputs: [owner, me] })).toBe('Playing on 2 devices');
    expect(outputStatus({ ...s, outputs: [owner, me] }, true)).toBe('On 2 devices');
    expect(deviceName(s, other)).toBe('Kitchen · 0003');
    expect(deviceName(s, me)).toBe('This phone');
    expect(outputStatus({ ...s, outputs: [me] })).toBe('Playing on this phone');
    expect(['Android', 'iOS', 'Crinkle', 'Navidrome Web', 'Unknown'].map(deviceIcon)).toEqual(['phone', 'phone', 'monitor', 'globe', 'speaker']);
  });

  test('pause, resume, previous, next and Up Next route to shared transport', () => {
    const s = room();
    const { client, sent } = controller(s);
    remoteControl(client, s, 'toggle');
    s.playing = false;
    remoteControl(client, s, 'toggle');
    remoteControl(client, s, 'previous');
    remoteControl(client, s, 'next');
    remoteControl(client, s, 'skip', 3);
    for (const i of [-1, 4, 2.3, NaN]) remoteControl(client, s, 'skip', i);
    expect(sent).toEqual([['pause'], ['play'], ['previous'], ['next'], ['skip', { index: 3 }]]);
  });

  test('scrub seeks use integer milliseconds and cannot land past the final valid millisecond', () => {
    const s = room();
    const { client, sent } = controller(s);
    for (const sec of [-0.5, 6.50599, 32.903, 8000, Number.NaN]) remoteControl(client, s, 'seek', sec);
    remoteControl(client, { ...s, duration: 0 }, 'seek', 5);
    expect(sent).toEqual([0, 6506, 32902, 32902].map(position => ['seek', { position }]));
  });

  test('uses the latest decoder duration on release, even when the track itself is unchanged', () => {
    const seen = room();
    const { client, sent } = controller({ ...seen, duration: 12001 });
    remoteControl(client, seen, 'seek', 31);
    remoteControl(client, { ...seen, duration: 5000 }, 'seek', 8);
    for (const duration of [0, -1, NaN, Infinity]) remoteControl({ ...client, live: { ...seen, duration } }, seen, 'seek', 5);
    expect(sent).toEqual([['seek', { position: 12000 }], ['seek', { position: 8000 }]]);
  });

  test('the last track blocks Next, including when repeat-all switched off during the gesture', () => {
    const last = { ...room(), index: 3 };
    const { client, sent } = controller(last);
    remoteControl(client, last, 'next');
    remoteControl(client, { ...last, repeat: 'all' }, 'next');
    last.repeat = 'one';
    remoteControl(client, last, 'next');
    expect(sent).toEqual([]);
    last.repeat = 'all';
    remoteControl(client, last, 'next');
    expect(sent).toEqual([['next']]);
  });

  test('a late scrub or skip cannot affect another occurrence, queue, output or account', () => {
    const seen = room();
    for (const change of [{ index: 0 }, { playId: 'first' }, { queue: 'a,a,a,d' }, { epoch: 3 }, { me: 'new' }, { owner: other }]) {
      const { client, sent } = controller({ ...seen, ...change });
      remoteControl(client, seen, 'seek', 10);
      remoteControl(client, seen, 'skip', 2);
      remoteControl(client, seen, 'next');
      expect(sent).toEqual([]);
    }
  });
});

describe('device rows', () => {
  test('offers Pause here only for independent local music, never a receiver or a follower', () => {
    const s = room();
    expect(playingSeparately(s, true)).toBe(true);
    expect(playingSeparately(s, false)).toBe(false);
    expect(playingSeparately({ ...s, owner: '' }, true)).toBe(false);
    expect(playingSeparately({ ...s, owner: me, outputs: [me] }, true)).toBe(false);
    expect(playingSeparately({ ...s, outputs: [owner, me] }, true)).toBe(false);
    expect(playingSeparately({ ...s, target: me, move: 'pending' }, true)).toBe(false);
  });
  test('keeps phone and active outputs first, then appends discoveries without reordering during edits', () => {
    const s = room();
    const initial = deviceOrder({ ...s, devices: s.devices.slice().reverse() });
    expect(initial).toEqual([me, owner, other]);
    const extra = { ...s.devices[2], id: 'new' };
    const next = { ...s, outputs: [other, me], devices: [extra, ...s.devices] };
    expect(deviceOrder(next, initial)).toEqual([me, owner, other, extra.id]);
    expect(deviceOrder(next)).toEqual([me, other, extra.id, owner]);
  });

  test('separates a move, a join, a paused member and the current receiver', () => {
    const s = room();
    const pending = { ...s, move: 'job', target: me };
    expect(deviceStatus(s, s.devices[0])).toBe('Move here');
    expect(deviceStatus(s, s.devices[1])).toBe('Playing');
    expect(deviceStatus({ ...s, playing: false }, s.devices[1])).toBe('Paused');
    expect(deviceStatus(pending, s.devices[0])).toBe('Moving…');
    expect(deviceStatus({ ...pending, joining: true }, s.devices[0])).toBe('Joining…');
  });

  test('small phone rows reserve room for large text without stealing space from the volume slider', () => {
    expect(deviceRowLayout(320, 1)).toEqual({ stacked: false, wrap: false, rowHeight: 104 });
    expect(deviceRowLayout(390, 1.5).stacked).toBe(true);
    expect(deviceRowLayout(320, 2).wrap).toBe(true);
    expect(deviceRowLayout(320, 2).rowHeight).toBeGreaterThanOrEqual(210);
  });

  test('never offers an action on the last active output or tries to move when no queue is shared', () => {
    const s = room();
    expect(choices(s, owner)).toEqual([]);
    expect(choices(s, me)).toEqual(['move', 'join']);
    expect(choices({ ...s, owner: '' }, me)).toEqual([]);
    expect(choices(s, 'offline')).toEqual([]);
  });

  test('explicit solo is distinct from removing a member, including after a pause and rejoin', () => {
    const s = room();
    const { client, sent } = controller(s);
    chooseDevice(client, s, 'move', other);
    chooseDevice(client, s, 'join', me);
    s.outputs = [owner, me];
    s.playing = false;
    expect(choices(s, me)).toEqual(['leave']);
    chooseDevice(client, s, 'move', me);
    chooseDevice(client, s, 'solo', me);
    chooseDevice(client, s, 'leave', me);
    s.outputs = [owner];
    chooseDevice(client, s, 'join', me);
    s.outputs = [owner, me, other];
    expect(choices(s, me)).toEqual(['solo', 'leave']);
    chooseDevice(client, s, 'solo', me);
    expect(sent).toEqual([
      ['move', { target: other }], ['join', { target: me }], ['leave', { target: me }],
      ['join', { target: me }], ['move', { target: me }],
    ]);
  });

  test('cancellation targets only the matching connection and blocks competing choices', () => {
    const s = { ...room(), move: 'first', target: other, outputs: [me, owner] };
    const { client, sent } = controller(s);
    expect(choices(s, other)).toEqual(['cancel']);
    expect(choices(s, me)).toEqual([]);
    chooseDevice(client, { ...s, move: 'late' }, 'cancel', other);
    chooseDevice(client, s, 'solo', owner);
    chooseDevice(client, s, 'leave', me);
    chooseDevice(client, s, 'cancel', other);
    expect(sent).toEqual([['cancel']]);
  });

  test('revalidates a stale displayed row before sending a destructive action', () => {
    const s = room();
    const { client, sent } = controller({ ...s, outputs: [owner, me, other] });
    chooseDevice(client, s, 'move', other);
    chooseDevice(client, { ...s, outputs: [owner, me, 'foreign'] }, 'solo', owner);
    chooseDevice(client, { ...s, me: 'another-account' }, 'leave', me);
    chooseDevice(client, { ...s, epoch: s.epoch - 1 }, 'leave', me);
    chooseDevice({ ...client, live: { ...s, outputs: [owner, me] } }, s, 'move', other);
    expect(sent).toEqual([]);
  });

  test('per-device gain clamps, ignores inactive outputs and refuses a stale account', () => {
    const s = { ...room(), outputs: [owner, me] };
    const { client, sent } = controller(s);
    adjustVolume(client, s, s.devices[1], 24.6);
    adjustVolume(client, s, s.devices[0], -5);
    adjustVolume(client, s, s.devices[1], 150);
    adjustVolume(client, s, s.devices[2], 45);
    adjustVolume(client, s, s.devices[1], 78);
    adjustVolume(client, s, s.devices[1], 78, 50);
    adjustVolume(client, { ...s, me: 'another-account' }, s.devices[0], 24);
    expect(sent).toEqual([
      ['volume', { target: owner, volume: 25 }], ['volume', { target: me, volume: 0 }], ['volume', { target: owner, volume: 100 }],
      ['volume', { target: owner, volume: 78 }],
    ]);
  });
});
