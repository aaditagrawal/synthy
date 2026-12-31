import type { ArtworkRecord } from './repository';

/**
 * In-memory view of the covers the UI has observed this session. The maps are mutable and are
 * updated in place, so a batch costs O(batch) however many covers the session has seen; copying
 * them on every 100 ms batch grew quadratically over a long scroll. Readers must not hold on to
 * the maps as snapshots. Subscribers learn about changes through the store's `version` counter.
 */
export interface ArtworkViewState {
  accountId: string | null;
  /** Every key is in the working set, including covers with no local file yet ('' / null). */
  revisions: Map<string, string>;
  files: Map<string, string | null>;
}

/**
 * Apply one batch in place. Returns true only when a value that `useArtwork` reads changed, so the
 * caller notifies subscribers. A newly observed cover with no local file joins the working set
 * (a later manual check may publish its file) but reads the same as a missing key, so it alone
 * does not notify.
 */
export function applyArtworkBatch(state: ArtworkViewState, records: readonly ArtworkRecord[], accountId: string,
  observed: boolean, resolve: (accountId: string, fileName: string | null) => string | null): boolean {
  if (state.accountId !== accountId) return false;
  let changed = false;
  for (const record of records) {
    const known = state.revisions.has(record.coverArt);
    // A manual check can cover thousands of disk entries outside the UI's working set.
    if (!observed && !known) continue;
    const uri = resolve(accountId, record.fileName);
    const revision = state.revisions.get(record.coverArt) ?? '';
    const file = state.files.get(record.coverArt) ?? null;
    if (known && revision === record.revision && file === uri) continue;
    state.revisions.set(record.coverArt, record.revision);
    state.files.set(record.coverArt, uri);
    if (revision !== record.revision || file !== uri) changed = true;
  }
  return changed;
}
