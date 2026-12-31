import { useEffect } from 'react';
import { observeArtwork, useArtworkStore } from './runtime';

/** Revisions and local files update visible covers without re-fetching unchanged images. */
export function useArtwork(accountId: string | undefined, coverArt: string | null | undefined) {
  const epoch = useArtworkStore(s => s.accountId === accountId ? s.epoch : '');
  // The maps are mutated in place (viewState.ts). Each store notification re-runs these selectors,
  // and they return primitives, so a changed cover still re-renders.
  const revision = useArtworkStore(s => s.accountId === accountId && coverArt ? s.revisions.get(coverArt) ?? '' : '');
  const localUri = useArtworkStore(s => s.accountId === accountId && coverArt ? s.files.get(coverArt) ?? null : null);
  useEffect(() => {
    if (accountId && coverArt) observeArtwork(accountId, coverArt);
  }, [accountId, coverArt]);
  return { suffix: epoch || revision ? `${epoch}:${revision}` : '', localUri };
}
