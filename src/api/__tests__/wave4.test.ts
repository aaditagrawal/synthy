import { afterEach, expect, test } from 'bun:test';
import { fetchAvatarImage, gravatarRedirect } from '../avatarCore';
import { SubsonicClient } from '../client';
import { SubsonicError, TranscodeExpiredError } from '../errors';
import { updateNetworkPolicy } from '../networkPolicy';
import { RedirectError } from '../transport';
import { parseTranscodeDecision } from '../transcoding';
import type { Account, ClientInfo } from '../types';
import { avatarCacheKey, avatarUrl, stripCredentials, transcodeStreamUrl } from '../urls';
import { failed, mockFetch, ok, param } from './mockFetch';

const account: Account = { id: 'aaaaaaaaaaaaaaaa', baseUrl: 'https://test.invalid/base', username: 'alice', salt: 'private-salt',
  token: 'a'.repeat(32), serverType: 'navidrome', serverVersion: '0.64.2', openSubsonic: true, extensions: {} };
const info: ClientInfo = { name: 'beatly', platform: 'android', maxTranscodingAudioBitrate: 128_000,
  transcodingProfiles: [{ container: 'mp3', audioCodec: 'mp3', protocol: 'http' }] };
const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, ...new Array(40).fill(0)]);
afterEach(() => { updateNetworkPolicy({ offlineMode: false, connected: true }); });

test('W19 decision is always JSON POST with query auth, even without formPost', async () => {
  const mocked = mockFetch(request => {
    expect(request.method).toBe('POST');
    expect(request.headers['content-type']).toBe('application/json');
    expect(JSON.parse(request.body!)).toEqual(info);
    expect(request.body).not.toContain(account.token);
    expect(param(request, 't')).toBe(account.token);
    expect(param(request, 'mediaId')).toBe('song');
    expect(param(request, 'mediaType')).toBe('song');
    return ok({ transcodeDecision: { canDirectPlay: false, canTranscode: true, transcodeParams: 'opaque-decision',
      transcodeStream: { codec: 'mp3', audioBitrate: 128000 } } });
  });
  const result = await new SubsonicClient(account, { fetchImpl: mocked.fetch }).getTranscodeDecision('song', info);
  expect(result).toMatchObject({ canTranscode: true, transcodeReason: [], transcodeStream: { audioBitrate: 128000 } });
  expect(mocked.requests).toHaveLength(1);
});

test('W19 decision parser handles no compatible AAC profile and refuses malformed decisions', () => {
  expect(parseTranscodeDecision({ canDirectPlay: false, canTranscode: false, errorReason: 'no compatible playback profile found' }))
    .toMatchObject({ canDirectPlay: false, canTranscode: false });
  for (const value of [null, {}, { canDirectPlay: 'yes', canTranscode: true },
    { canDirectPlay: false, canTranscode: true },
    { canDirectPlay: true, canTranscode: false, transcodeParams: 'opaque', transcodeStream: { audioBitrate: -1 } },
    { canDirectPlay: false, canTranscode: false, transcodeReason: [1] }]) {
    expect(() => parseTranscodeDecision(value)).toThrow(SubsonicError);
  }
});

test('W19 negotiated offset URL and 410 expiry expose renegotiation instead of unsupported', async () => {
  const url = new URL(transcodeStreamUrl(account, 'song', 'opaque-token', { offsetSec: 12.5 }));
  expect(url.searchParams.get('offset')).toBe('12.5');
  expect(url.searchParams.get('timeOffset')).toBeNull();
  expect(url.searchParams.get('mediaType')).toBe('song');
  expect(stripCredentials(url.toString())).not.toContain('opaque-token');
  const mocked = mockFetch(() => new Response('Gone', { status: 410 }));
  const client = new SubsonicClient(account, { fetchImpl: mocked.fetch });
  await expect(client.getTranscodeStream('song', 'opaque-token', { offsetSec: 12.5 })).rejects.toBeInstanceOf(TranscodeExpiredError);
  await expect(client.getTranscodeStream('song', 'opaque-token')).rejects.toMatchObject({ kind: 'expired', recovery: 'renegotiate', httpStatus: 410 });
});

test('W19 scan permission errors stay forbidden and full scan sends fullScan', async () => {
  const mocked = mockFetch(request => {
    if (request.path.endsWith('startScan')) {
      expect(param(request, 'fullScan')).toBe('true');
      return failed(50, 'not allowed');
    }
    return ok({ scanStatus: { scanning: false, count: 3 } });
  });
  const client = new SubsonicClient(account, { fetchImpl: mocked.fetch });
  await expect(client.startScan(true)).rejects.toMatchObject({ kind: 'forbidden' });
  expect(await client.getScanStatus()).toMatchObject({ count: 3 });
});

test('W19 JSON decisions and streams keep the F10 guarded boundary and offline zero-fetch rule', async () => {
  const mocked = mockFetch(() => new Response(null, { status: 307, headers: { location: 'https://sink.invalid' } }));
  const client = new SubsonicClient(account, { fetchImpl: mocked.fetch });
  await expect(client.getTranscodeDecision('song', info)).rejects.toBeInstanceOf(RedirectError);
  await expect(client.getTranscodeStream('song', 'token')).rejects.toBeInstanceOf(RedirectError);
  updateNetworkPolicy({ connected: false });
  const count = mocked.requests.length;
  await expect(client.getTranscodeDecision('song', info)).rejects.toMatchObject({ kind: 'offline' });
  await expect(client.getTranscodeStream('song', 'token')).rejects.toMatchObject({ kind: 'offline' });
  expect(mocked.requests.length).toBe(count);
});

test('W23 avatar URL/cache helpers partition accounts and placeholder bytes load through guarded fetch', async () => {
  const signed = new URL(avatarUrl(account));
  expect(signed.pathname).toBe('/base/rest/getAvatar');
  expect(signed.searchParams.get('username')).toBe(account.username);
  expect(avatarCacheKey(account)).not.toBe(avatarCacheKey({ ...account, id: 'bbbbbbbbbbbbbbbb' }));
  expect(avatarCacheKey(account)).not.toContain(account.token);
  const impl = (async (_url: unknown, init: RequestInit) => {
    expect(init.redirect).toBe('manual'); expect(init.credentials).toBe('omit');
    return new Response(png, { headers: { 'content-type': 'image/png' } });
  }) as unknown as typeof fetch;
  expect(await fetchAvatarImage(account, { fetchImpl: impl })).toMatchObject({ bytes: png, source: 'server', contentType: 'image/png' });
});

test('W23 Gravatar is a fresh allowlisted request with no forwarded query, header, body or cookie', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    return calls.length === 1 ? new Response(null, { status: 302, headers: {
      location: `https://www.gravatar.com/avatar/${'f'.repeat(64)}?s=80&t=${account.token}&sneaky=${account.salt}`,
    } }) : new Response(png);
  }) as unknown as typeof fetch;
  expect((await fetchAvatarImage(account, { fetchImpl: impl })).source).toBe('gravatar');
  expect(calls).toHaveLength(2);
  expect(calls[1].url).toBe(`https://www.gravatar.com/avatar/${'f'.repeat(64)}?s=80`);
  expect(calls[1].init).toMatchObject({ redirect: 'manual', credentials: 'omit' });
  expect(calls[1].init.headers).toBeUndefined(); expect(calls[1].init.body).toBeUndefined();
});

test('W23 arbitrary/cascaded/polyfill-followed redirects fail closed, offline skips all fetches', async () => {
  for (const target of ['http://www.gravatar.com/avatar/' + 'a'.repeat(64), 'https://attacker.invalid/avatar/' + 'a'.repeat(64),
    'https://www.gravatar.com/collect/private', 'https://www.gravatar.com:4430/avatar/' + 'a'.repeat(64)]) {
    expect(() => gravatarRedirect(target)).toThrow(RedirectError);
  }
  let calls = 0;
  const sink = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => { calls++; return new Response(png); } });
  const origin = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(null, { status: 302, headers: { location: sink.url.toString() } }) });
  try {
    await expect(fetchAvatarImage({ ...account, baseUrl: origin.url.toString().replace(/\/$/, '') })).rejects.toBeInstanceOf(RedirectError);
    expect(calls).toBe(0);
  } finally { origin.stop(true); sink.stop(true); }
  const impl = (async () => { calls++; const response = new Response(png); Object.defineProperty(response, 'redirected', { value: true }); return response; }) as unknown as typeof fetch;
  await expect(fetchAvatarImage(account, { fetchImpl: impl })).rejects.toBeInstanceOf(RedirectError);
  const before = calls;
  updateNetworkPolicy({ offlineMode: true });
  await expect(fetchAvatarImage(account, { fetchImpl: impl })).rejects.toMatchObject({ kind: 'offline' });
  expect(calls).toBe(before);
});

test('W23 a malicious Gravatar path cannot forward a token disguised as an avatar hash', async () => {
  let calls = 0;
  const impl = (async () => {
    calls++;
    return new Response(null, { status: 302, headers: { location: `https://www.gravatar.com/avatar/${account.token}` } });
  }) as unknown as typeof fetch;
  await expect(fetchAvatarImage(account, { fetchImpl: impl })).rejects.toBeInstanceOf(RedirectError);
  expect(calls).toBe(1);
});

test('W19 negotiated stream rejects error envelopes, malformed content, and redacts transport failures', async () => {
  for (const response of [failed(50, 'not allowed'), new Response('<html>proxy</html>', { headers: { 'content-type': 'text/html' } })]) {
    const client = new SubsonicClient(account, { fetchImpl: (async () => response) as unknown as typeof fetch });
    await expect(client.getTranscodeStream('song', 'opaque-token')).rejects.toBeInstanceOf(SubsonicError);
  }
  const impl = (async (_input: RequestInfo | URL, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(new Error(account.token)), { once: true });
  })) as typeof fetch;
  const client = new SubsonicClient(account, { fetchImpl: impl });
  await expect(client.getTranscodeStream('song', 'opaque-token', { timeoutMs: 5 })).rejects.toMatchObject({ timedOut: true, kind: 'network', message: 'Request timed out' });
});
