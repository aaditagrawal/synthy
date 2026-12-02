import { useEffect } from 'react';
import { observeArtwork, useArtworkStore } from './runtime';

/** Revisions and local files update visible covers without re-fetching unchanged images. */
export function useArtwork(accountId: string | undefined, coverArt: string | null | undefined) {
  const epoch = useArtworkStore(s => s.accountId === accountId ? s.epoch : '');
  const revision = useArtworkStore(s => s.accountId === accountId && coverArt ? s.revisions[coverArt] ?? '' : '');
  const localUri = useArtworkStore(s => s.accountId === accountId && coverArt ? s.files[coverArt] ?? null : null);
  useEffect(() => {
    if (accountId && coverArt) observeArtwork(accountId, coverArt);
  }, [accountId, coverArt]);
  return { suffix: epoch || revision ? `${epoch}:${revision}` : '', localUri };
}
