// Conditional image reads share the app's offline/redirect boundary. Only validated bytes
// reach image loaders; signed URLs are built for the request and never persisted.
import { abortError } from './response';
import { httpError, SubsonicError } from './errors';
import { assertNetworkAllowed, onNetworkBlocked } from './networkPolicy';
import { checkRedirect, manualFetch } from './transport';
import type { Account } from './types';
import { coverArtUrl } from './urls';
import { MAX_ART_BYTES, sniff, validateImageBody } from '../downloads/policy';

export interface ArtworkValidators { etag: string | null; lastModified: string | null }
export type ArtworkResponse = ArtworkValidators & ({ unchanged: true; bytes?: never } | { unchanged: false; bytes: Uint8Array });

export async function fetchArtwork(account: Account, coverArt: string, previous: ArtworkValidators | null,
  opts: { signal?: AbortSignal; fetchImpl?: typeof fetch; timeoutMs?: number } = {}): Promise<ArtworkResponse> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const off = onNetworkBlocked(abort);
  opts.signal?.addEventListener('abort', abort, { once: true });
  if (opts.signal?.aborted) abort();
  const timer = setTimeout(abort, opts.timeoutMs ?? 10_000);
  let response: Response | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const headers: Record<string, string> = { 'Cache-Control': 'no-cache' };
    if (previous?.etag) headers['If-None-Match'] = previous.etag;
    else if (previous?.lastModified) headers['If-Modified-Since'] = previous.lastModified;
    const url = coverArtUrl(account, coverArt, 1200);
    if (controller.signal.aborted) throw abortError();
    response = await manualFetch(url, { headers, signal: controller.signal }, opts.fetchImpl);
    if (controller.signal.aborted) throw abortError();
    const validators = { etag: response.headers.get('etag') ?? previous?.etag ?? null,
      lastModified: response.headers.get('last-modified') ?? previous?.lastModified ?? null };
    // 304 is a conditional hit, not a redirect. Other 3xx responses stay forbidden.
    if (response.status === 304 && (previous?.etag || previous?.lastModified)) return { unchanged: true, ...validators };
    checkRedirect(response, url);
    if (!response.ok) throw httpError(response.status, 'getCoverArt');
    const length = Number(response.headers.get('content-length'));
    if (length > MAX_ART_BYTES) throw new SubsonicError('Cover image is too large', { kind: 'invalid' });
    reader = response.body?.getReader();
    if (!reader) throw new SubsonicError('Empty cover image', { kind: 'invalid' });
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      assertNetworkAllowed();
      if (controller.signal.aborted) throw abortError();
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_ART_BYTES) throw new SubsonicError('Cover image is too large', { kind: 'invalid' });
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
    if (Number.isFinite(length) && length > 0 && size !== length) {
      throw new SubsonicError('Incomplete cover image', { kind: 'invalid' });
    }
    if (!validateImageBody(sniff(bytes.subarray(0, 4096)), size)) {
      throw new SubsonicError('The server did not return a cover image', { kind: 'invalid' });
    }
    assertNetworkAllowed();
    if (controller.signal.aborted) throw abortError();
    // Missing validators on a 200 must not inherit the old image's validators.
    return { unchanged: false, bytes, etag: response.headers.get('etag'), lastModified: response.headers.get('last-modified') };
  } finally {
    clearTimeout(timer); off(); opts.signal?.removeEventListener('abort', abort);
    await reader?.cancel().catch(() => undefined);
    if (!reader) await response?.body?.cancel().catch(() => undefined);
  }
}
