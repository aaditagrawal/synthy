import { expect, test } from 'bun:test';

import { Devices, outputName, queueFields, type Engine, type Live, type LocalQueue } from './devices';

const account = {
  base: 'https://music.example', username: 'alpha', token: 'test token', salt: 'test salt', name: 'Phone', app: 'Test',
};
const info = { protocol: 'navidrome-devices', origin: account.base, version: 1, features: ['move'] };
const song: LocalQueue = {
  queue: 'a,b,a', index: 2, title: 'Marker', artist: 'Lab', duration: 40000, position: 6500,
  repeat: 'off', rate: 1, playing: false, ready: true,
};
function room(): Live {
  const peer = (id: string) => ({ id, name: 'Phone', app: 'Test', volume: 50, levelSeq: 0 });
  return {
    ...song, me: 'output0001', owner: 'output0002', devices: [peer('output0001'), peer('output0002')],
    outputs: ['output0002'], epoch: 1, rev: 1, seq: 3, at: Date.now(), playId: 'occurrence',
    target: 'output0001', move: 'ticket', joining: false, start: 0, deadline: Date.now() + 10000,
    problem: '', action: 'share',
  };
}
function engine(): Engine {
  return { snapshot: () => null, load: async () => {}, run() {}, seek() {}, present() {} };
}
const reply = (obj: object, status = 200) => new Response(JSON.stringify(obj), { status });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

test('preserves duplicate occurrences and disambiguates matching output names', () => {
  const s = room();
  expect(queueFields(song)).toMatchObject({ queue: 'a,b,a', index: 2, position: 6500, playing: 0 });
  expect(outputName(s, s.me)).toBe('Phone · 0001');
  expect(outputName(s, s.owner)).toBe('Phone · 0002');
  expect(outputName(s, 'disconnected')).toBe('Offline');
});

test('local playback stays independent on ordinary, insecure and mismatched servers', async () => {
  for (const variant of ['stock', 'cleartext', 'other origin', 'redirect']) {
    const calls: string[] = [];
    const requests: RequestInit[] = [];
    const send = async (url: string, request: RequestInit) => {
      calls.push(url);
      requests.push(request);
      if (variant === 'redirect') return { ...reply(info), redirected: true };
      return variant === 'stock' ? reply({}, 404) : reply({ ...info, origin: 'https://other.example' });
    };
    const opts = variant === 'cleartext' ? { ...account, base: 'http://music.example' } : account;
    const client = new Devices(opts, engine(), send as unknown as typeof fetch);
    try {
      expect(calls).toEqual([]);
      await client.start();
      expect(calls).toEqual(variant === 'cleartext' ? [] : [account.base + '/__connect/v1/capabilities']);
      for (const request of requests) {
        expect(request.method).toBe('GET');
        expect(request.redirect).toBe('error');
        expect(request.body).toBeUndefined();
        expect(new Headers(request.headers).has('authorization')).toBe(false);
      }
      expect(client.connected).toBe(false);
      expect(client.canWrite).toBe(true);
    } finally { client.close(); }
  }
});

test('a sign-out during sign-in retires the late key without attaching a player', async () => {
  const enrolling = deferred<boolean>();
  const session = deferred<Response>();
  const events: string[] = [];
  const send = async (url: string, request: RequestInit) => {
    if (url.endsWith('/capabilities')) return reply(info);
    const auth = new Headers(request.headers).get('authorization') || '';
    if (url.endsWith('/session')) {
      events.push('session');
      enrolling.resolve(true);
      expect(auth).toContain('t=test%20token');
      expect(url).not.toContain('token');
      return session.promise;
    }
    events.push(String(request.body).includes('op=close') && auth === 'Playback key=temporary' ? 'close' : 'unexpected');
    return reply({});
  };
  const client = new Devices(account, engine(), send as unknown as typeof fetch);
  const starting = client.start();
  await enrolling.promise;
  client.close();
  session.resolve(reply({ ...room(), key: 'temporary' }));
  await starting;
  expect(events).toEqual(['session', 'close']);
  expect(client.live).toBeNull();
  expect(client.canWrite).toBe(true);
});

test('a destination that signs out during buffering cannot start or acknowledge the old queue', async () => {
  const buffering = deferred<boolean>();
  const release = deferred<boolean>();
  const watch = deferred<Response>();
  const events: string[] = [];
  const send = async (url: string, request: RequestInit) => {
    if (url.endsWith('/capabilities')) return reply(info);
    if (url.endsWith('/session')) return reply({ ...room(), key: 'temporary' });
    const op = new URLSearchParams(String(request.body)).get('op') || '';
    if (op === 'watch') return watch.promise;
    events.push(op);
    return reply({});
  };
  const player = engine();
  player.run = playing => { if (playing) events.push('play'); };
  player.load = async (q, current) => {
    buffering.resolve(q.index === 2 && !q.playing);
    await release.promise;
    if (current()) events.push('stale');
  };
  const client = new Devices(account, player, send as unknown as typeof fetch);
  try {
    await client.start();
    expect(await buffering.promise).toBe(true);
    expect(client.canWrite).toBe(false);
    expect(await client.claim('a')).toBe(false);
    client.close();
    release.resolve(true);
    watch.resolve(reply(room()));
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toEqual(['close']);
    expect(client.live).toBeNull();
  } finally {
    client.close();
    release.resolve(true);
    watch.resolve(reply({}));
  }
});

const silence = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
async function until(check: () => boolean) {
  const end = performance.now() + 3000;
  while (!check() && performance.now() < end) await silence(10);
  expect(check()).toBe(true);
}

function pairState(lead = true): Live {
  const s = room();
  return { ...s, owner: lead ? s.me : s.owner, outputs: [s.owner, s.me], target: '', move: '', deadline: 0 };
}

// Exercise the public session and action protocol. Keep one long poll pending
// so each test controls exactly when a new server snapshot becomes visible.
async function linked(initial: Live, player: Engine, action?: (op: string, s: Live) => Promise<Live>) {
  const watch = deferred<Response>();
  let server = initial;
  const operations: string[] = [];
  const send = async (url: string, request: RequestInit) => {
    if (url.endsWith('/capabilities')) return reply({ ...info, features: ['move', 'timed-resume'] });
    const f = new URLSearchParams(String(request.body));
    if (url.endsWith('/session')) {
      expect(f.get('timed')).toBe('1');
      return reply({ ...server, key: 'temporary', at: Date.now() });
    }
    const op = f.get('op')!;
    if (op === 'watch') return watch.promise;
    if (op === 'close') { watch.resolve(reply(server)); return reply({}); }
    if (op !== 'read') {
      operations.push(op);
      if (action) server = await action(op, server);
    }
    return reply({ ...server, at: Date.now() });
  };
  const client = new Devices(account, player, send as unknown as typeof fetch);
  await client.start();
  expect(client.connected).toBe(true);
  return {
    client, operations,
    update: (changes: Partial<Live>) => {
      server = { ...server, rev: server.rev + 1, ...changes };
      return client.command('read');
    },
  };
}

test('a paused group waits for its common start, and removal cancels the pending alarm', async () => {
  const q = { ...song };
  const starts: number[] = [];
  const player: Engine = { ...engine(), snapshot: () => q, run(playing) {
    q.playing = playing;
    if (playing) starts.push(Date.now());
  } };
  const s = pairState(false);
  const { client, update } = await linked(s, player);
  try {
    await update({ action: 'play', seq: 4, playing: true, resumeAt: Date.now() + 150 });
    expect(client.position()).toBe(q.position);
    expect(starts).toEqual([]);
    await update({ outputs: [s.owner], epoch: 2 });
    await silence(205);
    expect(starts).toEqual([]);
    expect(client.remote).toBe(true);
    expect(q.playing).toBe(false);
  } finally { client.close(); }
});

test('a local pause silences immediately while leave is in flight, then reaches the promoted owner', async () => {
  const s = { ...pairState(), playing: true };
  const q = { ...song, playing: true };
  const leaving = deferred<boolean>();
  const release = deferred<boolean>();
  const player: Engine = { ...engine(), snapshot: () => q, run(playing) { q.playing = playing; } };
  const { client, operations } = await linked(s, player, async (op, live) => {
    if (op === 'leave') {
      leaving.resolve(true);
      await release.promise;
      return { ...live, epoch: 2, rev: live.rev + 1, outputs: [live.outputs[0]!], owner: live.outputs[0]! };
    }
    if (op === 'pause') return { ...live, seq: 4, rev: live.rev + 1, playing: false, action: 'pause' };
    return live;
  });
  try {
    const remove = client.command('leave', { target: s.me });
    await leaving.promise;
    const pause = client.command('pause');
    expect(q.playing).toBe(false);
    release.resolve(true);
    expect(await remove).toBe(true);
    expect(await pause).toBe(true);
    expect(operations.filter(op => op === 'leave' || op === 'pause')).toEqual(['leave', 'pause']);
    expect(client.live?.playing).toBe(false);
  } finally { release.resolve(true); client.close(); }
});

test('a stale drag cannot seek the next occurrence of the same song', async () => {
  const change = deferred<boolean>();
  const s = pairState(false);
  const { client, operations } = await linked(s, engine(), async (op, live) => {
    if (op !== 'next') return live;
    await change.promise;
    return { ...live, action: 'skip', seq: 4, rev: 2, playId: 'a-new-listen' };
  });
  try {
    const next = client.command('next');
    const drag = client.command('seek', { position: 12000 });
    change.resolve(true);
    expect(await next).toBe(true);
    expect(await drag).toBe(false);
    expect(operations).not.toContain('seek');
  } finally { change.resolve(true); client.close(); }
});

test('an interrupted output cannot resume from a pending start or drift correction', async () => {
  const s = pairState(false);
  const calls: boolean[] = [];
  const player: Engine = { ...engine(), snapshot: () => song, run(playing) { calls.push(playing); } };
  const { client, update, operations } = await linked(s, player);
  try {
    await update({ action: 'play', seq: 4, playing: true, resumeAt: Date.now() + 90 });
    client.interrupted();
    expect(calls.at(-1)).toBe(false);
    await update({ seq: 5, action: 'seek', position: 8000 });
    await silence(160);
    expect(calls).not.toContain(true);
    expect(operations).toContain('leave');
  } finally { client.close(); }
});

test('fractional paused seeks run a coarse decoder only with its gain muted and restore it on removal', async () => {
  const s = pairState(false);
  const q = { ...song };
  const events: string[] = [];
  const player: Engine = {
    ...engine(), snapshot: () => q, coarseSeek: () => true,
    run(playing) { q.playing = playing; events.push(playing ? 'play' : 'pause'); },
    seek(ms) { q.position = Math.floor(ms / 1000) * 1000; },
    muteForSync(on) { events.push(on ? 'mute' : 'restore'); },
    rate(speed) { q.rate = speed; },
  };
  const { client, update } = await linked(s, player);
  try {
    await update({ action: 'seek', seq: 4, position: 13487 });
    await until(() => events.includes('play'));
    expect(events.indexOf('mute')).toBeLessThan(events.indexOf('play'));
    await update({ epoch: 2, outputs: [s.owner] });
    expect(events.slice(-2)).toEqual(['pause', 'restore']);
    expect(q.rate).toBe(1);
    await silence(90);
    expect(q.playing).toBe(false);
    expect(events.filter(e => e === 'restore')).toHaveLength(1);
  } finally { client.close(); }
});

test('a confirmed paused join and promotion after seek never replay that seek', async () => {
  const s = { ...room(), joining: true, action: 'seek' };
  const q = { ...song };
  const events: string[] = [];
  const player: Engine = {
    ...engine(), snapshot: () => q,
    load: async (track) => { Object.assign(q, track); events.push('load'); },
    run(playing) { if (playing) events.push('play'); },
    seek(ms) { q.position = ms; events.push('seek'); },
  };
  const { client, update } = await linked(s, player, async (op, live) => {
    if (op === 'ready') return { ...live, rev: 2, start: Date.now() + 25 };
    if (op === 'confirm') return { ...live, rev: 3, target: '', move: '', outputs: [s.owner, s.me] };
    return live;
  });
  try {
    await until(() => client.grouped);
    await update({ epoch: 2, owner: s.me, outputs: [s.me] });
    expect(client.canWrite).toBe(true);
    expect(events).toEqual(['load']);
  } finally { client.close(); }
});

test('a slightly early or late gapless transition stays on the queued decoder', async () => {
  for (const early of [true, false]) {
    const s = { ...pairState(false), index: 0, playing: true, position: 39880 };
    const q: LocalQueue = { ...song, index: 0, playing: true, position: 39880 };
    const events: string[] = [];
    let anchor = performance.now();
    const advance = () => {
      const time = performance.now();
      if (q.playing) q.position += (time - anchor) * q.rate;
      anchor = time;
    };
    const player: Engine = {
      ...engine(),
      snapshot() { advance(); return { ...q }; },
      rate(speed) { advance(); q.rate = speed; },
      async load() { events.push('load'); },
      seek() { events.push('seek'); },
      run(playing) { advance(); q.playing = playing; if (!playing) events.push('stop'); },
    };
    const { client, update } = await linked(s, player);
    const next = () => { anchor = performance.now(); q.index = 1; q.position = early ? 130 : 0; };
    try {
      if (early) next();
      await update({ seq: 4, index: 1, playId: 'second', action: 'publish', position: 10 });
      if (!early) { await silence(95); next(); }
      await until(() => events.length > 0 || (early ? q.rate < 1 : q.rate > 1));
      expect(events).toEqual([]);
      expect(Math.abs(q.rate - 1)).toBeLessThanOrEqual(0.061);
      await update({ seq: 5, playing: false, action: 'pause', position: 370 });
      await until(() => !q.playing && q.rate === 1);
    } finally { client.close(); }
  }
});

test('Pause during the receiver countdown invalidates Play before the server can reply', async () => {
  const s = { ...room(), joining: true, playing: true };
  const q = { ...song };
  const release = deferred<boolean>();
  const events: string[] = [];
  const player: Engine = {
    ...engine(), snapshot: () => q, load: async input => { Object.assign(q, input); },
    run(on) { q.playing = on; if (on) events.push('play'); },
    seek(ms) { q.position = ms; },
  };
  const { client, operations } = await linked(s, player, async (op, live) => {
    if (op === 'ready') return { ...live, rev: live.rev + 1, start: Date.now() + 170 };
    if (op === 'pause') {
      await release.promise;
      return { ...live, rev: live.rev + 1, seq: live.seq + 1, action: 'pause', playing: false, move: 'new-paused-ticket', start: 0 };
    }
    if (op === 'confirm') return { ...live, rev: live.rev + 1, target: '', move: '', outputs: [s.owner, s.me] };
    return live;
  });
  try {
    await until(() => !!client.live?.start);
    const pausing = client.command('pause');
    await silence(310);
    expect(events).toEqual([]);
    expect(operations).not.toContain('confirm');
    release.resolve(true);
    expect(await pausing).toBe(true);
    await until(() => client.grouped);
    expect(events).toEqual([]);
    expect(operations.filter(op => op === 'confirm')).toHaveLength(1);
    expect(client.live?.playing).toBe(false);
  } finally { release.resolve(true); client.close(); }
});

test('Play queued behind a slow command cannot start a different paused occurrence', async () => {
  const release = deferred<boolean>();
  const { client, operations } = await linked(pairState(false), engine(), async (op, s) => {
    if (op !== 'volume') return s;
    await release.promise;
    return { ...s, seq: s.seq + 1, rev: s.rev + 1, playId: 'other-copy', index: 0, action: 'skip' };
  });
  try {
    const changing = client.command('volume', { target: 'output0002', volume: 40 });
    const playing = client.command('play');
    release.resolve(true);
    expect(await changing).toBe(true);
    expect(await playing).toBe(false);
    expect(operations).not.toContain('play');
  } finally { release.resolve(true); client.close(); }
});

test('a slow leader stays silent until its decoder catches the room instead of rewinding its peers', async () => {
  const q = { ...song };
  const gains: number[] = [];
  let started = 0, anchor = 0, muted = false;
  const player: Engine = {
    ...engine(), snapshot() {
      const time = Date.now();
      if (started && time > anchor) {
        q.position += (time - anchor) * q.rate;
        q.ready = true;
        anchor = time;
      }
      return { ...q };
    },
    run(playing) {
      q.playing = playing;
      if (playing) { started = Date.now(); anchor = started + 3300; q.ready = false; }
      else started = 0;
    },
    seek(ms) { q.position = ms; anchor = Date.now(); },
    rate(rate) { q.rate = rate; },
    muteForSync(on) { muted = on; if (!on) gains.push(q.position); },
  };
  const { client, operations, update } = await linked(pairState(), player);
  try {
    await update({ playing: true, action: 'play', seq: 4, resumeAt: Date.now() + 60 });
    await until(() => !!started);
    await silence(2630);
    expect(muted).toBe(true);
    expect(client.canWrite).toBe(false);
    expect(operations).not.toContain('publish');
    await until(() => !muted);
    expect(gains[0]).toBeGreaterThan(song.position + 3100);
    expect(Math.abs(client.position() - player.snapshot()!.position)).toBeLessThan(50);
    expect(operations).not.toContain('leave');
  } finally { client.close(); }
}, 8000);

test('pause cancels an already started muted decoder without restoring stale playback', async () => {
  const q = { ...song };
  let muted = false, audible = 0;
  const player: Engine = {
    ...engine(), snapshot: () => q, run(on) { q.playing = on; },
    muteForSync(on) { muted = on; if (!on && q.playing) audible++; },
  };
  const { client, update } = await linked(pairState(), player, async (op, s) => op === 'pause' ?
    { ...s, seq: 5, rev: s.rev + 1, playing: false, action: 'pause', resumeAt: 0 } : s);
  try {
    await update({ playing: true, action: 'play', seq: 4, resumeAt: Date.now() + 40 });
    await until(() => muted && q.playing);
    const pause = client.command('pause');
    expect(q.playing).toBe(false);
    expect(await pause).toBe(true);
    await silence(85);
    expect(audible).toEqual(0);
    expect(muted).toBe(false);
    expect(q.playing).toBe(false);
  } finally { client.close(); }
});

test('a delayed timer overshooting a fractional paused transcode gets one silent retry', async () => {
  const s = pairState(false);
  const q = { ...song };
  let muted = false, attempts = 0, runs = 0, audible = 0;
  const player: Engine = {
    ...engine(), snapshot: () => q, coarseSeek: () => true, muteForSync(on) { muted = on; },
    seek(ms) { attempts++; q.position = Math.floor(ms / 1000) * 1000; },
    run(on) {
      if (on) {
        if (!muted) audible++;
        q.position = ++runs === 1 ? 13527 : 13482;
      }
      q.playing = on;
    },
    rate(speed) { q.rate = speed; },
  };
  const { client, update, operations } = await linked(s, player);
  try {
    await update({ action: 'seek', seq: 4, position: 13487 });
    await until(() => operations.includes('leave') || (!muted && runs > 0));
    expect(attempts).toBe(2);
    expect(audible).toBe(0);
    expect(q.playing).toBe(false);
    expect(q.rate).toBe(1);
    expect(Math.abs(q.position - 13487)).toBeLessThan(16);
    expect(operations).not.toContain('leave');
  } finally { client.close(); }
});

test('a gapless 210–310 ms head start never throws away the buffered next entry', async () => {
  for (const early of [210, 310]) {
    const s = { ...pairState(false), index: 0, playing: true, position: 39900 };
    const q = { ...song, index: 0, playing: true, position: 39900 };
    let anchor = performance.now(), muted = false;
    const changes: string[] = [];
    const advance = () => {
      const t = performance.now();
      if (q.playing) q.position += (t - anchor) * q.rate;
      anchor = t;
    };
    const player: Engine = {
      ...engine(), snapshot() { advance(); return { ...q }; },
      rate(speed) { advance(); q.rate = speed; }, muteForSync(on) { muted = on; },
      run(playing) { advance(); q.playing = playing; if (!playing) changes.push('stop'); },
      seek() { changes.push('seek'); }, async load() { changes.push('load'); },
    };
    const { client, update } = await linked(s, player);
    try {
      q.index = 1; q.position = early; anchor = performance.now();
      await update({ seq: 4, index: 1, playId: 'second', action: 'publish', position: 0 });
      await until(() => muted || changes.length > 0);
      await until(() => !muted && q.rate === 1);
      expect(changes).toEqual([]);
      expect(Math.abs(player.snapshot()!.position - client.position())).toBeLessThan(32);
    } finally { client.close(); }
  }
});

test('a delayed Play snapshot after the countdown still gates a cold owner', async () => {
  const q = { ...song };
  let muted = false;
  const player: Engine = {
    ...engine(), snapshot: () => ({ ...q }),
    run(playing) { q.playing = playing; q.ready = !playing; },
    seek(ms) { q.position = ms; },
    muteForSync(on) { muted = on; },
  };
  const { client, operations, update } = await linked(pairState(), player);
  try {
    await update({ playing: true, action: 'play', seq: 4, position: song.position + 40 });
    await until(() => q.playing);
    expect(muted).toBe(true);
    expect(client.canWrite).toBe(false);
    await silence(300);
    q.ready = true;
    q.position += 14;
    await until(() => q.position >= song.position + 260);
    expect(operations).not.toContain('publish');
    await update({ playing: false, action: 'pause', seq: 5, position: song.position + 400 });
    await until(() => !q.playing && !muted);
  } finally { client.close(); }
});

test('a promoted output applies the final queue change bundled into the same watch', async () => {
  const s = pairState(false);
  const q = { ...song };
  const loads: number[] = [];
  const player: Engine = {
    ...engine(), snapshot: () => ({ ...q }),
    async load(next, current) {
      if (!current()) return;
      loads.push(next.index);
      Object.assign(q, { index: next.index, position: next.position });
    },
    seek(ms) { q.position = ms; },
  };
  const { client, update } = await linked(s, player);
  try {
    await update({ owner: s.me, outputs: [s.me], epoch: 2, seq: 4, action: 'publish', index: 1, playId: 'last', position: 27 });
    await until(() => client.canWrite);
    expect(loads).toEqual([1]);
    expect(q.index).toBe(1);
    await update({ epoch: 3 });
    expect(loads).toEqual([1]);
  } finally { client.close(); }
});

test('an unresponsive leader leaves the healthy peer playing after the start budget', async () => {
  const q = { ...song };
  let muted = false;
  const player: Engine = {
    ...engine(), snapshot: () => ({ ...q }),
    run(playing) { q.playing = playing; q.ready = !playing; },
    muteForSync(on) { muted = on; },
  };
  const { client, operations, update } = await linked(pairState(), player, async (op, s) =>
    op === 'leave' ? { ...s, rev: s.rev + 1, owner: s.outputs[0]!, outputs: [s.outputs[0]!], epoch: 2 } : s);
  try {
    await update({ playing: true, action: 'play', seq: 4, resumeAt: Date.now() + 50 });
    await until(() => q.playing && muted);
    await silence(7600);
    await until(() => client.remote);
    expect(q.playing).toBe(false);
    expect(muted).toBe(false);
    expect(operations.filter(op => ['leave', 'pause', 'publish', 'progress'].includes(op))).toEqual(['leave']);
  } finally { client.close(); }
}, 14000);
