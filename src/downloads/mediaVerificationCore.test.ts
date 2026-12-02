import { expect, test } from 'bun:test';
import { MediaVerification, MEDIA_VERIFICATION_TTL_MS, MEDIA_VERIFICATION_RETRY_MS } from './mediaVerificationCore';

const urls = ['https://music.test/rest/stream?id=x', 'https://music.test/rest/download?id=x'];
function response(url: string, status = 206, finalUrl = url): Response {
  const r = new Response(new Uint8Array([102, 76]), { status });
  Object.defineProperty(r, 'url', { value: finalUrl });
  return r;
}
test('media GET verification probes both endpoints once, Range 0-1, and expires after six hours', async () => {
  let now = 0; let calls = 0;
  const verifier = new MediaVerification(async (url, init) => {
    calls++;
    expect(init.redirect).toBe('manual'); expect(init.credentials).toBe('omit');
    expect(init.method).toBe('GET'); expect(init.headers).toEqual({ Range: 'bytes=0-1' });
    return response(url);
  }, () => now);
  expect(await Promise.all([verifier.verify('a/wifi', urls), verifier.verify('a/wifi', urls)])).toEqual([true, true]);
  expect(calls).toBe(2);
  expect(await verifier.verify('a/wifi', urls)).toBe(true); expect(calls).toBe(2);
  now = MEDIA_VERIFICATION_TTL_MS;
  expect(verifier.verified('a/wifi')).toBe(false);
  expect(await verifier.verify('a/wifi', urls)).toBe(true); expect(calls).toBe(4);
  for (const key of ['b/wifi', 'b/new-base/wifi', 'b/new-base/cellular']) {
    expect(await verifier.verify(key, urls)).toBe(true);
  }
  expect(calls).toBe(10);
});
test('every 3xx, final-origin change, opaque response or failed probe falls back', async () => {
  for (const status of [301, 302, 303, 307, 308, 401, 500]) {
    const verifier = new MediaVerification(async url => response(url, status));
    expect(await verifier.verify('a', urls)).toBe(false);
  }
  const changed = new MediaVerification(async url => response(url, 206, 'https://elsewhere.test/media'));
  expect(await changed.verify('a', urls)).toBe(false);
  const failed = new MediaVerification(async () => { throw new Error('redirect refused'); });
  expect(await failed.verify('a', urls)).toBe(false);
});
test('invalidating an inflight session never promotes its stale result', async () => {
  let finish!: () => void;
  const wait = new Promise<void>(resolve => { finish = resolve; });
  const verifier = new MediaVerification(async url => { await wait; return response(url); });
  const old = verifier.verify('a', urls);
  verifier.reset('b'); finish();
  expect(await old).toBe(false); expect(verifier.verified('a')).toBe(false);
});

test('a denied download cannot force a permitted stream into whole-file staging', async () => {
  const fetchProbe = async (url: string) => response(url, url.includes('/download') ? 403 : 206);
  const downloads = new MediaVerification(fetchProbe);
  const playback = new MediaVerification(fetchProbe, Date.now, 1);
  expect(await downloads.verify('a/wifi', urls)).toBe(false);
  expect(await playback.verify('a/wifi', [urls[0]])).toBe(true);
  expect(playback.verified('a/wifi')).toBe(true);
  expect(downloads.verified('a/wifi')).toBe(false);
});

test('stream-only verification keeps redirect, error and scope boundaries', async () => {
  for (const status of [301, 302, 303, 307, 308, 401, 403, 500]) {
    const verifier = new MediaVerification(async url => response(url,status), Date.now, 1);
    expect(await verifier.verify('a/wifi',[urls[0]])).toBe(false);
  }
  const crossOrigin = new MediaVerification(async url => response(url,206,'https://elsewhere.test/media'), Date.now, 1);
  expect(await crossOrigin.verify('a/wifi',[urls[0]])).toBe(false);
  const verifier = new MediaVerification(async url => response(url), Date.now, 1);
  expect(await verifier.verify('a/wifi',[])).toBe(false);
  expect(await verifier.verify('a/wifi',urls)).toBe(false);
  expect(await verifier.verify('a/wifi',[urls[0]])).toBe(true);
  verifier.reset('b/wifi');
  expect(verifier.verified('a/wifi')).toBe(false);
});

test('a transient probe failure cannot force full-file staging for the next six hours', async () => {
  let now = 0; let calls = 0;
  const verifier = new MediaVerification(async url => response(url, ++calls === 1 ? 503 : 206), () => now, 1);
  expect(await verifier.verify('a/wifi',[urls[0]])).toBe(false);
  now = MEDIA_VERIFICATION_RETRY_MS - 1;
  expect(await verifier.verify('a/wifi',[urls[0]])).toBe(false);
  expect(calls).toBe(1);
  now++;
  expect(await verifier.verify('a/wifi',[urls[0]])).toBe(true);
  expect(calls).toBe(2);
});

test('a probe that never reached the server is inconclusive and is not remembered', async () => {
  let calls = 0;
  let fail: () => never = () => { throw new TypeError('Network request failed'); };
  const verifier = new MediaVerification(async url => { calls++; fail(); return response(url); }, Date.now, 1);
  expect(await verifier.verify('a/cellular', [urls[0]])).toBeNull();
  fail = () => { throw Object.assign(new Error('Aborted'), { name: 'AbortError' }); };
  expect(await verifier.verify('a/cellular', [urls[0]])).toBeNull();
  expect(verifier.verified('a/cellular')).toBe(false);
  fail = (() => undefined) as unknown as () => never;
  expect(await verifier.verify('a/cellular', [urls[0]])).toBe(true);
  expect(calls).toBe(3);
});
