// Caption for what a mix may draw from right now (parity W13). The scope itself (this account, the
// selected music folder, offline READY downloads only) is applied with the mixes module's
// eligibleForScope through features/home/mixScope, shared with Home. Pure so it is bun-testable.

export interface ScopeLabelInput {
  offline: boolean;
  count: number;
  /** A specific music folder is selected in Settings (the synced catalog only holds that folder). */
  folderSelected: boolean;
}

function songs(n: number): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? 'song' : 'songs'}`;
}

/** One quiet line shown near the mixes so the listener knows what they are drawn from. */
export function scopeLabel({ offline, count, folderSelected }: ScopeLabelInput): string {
  if (offline) return `Offline · only your ${count.toLocaleString('en-US')} downloaded ${count === 1 ? 'song' : 'songs'}`;
  return `${folderSelected ? 'Selected music folder' : 'Whole library'} · ${songs(count)}`;
}
