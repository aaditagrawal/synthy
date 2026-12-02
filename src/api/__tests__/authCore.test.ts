import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';

import { URL_COPY, isValidAccount, login, normalizeServerUrl, probeServer, serverLabel, type AuthDeps } from '../authCore';
import { SubsonicError, friendlyMessage } from '../errors';
import { md5Hex } from '../../lib/md5';
import { failed, json, mockFetch, ok, param, type Handler, type RecordedRequest } from './mockFetch';

const PASSWORD = 'correct horse';
const ND_SALT = 'a1b2c3';
const ND_TOKEN = md5Hex(PASSWORD + ND_SALT);

function deps(handler: Handler, salt = 'f'.repeat(32)): { deps: AuthDeps; requests: RecordedRequest[] } {
  const m = mockFetch(handler);
  return {
    requests: m.requests,
    deps: {
      fetchImpl: m.fetch,
      randomSalt: () => salt,
      sha256Hex: async (s) => createHash('sha256').update(s, 'utf8').digest('hex'),
    },
  };
}

/** A fake Navidrome: unauthenticated ping fails with 10, /auth/login issues the token pair. */
function navidrome(overrides: Partial<Record<string, Handler>> = {}): Handler {
  return (req) => {
    const o = overrides[req.path];
    if (o) return o(req);
    if (req.path === '/auth/login') {
      const body = JSON.parse(req.body ?? '{}');
      if (body.password !== PASSWORD) return json({ error: 'Invalid Username or Password' }, 401);
      return json({ id: 'u1', name: 'Shear Time', username: 'shear', isAdmin: true, subsonicSalt: ND_SALT, subsonicToken: ND_TOKEN });
    }
    if (!param(req, 'u')) return failed(10, "missing parameter: 'u'");
    const authed = param(req, 't') === md5Hex(PASSWORD + (param(req, 's') ?? ''));
    if (!authed) return failed(40, 'Wrong username or password');
    if (req.path === '/rest/ping') return ok();
    if (req.path === '/rest/getOpenSubsonicExtensions')
      return ok({ openSubsonicExtensions: [{ name: 'formPost', versions: [1] }, { name: 'songLyrics', versions: [1, 2] }] });
    if (req.path === '/rest/getUser') return ok({ user: { username: 'shear', adminRole: true, streamRole: true } });
    return failed(70, 'not found');
  };
}

describe('normalizeServerUrl', () => {
  const cases: [string, string][] = [
    ['music.example.test:4533', 'http://music.example.test:4533'],
    ['  HTTP://Example.COM:4533/  ', 'http://example.com:4533'],
    ['https://example.com:443/music/', 'https://example.com/music'],
    ['http://example.com:80', 'http://example.com'],
    ['192.168.1.5:4533', 'http://192.168.1.5:4533'],
    ['localhost:4533', 'http://localhost:4533'],
    ['[::1]:4533', 'http://[::1]:4533'],
    ['https://h.example/nd/rest/ping.view?u=x&t=y', 'https://h.example/nd'],
    ['https://h.example/nd/app/#/album/123', 'https://h.example/nd'],
    ['https://h.example//nd//', 'https://h.example/nd'],
    ['http://navidrome_app:4533', 'http://navidrome_app:4533'],
  ];
  for (const [input, expected] of cases) {
    test(`${JSON.stringify(input)} -> ${expected}`, () => {
      expect(normalizeServerUrl(input)).toEqual({ ok: true, url: expected });
    });
  }

  test('rejections with copy', () => {
    expect(normalizeServerUrl('')).toEqual({ ok: false, error: URL_COPY.empty });
    expect(normalizeServerUrl('https://me:pw@h.example')).toEqual({ ok: false, error: URL_COPY.userinfo });
    expect(normalizeServerUrl('ftp://h.example')).toEqual({ ok: false, error: URL_COPY.scheme });
    expect(normalizeServerUrl('mailto:someone')).toEqual({ ok: false, error: URL_COPY.scheme });
    expect(normalizeServerUrl('http://h.example:99999')).toEqual({ ok: false, error: URL_COPY.invalid });
    expect(normalizeServerUrl('http://bad host')).toEqual({ ok: false, error: URL_COPY.invalid });
  });

  test('serverLabel', () => {
    expect(serverLabel('https://h.example:4533/nd')).toBe('h.example:4533');
  });
});

describe('probeServer', () => {
  test('reads identity from the failed unauthenticated envelope', async () => {
    const { deps: d, requests } = deps(navidrome());
    const p = await probeServer(d, 'nd.test:4533/');
    expect(p).toEqual({ ok: true, type: 'navidrome', serverVersion: '0.64.2 (10114574)', openSubsonic: true, normalizedUrl: 'http://nd.test:4533' });
    expect(param(requests[0], 'u')).toBeUndefined();
    expect(param(requests[0], 'c')).toBe('Synthy');
  });

  test('invalid address, non-JSON body and network failure', async () => {
    expect((await probeServer(deps(navidrome()).deps, 'https://a:b@h')).error).toBe(URL_COPY.userinfo);
    const html = await probeServer(deps(() => new Response('<html/>')).deps, 'nd.test');
    expect(html.ok).toBe(false);
    expect(html.error).toBe('Nd.test returned invalid JSON. Check that this address points to the music server.');
    const down = await probeServer(
      deps(() => {
        throw new TypeError('connect ECONNREFUSED');
      }).deps,
      'nd.test:4533',
    );
    expect(down.error).toBe('Unable to reach nd.test:4533. Check the server address and connection.');
  });

  test('adopts an http -> https redirect before credentials are sent', async () => {
    const { deps: d } = deps(() => {
      const res = failed(10, "missing parameter: 'u'");
      Object.defineProperty(res, 'redirected', { value: true });
      Object.defineProperty(res, 'url', { value: 'https://nd.test/music/rest/ping?v=1.16.1&c=Synthy&f=json' });
      return res;
    });
    expect((await probeServer(d, 'http://nd.test/music')).normalizedUrl).toBe('https://nd.test/music');
  });
});

describe('login', () => {
  test('Navidrome: /auth/login token pair, extensions, user, id; password only in the login body', async () => {
    const { deps: d, requests } = deps(navidrome());
    const a = await login(d, 'nd.test:4533', ' shear ', PASSWORD);
    expect(a.baseUrl).toBe('http://nd.test:4533');
    expect(a.username).toBe('shear');
    expect(a.salt).toBe(ND_SALT);
    expect(a.token).toBe(ND_TOKEN);
    expect(a.serverType).toBe('navidrome');
    expect(a.openSubsonic).toBe(true);
    expect(a.extensions).toEqual({ formPost: [1], songLyrics: [1, 2] });
    expect(a.isAdmin).toBe(true);
    expect(a.displayName).toBe('Shear Time');
    expect(a.id).toBe(createHash('sha256').update('http://nd.test:4533\u0000shear').digest('hex').slice(0, 16));
    expect(isValidAccount(a)).toBe(true);

    const loginReq = requests.find((r) => r.path === '/auth/login')!;
    expect(loginReq.method).toBe('POST');
    expect(JSON.parse(loginReq.body!)).toEqual({ username: 'shear', password: PASSWORD });
    for (const r of requests) {
      expect(r.url).not.toContain(encodeURIComponent(PASSWORD));
      if (r !== loginReq) expect(r.body ?? '').not.toContain(PASSWORD);
    }
  });

  test('non-Navidrome servers use md5(password + random salt)', async () => {
    const salt = '0'.repeat(32);
    const { deps: d, requests } = deps((req) => {
      if (!param(req, 'u')) return json({ 'subsonic-response': { status: 'failed', version: '1.16.1', error: { code: 10, message: 'u' } } });
      if (param(req, 't') !== md5Hex(PASSWORD + salt)) return failed(40, 'bad');
      if (req.path === '/rest/getUser') return ok({ user: { username: 'shear', adminRole: false } });
      return ok({}, { type: undefined, openSubsonic: false });
    }, salt);
    const a = await login(d, 'http://other.test', 'shear', PASSWORD);
    expect(a.salt).toBe(salt);
    expect(a.token).toBe(md5Hex(PASSWORD + salt));
    expect(a.isAdmin).toBe(false);
    expect(requests.some((r) => r.path === '/auth/login')).toBe(false);
  });

  test('Navidrome without a reachable /auth/login falls back to md5', async () => {
    const { deps: d } = deps(navidrome({ '/auth/login': () => new Response('not found', { status: 404 }) }));
    const a = await login(d, 'nd.test', 'shear', PASSWORD);
    expect(a.salt).toBe('f'.repeat(32));
    expect(a.token).toBe(md5Hex(PASSWORD + a.salt));
  });

  test('wrong password via /auth/login is an auth error', async () => {
    const { deps: d } = deps(navidrome());
    const err = await login(d, 'nd.test', 'shear', 'nope').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SubsonicError);
    expect((err as SubsonicError).kind).toBe('auth');
    expect(friendlyMessage(err)).toBe('Sign-in was rejected. Check your username and password.');
    expect((err as Error).message).not.toContain('nope');
  });

  test('rejected token on ping is never swallowed', async () => {
    const { deps: d } = deps((req) => (param(req, 'u') ? failed(40, 'Wrong username or password') : ok({}, { type: 'gonic' })));
    const err = (await login(d, 'nd.test', 'shear', PASSWORD).catch((e: unknown) => e)) as SubsonicError;
    expect(err.kind).toBe('auth');
    expect(err.code).toBe(40);
  });

  test('optional calls degrade: extensions 404, getUser 50', async () => {
    const { deps: d } = deps(
      navidrome({
        '/rest/getOpenSubsonicExtensions': () => new Response('404 page not found', { status: 404 }),
        '/rest/getUser': () => failed(50, 'not authorized'),
      }),
    );
    const a = await login(d, 'nd.test', 'shear', PASSWORD);
    expect(a.extensions).toEqual({});
    expect(a.isAdmin).toBe(true); // from /auth/login
  });

  test('input validation and unreachable server', async () => {
    const { deps: d } = deps(navidrome());
    expect(((await login(d, 'nd.test', '  ', PASSWORD).catch((e) => e)) as Error).message).toBe('Enter your username.');
    expect(((await login(d, 'nd.test', 'shear', '').catch((e) => e)) as Error).message).toBe('Enter your password.');
    const down = deps(() => {
      throw new TypeError('offline');
    });
    const err = (await login(down.deps, 'nd.test', 'shear', PASSWORD).catch((e) => e)) as SubsonicError;
    expect(err.kind).toBe('network');
  });
});

describe('isValidAccount', () => {
  test('rejects malformed records', () => {
    expect(isValidAccount(null)).toBe(false);
    expect(isValidAccount({ id: 'x' })).toBe(false);
    expect(
      isValidAccount({
        id: '0123456789abcdef',
        baseUrl: 'http://h',
        username: 'u',
        salt: 's',
        token: 'not-hex',
        serverType: 'navidrome',
        serverVersion: '',
        openSubsonic: true,
        extensions: {},
      }),
    ).toBe(false);
  });
});
