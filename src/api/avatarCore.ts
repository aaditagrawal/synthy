import { abortError, checkEnvelope, parseEnvelope } from './response';
import { SubsonicError, httpError } from './errors';
import { assertNetworkAllowed, onNetworkBlocked } from './networkPolicy';
import { guardedFetch, manualFetch, RedirectError } from './transport';
import type { Account } from './types';
import { avatarUrl } from './urls';

export interface AvatarImage { bytes: Uint8Array; contentType: string; source: 'server' | 'gravatar' }

/** ND 0.64 redirects only to Gravatar. Rebuild the target so no server credentials survive. */
export function gravatarRedirect(location: string): string {
  let url: URL;
  try { url = new URL(location); } catch { throw new RedirectError(); }
  if (url.protocol !== 'https:' || !['gravatar.com', 'www.gravatar.com', 'secure.gravatar.com'].includes(url.hostname) ||
    url.port || !/^\/avatar\/[a-f0-9]{32}(?:[a-f0-9]{32})?\/?$/i.test(url.pathname)) throw new RedirectError();
  const safe = new URL(`https://${url.hostname}${url.pathname}`);
  const size = url.searchParams.get('s');
  if (size && /^\d{1,4}$/.test(size)) safe.searchParams.set('s', String(Math.min(2048, Math.max(1, Number(size)))));
  return safe.toString();
}

export async function fetchAvatarImage(account: Account, opts: { username?: string; signal?: AbortSignal;
  fetchImpl?: typeof fetch; timeoutMs?: number } = {}): Promise<AvatarImage> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const unsubscribe = onNetworkBlocked(abort);
  opts.signal?.addEventListener('abort', abort);
  if (opts.signal?.aborted) abort();
  const timer = setTimeout(abort, opts.timeoutMs ?? 15_000);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let response: Response | undefined;
  try {
    assertNetworkAllowed();
    if (controller.signal.aborted) throw abortError();
    response = await manualFetch(avatarUrl(account, opts.username), { signal: controller.signal }, opts.fetchImpl);
    let source: AvatarImage['source'] = 'server';
    if (response.status >= 300 && response.status < 400) {
      const target = gravatarRedirect(response.headers.get('location') ?? '');
      if ([account.token, account.salt].some(secret => secret.length >= 4 && target.toLowerCase().includes(secret.toLowerCase()))) {
        throw new RedirectError();
      }
      await response.body?.cancel();
      // A fresh credential-free request. No headers, cookies, body or server query are copied.
      response = await guardedFetch(target, { signal: controller.signal }, opts.fetchImpl);
      source = 'gravatar';
    }
    if (!response.ok) throw httpError(response.status, 'getAvatar');
    reader = response.body?.getReader();
    if (!reader) throw new SubsonicError('Empty avatar response', { kind: 'invalid' });
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      assertNetworkAllowed();
      if (controller.signal.aborted) throw abortError();
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 2 * 1024 * 1024) throw new SubsonicError('Avatar image is too large', { kind: 'invalid' });
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let at = 0;
    for (const part of chunks) { bytes.set(part, at); at += part.length; }
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('json')) {
      const envelope = parseEnvelope(new TextDecoder().decode(bytes));
      if (envelope) checkEnvelope(envelope, 'getAvatar');
    }
    const png = bytes.length > 24 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71;
    const jpeg = bytes.length > 20 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    const gif = bytes.length > 13 && String.fromCharCode(...bytes.slice(0, 3)) === 'GIF';
    const webp = bytes.length > 20 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP';
    if (!png && !jpeg && !gif && !webp) throw new SubsonicError('Invalid avatar image', { kind: 'invalid', method: 'getAvatar' });
    assertNetworkAllowed();
    return { bytes, contentType: png ? 'image/png' : jpeg ? 'image/jpeg' : gif ? 'image/gif' : 'image/webp', source };
  } catch (e) {
    if (e instanceof SubsonicError) throw e;
    assertNetworkAllowed();
    if (opts.signal?.aborted) throw abortError();
    throw new SubsonicError('Avatar request failed', { kind: 'network', method: 'getAvatar' });
  } finally {
    await reader?.cancel().catch(() => undefined);
    if (!reader) await response?.body?.cancel().catch(() => undefined);
    clearTimeout(timer); unsubscribe(); opts.signal?.removeEventListener('abort', abort);
  }
}
