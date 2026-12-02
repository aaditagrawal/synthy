import { isAbortError } from '../api/errors';
import type { ExternalLyricsResult } from './externalLyrics';
import type { LyricsDoc } from './lyricsParse';

export interface ResolvedLyrics {
  docs: LyricsDoc[];
  stale: boolean;
  source: 'navidrome' | 'lrclib';
  instrumental?: boolean;
}

/** Opening Lyrics asks for the complete lookup, including the fallback and its offline cache. */
export async function resolveLyrics(
  server: () => Promise<{ docs: LyricsDoc[]; stale: boolean }>,
  external: () => Promise<ExternalLyricsResult>,
): Promise<ResolvedLyrics> {
  try {
    const result = await server();
    if (result.docs.length) return { ...result, source: 'navidrome' };
  } catch (error) {
    if (isAbortError(error)) throw error;
    // A server without lyrics, an unavailable endpoint and an offline cache miss can all
    // still be satisfied by the fallback's own cache. Its loader enforces network policy.
  }
  const result = await external();
  return { docs: result.docs, stale: false, source: 'lrclib', instrumental: result.kind === 'instrumental' };
}
