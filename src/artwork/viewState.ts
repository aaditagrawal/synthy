import type { ArtworkRecord } from './repository';

export interface ArtworkViewState {
  accountId: string | null;
  revisions: Record<string, string>;
  files: Record<string, string | null>;
}

/** Build one UI update per observed batch; unchanged covers preserve both map identities. */
export function artworkViewPatch(state: ArtworkViewState, records: readonly ArtworkRecord[], accountId: string,
  observed: boolean, resolve: (accountId: string, fileName: string | null) => string | null): Pick<ArtworkViewState, 'revisions' | 'files'> | null {
  if (state.accountId !== accountId) return null;
  let revisions = state.revisions;
  let files = state.files;
  for (const record of records) {
    // A manual check can cover thousands of disk entries outside the UI's working set.
    if (!observed && !Object.hasOwn(state.revisions, record.coverArt)) continue;
    const uri = resolve(accountId, record.fileName);
    if (state.revisions[record.coverArt] === record.revision && state.files[record.coverArt] === uri) continue;
    if (revisions === state.revisions) { revisions = { ...revisions }; files = { ...files }; }
    revisions[record.coverArt] = record.revision;
    files[record.coverArt] = uri;
  }
  return revisions === state.revisions ? null : { revisions, files };
}
