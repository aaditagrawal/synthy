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
