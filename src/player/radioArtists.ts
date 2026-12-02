// Similar artists for radio (getArtistInfo2 `similarArtist`), read from the artist_info cache so radio
// works offline and from Android Auto's headless task, refreshed in the background when stale.
import { getArtistInfo } from '../db/repo/artists';
import { refreshArtist } from '../db/sync';
import type { ArtistInfoRow } from '../db/types';
import type { SimilarArtistRef } from '../mixes/radio';

const FRESH_MS = 7 * 24 * 3_600_000;

function refs(info: ArtistInfoRow | null): SimilarArtistRef[] {
  if (!info) return [];
  return info.similar.filter((a) => a.inLibrary && a.id).map((a) => ({ id: a.id, name: a.name }));
}

async function cached(artistId: string): Promise<ArtistInfoRow | null> {
  try {
    return await getArtistInfo(artistId);
  } catch {
    return null;
  }
}

/**
 * The cached list when it is fresh or the device is offline; otherwise a refresh bounded by `waitMs`
 * (the refresh keeps running and caches its answer for the next radio).
 */
export async function similarArtistsFor(artistId: string, opts: { online: boolean; waitMs: number }): Promise<SimilarArtistRef[]> {
  const info = await cached(artistId);
  if (!opts.online || (info && Date.now() - info.fetchedAt < FRESH_MS)) return refs(info);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refreshed = refreshArtist(artistId, { maxAgeMs: FRESH_MS }).then(() => cached(artistId), () => info);
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), opts.waitMs); });
  try {
    return refs((await Promise.race([refreshed, timeout])) ?? info);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
