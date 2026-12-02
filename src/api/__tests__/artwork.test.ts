import { afterEach, expect, test } from 'bun:test';
import { fetchArtwork } from '../artwork';
import { OfflineError, updateNetworkPolicy } from '../networkPolicy';
import { RedirectError } from '../transport';
import { MAX_ART_BYTES } from '../../downloads/policy';

const account = { id: 'fixture', baseUrl: 'http://127.0.0.1', username: 'synthetic', token: 'synthetic', salt: 'synthetic',
  serverType: 'navidrome', serverVersion: '0.64.2', openSubsonic: true, extensions: {} };
const png = Uint8Array.fromBase64('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j/p8AAAAASUVORK5CYII=');
afterEach(() => updateNetworkPolicy({ offlineMode: false, connected: true }));

test('real HTTP same-URL cover replacement, conditional 304, then changed bytes', async () => {
  let version = 1;
  const requests: (string | null)[] = [];
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) {
    requests.push(req.headers.get('if-none-match'));
    const etag = `"cover-${version}"`;
    if (req.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: { etag } });
    return new Response(new Uint8Array([...png, version]), { headers: { etag, 'content-type': 'image/png' } });
  } });
  try {
    const a = { ...account, baseUrl: server.url.toString().replace(/\/$/, '') };
    const first = await fetchArtwork(a, 'unchanged-id', null);
    expect(first.unchanged).toBe(false);
    expect((await fetchArtwork(a, 'unchanged-id', first)).unchanged).toBe(true);
    version++;
    const changed = await fetchArtwork(a, 'unchanged-id', first);
    expect(changed.unchanged).toBe(false);
    expect(changed.bytes).not.toEqual(first.bytes);
    expect(requests).toEqual([null, '"cover-1"', '"cover-1"']);
  } finally { server.stop(true); }
});
test('Last-Modified is used when no ETag exists; credentials never enter cache identities', async () => {
  const impl = (async (url: string, init: RequestInit) => {
    expect(new URL(url).searchParams.get('size')).toBe('1200');
    expect(init).toMatchObject({ redirect: 'manual', credentials: 'omit', headers: { 'Cache-Control': 'no-cache', 'If-Modified-Since': 'yesterday' } });
    return new Response(null, { status: 304 });
  }) as unknown as typeof fetch;
  expect((await fetchArtwork(account, 'cover', { etag: null, lastModified: 'yesterday' }, { fetchImpl: impl })).unchanged).toBe(true);
});
test('200 without validators drops the old validators', async () => {
  const result = await fetchArtwork(account, 'cover', { etag: 'old', lastModified: 'old' }, {
    fetchImpl: (async () => new Response(png)) as unknown as typeof fetch });
  expect(result).toMatchObject({ etag: null, lastModified: null, unchanged: false });
});
test('conditional responses do not weaken the existing redirect boundary', async () => {
  for (const status of [301, 302, 303, 307, 308, 304]) {
    await expect(fetchArtwork(account, 'cover', null, { fetchImpl: (async () => new Response(null, { status })) as unknown as typeof fetch }))
      .rejects.toBeInstanceOf(RedirectError);
  }
  const followed = new Response(null, { status: 304 });
  Object.defineProperty(followed, 'redirected', { value: true });
  await expect(fetchArtwork(account, 'cover', { etag: 'x', lastModified: null }, { fetchImpl: (async () => followed) as unknown as typeof fetch }))
    .rejects.toBeInstanceOf(RedirectError);
});
test('HTML and oversized bodies never reach image caches', async () => {
  for (const response of [new Response('<html>login</html>'), new Response(png, { headers: { 'content-length': String(MAX_ART_BYTES + 1) } }),
    new Response(new Uint8Array(MAX_ART_BYTES + 1))]) {
    await expect(fetchArtwork(account, 'cover', null, { fetchImpl: (async () => response) as unknown as typeof fetch })).rejects.toThrow();
  }
});
test('offline and pre-cancelled checks never call fetch', async () => {
  let calls = 0;
  const impl = (async () => { calls++; return new Response(png); }) as unknown as typeof fetch;
  updateNetworkPolicy({ offlineMode: true });
  await expect(fetchArtwork(account, 'cover', null, { fetchImpl: impl })).rejects.toBeInstanceOf(OfflineError);
  updateNetworkPolicy({ offlineMode: false });
  await expect(fetchArtwork(account, 'cover', null, { signal: AbortSignal.abort(), fetchImpl: impl })).rejects.toMatchObject({ name: 'AbortError' });
  expect(calls).toBe(0);
});
