/**
 * Cached mix-engine input (library projection + local listening history) for Home's daily mixtape,
 * rediscover shelf and mix cards. The library projection is rebuilt only when songs, likes or READY downloads change;
 * history (at most 2,000 rows) reloads separately so a finished song never re-reads the catalog.
 *
 * Each track carries its origin (parity W13, `eligibleForScope`): the account whose database was open when the
 * query started, and the row's own authoritative catalog folder from `allSongsForMix` (review r2 F03: songs cached
 * from an account-wide playlist or album detail are not catalog members and never get the selection stamped on).
 * The account is captured with the query, never re-read after the await, so a switch meanwhile fails closed.
 */
import { currentAccountId, dbEpoch, subscribe } from '@/db/core';
import { listenEvents } from '@/db/repo/history';
import { allSongsForMix, mixCatalogSize } from '@/db/repo/songs';
import type { ListenEvent, MixTrack } from '@/mixes';

export interface MixInput {
  tracks: MixTrack[];
  history: ListenEvent[];
}

interface Entry<T> {
  epoch: number;
  value: Promise<T>;
}

let tracksCache: Entry<MixTrack[]> | null = null;
let historyCache: Entry<ListenEvent[]> | null = null;

// Tracks carry READY membership (`sources`), so READY changes reset them too. Play-count bumps ('plays') do
// not: local plays reach the engine through history, which reloads separately.
subscribe(['songs', 'starred', 'downloaded'], () => {
  tracksCache = null;
});
subscribe(['history'], () => {
  historyCache = null;
});

function cached<T>(get: () => Entry<T> | null, set: (e: Entry<T> | null) => void, load: () => Promise<T>): Promise<T> {
  const epoch = dbEpoch();
  const hit = get();
  if (hit && hit.epoch === epoch) return hit.value;
  const entry: Entry<T> = { epoch, value: load() };
  set(entry);
  entry.value.catch(() => {
    if (get() === entry) set(null);
  });
  return entry.value;
}

async function loadTracks(ids?: readonly string[]): Promise<MixTrack[]> {
  const accountId = currentAccountId() ?? undefined;
  const rows = await allSongsForMix(ids);
  return rows.map((r) => ({ ...r, accountId }));
}

export async function loadMixInput(savedDailyIds?: readonly string[]): Promise<MixInput> {
  // A saved daily selection needs only its own rows and the tracks referenced by
  // Rediscover's bounded history. A fresh generation still reads the complete catalog.
  const epoch = dbEpoch();
  if (savedDailyIds && tracksCache?.epoch !== epoch) {
    const history = await cached(() => historyCache, (e) => (historyCache = e), listenEvents);
    if (dbEpoch() !== epoch) throw new Error('The account changed while loading Home.');
    const ids = new Set(savedDailyIds);
    for (const event of history) {
      if (event.completed || event.listenedMs >= 30_000) ids.add(event.trackId);
    }
    // When history already covers most of a small library, scanning its catalog
    // once is cheaper than thousands of individual primary-key lookups.
    const dense = ids.size >= 512 && (await mixCatalogSize()) <= ids.size * 1.25;
    if (dbEpoch() !== epoch) throw new Error('The account changed while loading Home.');
    if (dense) {
      const tracks = await cached(() => tracksCache, (e) => (tracksCache = e), loadTracks);
      return { tracks, history };
    }
    return { tracks: await loadTracks([...ids]), history };
  }
  const [tracks, history] = await Promise.all([
    cached(() => tracksCache, (e) => (tracksCache = e), loadTracks),
    cached(() => historyCache, (e) => (historyCache = e), listenEvents),
  ]);
  return { tracks, history };
}
