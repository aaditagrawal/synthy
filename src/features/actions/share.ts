// Whether the signed-in Navidrome allows shares. Navidrome answers the share endpoints with
// HTTP 501 when `EnableSharing` is off, so the first getShares per account tells us; until then
// Share is offered and an honest message explains a refusal. Pure (zustand + api/errors only).

import { create } from 'zustand';

import { friendlyMessage, isSubsonicError } from '@/api/errors';

export type ShareSupport = 'unknown' | 'yes' | 'no';

interface ShareSupportState {
  byAccount: Record<string, 'yes' | 'no'>;
}

export const useShareSupportStore = create<ShareSupportState>()(() => ({ byAccount: {} }));

export const MSG_SHARING_OFF = 'Sharing is turned off on this Navidrome server. An admin can enable it with EnableSharing.';

/** True when the error means the server has sharing disabled (not a transient failure). */
export function isSharingDisabledError(e: unknown): boolean {
  if (!isSubsonicError(e)) return false;
  return e.httpStatus === 501 || e.kind === 'unsupported';
}

export function shareErrorMessage(e: unknown): string {
  return isSharingDisabledError(e) ? MSG_SHARING_OFF : `Could not create a share link. ${friendlyMessage(e)}`;
}

export function shareSupport(accountId: string | null | undefined): ShareSupport {
  if (!accountId) return 'unknown';
  return useShareSupportStore.getState().byAccount[accountId] ?? 'unknown';
}

export function useShareSupport(accountId: string | null | undefined): ShareSupport {
  return useShareSupportStore((s) => (accountId ? (s.byAccount[accountId] ?? 'unknown') : 'unknown'));
}

export function markShareSupport(accountId: string, value: 'yes' | 'no'): void {
  useShareSupportStore.setState((s) => (s.byAccount[accountId] === value ? s : { byAccount: { ...s.byAccount, [accountId]: value } }));
}

/** Record the outcome of any share call (success → yes, sharing-disabled error → no). */
export function noteShareOutcome(accountId: string | null | undefined, error?: unknown): void {
  if (!accountId) return;
  if (error === undefined) markShareSupport(accountId, 'yes');
  else if (isSharingDisabledError(error)) markShareSupport(accountId, 'no');
}

const inFlight = new Map<string, Promise<void>>();

/** Probes once per account per app session; transient failures leave the state unknown. */
export function probeShareSupport(accountId: string | null | undefined, getShares: () => Promise<unknown>): Promise<void> {
  if (!accountId || shareSupport(accountId) !== 'unknown') return Promise.resolve();
  const existing = inFlight.get(accountId);
  if (existing) return existing;
  const p = getShares()
    .then(
      () => noteShareOutcome(accountId),
      (e) => noteShareOutcome(accountId, e),
    )
    .finally(() => inFlight.delete(accountId));
  inFlight.set(accountId, p);
  return p;
}
