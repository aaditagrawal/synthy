import { afterEach, expect, test } from 'bun:test';
import { login, type AuthDeps } from '../authCore';
import { SubsonicClient, fetchText } from '../client';
import { OfflineError, updateNetworkPolicy } from '../networkPolicy';
import { transferBody } from '../transferBody';
import { RedirectError } from '../transport';
import { ok } from './mockFetch';

const account = { id: 'test', baseUrl: 'http://127.0.0.1', username: 'test', token: 'dummy-token', salt: 'dummy-salt',
  serverType: 'navidrome', serverVersion: '0.64.2', openSubsonic: true, extensions: { formPost: [1] } };
afterEach(() => updateNetworkPolicy({ offlineMode: false, connected: true }));

test('F01 every client/auth/file entry refuses offline without invoking fetch', async () => {
  let calls = 0;
  const impl = (async () => { calls++; return ok(); }) as unknown as typeof fetch;
  const client = new SubsonicClient(account, { fetchImpl: impl });
  const deps: AuthDeps = { fetchImpl: impl, randomSalt: () => 'dummy', sha256Hex: async () => 'a'.repeat(64) };
  for (const patch of [{ offlineMode: true }, { offlineMode: false, connected: false }]) {
    updateNetworkPolicy(patch);
    for (const work of [() => client.ping(), () => client.star({ id: ['s'] }), () => client.getLyrics('a', 'b'),
      () => client.savePlayQueueByIndex(['s'], 0, 0), () => client.scrobble([{ id: 's', time: 1 }], true),
      () => login(deps, account.baseUrl, 'test', 'dummy-password'),
      () => transferBody(account.baseUrl, async () => {}, { fetchImpl: impl })]) {
      await expect(work()).rejects.toBeInstanceOf(OfflineError);
    }
  }
  expect(calls).toBe(0);
});

test('F10 all redirect statuses block login, GET/form POST and media before reaching another origin', async () => {
  let leaked = 0;
  const sink = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => { leaked++; return ok(); } });
  let status = 307;
  const origin = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: req => {
    if (new URL(req.url).pathname === '/rest/ping' && !new URL(req.url).searchParams.has('u')) {
      return ok();
    }
    return new Response(null, { status, headers: { Location: `${sink.url}capture` } });
  } });
  const client = new SubsonicClient({ ...account, baseUrl: origin.url.toString().replace(/\/$/, '') });
  const deps: AuthDeps = { fetchImpl: fetch, randomSalt: () => 'dummy', sha256Hex: async () => 'a'.repeat(64) };
  try {
    for (status of [301, 302, 303, 307, 308]) {
      await expect(client.ping()).rejects.toBeInstanceOf(RedirectError);
      await expect(client.star({ id: ['s'] })).rejects.toBeInstanceOf(RedirectError);
      await expect(login(deps, client.account.baseUrl, 'test', 'dummy-password')).rejects.toBeInstanceOf(RedirectError);
      await expect(transferBody(client.streamUrl('s', { kind: 'original' }), async () => {})).rejects.toBeInstanceOf(RedirectError);
      await expect(transferBody(client.coverArtUrl('c', 600), async () => {})).rejects.toBeInstanceOf(RedirectError);
    }
    expect(leaked).toBe(0);
  } finally { origin.stop(true); sink.stop(true); }
});

test('F10 ignores no-follow polyfill responses only by failing closed, never retrying', async () => {
  for (const changed of [{ redirected: true }, { url: 'https://other.invalid/rest/ping' }]) {
    let calls = 0;
    const impl = (async (_url: unknown, init: RequestInit) => {
      calls++;
      expect(init.redirect).toBe('manual');
      const response = ok();
      for (const [key, value] of Object.entries(changed)) Object.defineProperty(response, key, { value });
      return response;
    }) as typeof fetch;
    await expect(fetchText(impl, 'https://server.invalid/rest/ping', {})).rejects.toBeInstanceOf(RedirectError);
    expect(calls).toBe(1);
  }
});

test('F10 same-origin redirects also require the final configured address', async () => {
  const impl = (async (_input: RequestInfo | URL) => new Response(null, {
    status: 307, headers: { Location: '/other-path' },
  })) as typeof fetch;
  await expect(new SubsonicClient(account, { fetchImpl: impl }).ping()).rejects.toBeInstanceOf(RedirectError);
});

test('F10 ordinary streaming file transfer preserves bytes and response headers', async () => {
  const chunks: Uint8Array[] = [];
  const bytes = new Uint8Array([102, 76, 97, 67, 0, 1, 2, 3]);
  const impl = (async () => new Response(bytes, { headers: { 'content-type': 'audio/flac', 'content-length': String(bytes.length) } })) as unknown as typeof fetch;
  const info = await transferBody('http://server.invalid/file', async chunk => { chunks.push(chunk); }, { fetchImpl: impl });
  expect(info).toEqual({ contentType: 'audio/flac', expectedBytes: bytes.length, bytes: bytes.length });
  expect(chunks[0]).toEqual(bytes);
});
