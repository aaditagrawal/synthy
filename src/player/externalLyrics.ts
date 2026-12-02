import { parseLegacy, type LyricsDoc } from './lyricsParse';

export const EXTERNAL_LYRICS_LIMIT = 1024 * 1024;
export interface LyricsLookupMetadata { title: string; artist: string; album?: string; duration: number }
export type ExternalLyricsResult =
  | { kind: 'synced' | 'plain'; docs: LyricsDoc[] }
  | { kind: 'instrumental' | 'missing'; docs: [] };
const normalized = (s: string) => s.normalize('NFKC').toLocaleLowerCase('en').trim().replace(/\s+/g, ' ');

/** Fallback requested by the open Lyrics view. No account credentials enter this request. */
export async function requestExternalLyrics(meta: LyricsLookupMetadata,
  request: (url: string, init: RequestInit) => Promise<Response>, signal?: AbortSignal): Promise<ExternalLyricsResult> {
  if (!meta.title.trim() || !meta.artist.trim() || !(meta.duration > 0)) throw new Error('Title, artist and duration are needed for lyrics lookup.');
  const url = new URL('https://lrclib.net/api/get');
  url.searchParams.set('track_name', meta.title); url.searchParams.set('artist_name', meta.artist);
  if (meta.album) url.searchParams.set('album_name', meta.album);
  url.searchParams.set('duration', String(meta.duration));
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort);
  const timer = setTimeout(abort, 15_000);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await request(url.toString(), { method: 'GET', redirect: 'manual', credentials: 'omit', cache: 'no-store',
      headers: { Accept: 'application/json', 'User-Agent': 'Synthy/1.0.3 (lyrics)' }, signal: controller.signal });
    if (response.status === 404) { await response.body?.cancel(); return { kind: 'missing', docs: [] }; }
    if (!response.ok || response.redirected || response.type === 'opaqueredirect' ||
      response.url && new URL(response.url).origin !== url.origin) throw new Error('Lyrics lookup could not be completed.');
    const announced = Number(response.headers.get('content-length'));
    if (announced > EXTERNAL_LYRICS_LIMIT) throw new Error('Lyrics response is too large.');
    reader = response.body?.getReader();
    const chunks: Uint8Array[] = []; let bytes = 0;
    for (;;) {
      const chunk = await reader?.read();
      if (!chunk || chunk.done) break;
      bytes += chunk.value.length;
      if (bytes > EXTERNAL_LYRICS_LIMIT) throw new Error('Lyrics response is too large.');
      chunks.push(chunk.value);
    }
    const body = new Uint8Array(bytes); let offset = 0;
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.length; }
    const result: unknown = JSON.parse(new TextDecoder().decode(body));
    if (!result || typeof result !== 'object') throw new Error('Invalid lyrics response.');
    const r = result as Record<string, unknown>;
    if (typeof r.trackName !== 'string' || typeof r.artistName !== 'string' || typeof r.duration !== 'number' ||
      normalized(r.trackName) !== normalized(meta.title) || normalized(r.artistName) !== normalized(meta.artist) ||
      !Number.isFinite(r.duration) || Math.abs(r.duration - meta.duration) > 2) throw new Error('The lyrics result does not match this recording.');
    if (r.instrumental === true) return { kind: 'instrumental', docs: [] };
    const synced = typeof r.syncedLyrics === 'string' ? parseLegacy(r.syncedLyrics) : [];
    if (synced.some(doc => doc.synced)) return { kind: 'synced', docs: synced };
    const plain = typeof r.plainLyrics === 'string' ? parseLegacy(r.plainLyrics) : synced;
    return plain.length ? { kind: 'plain', docs: plain } : { kind: 'missing', docs: [] };
  } finally {
    clearTimeout(timer); controller.abort(); signal?.removeEventListener('abort', abort);
    await reader?.cancel().catch(() => undefined);
  }
}
