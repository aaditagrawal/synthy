import type { Account } from '../api/types';
import { guardedFetch } from '../api/transport';
import { downloadUrl, streamUrl } from '../api/urls';
import { getAccount, useSession } from '../state/session';
import { isOfflineNow, useNetwork } from './network';
import { MediaVerification } from './mediaVerificationCore';

const verification = new MediaVerification(guardedFetch);
const streamVerification = new MediaVerification(guardedFetch, Date.now, 1);
function resetVerification(): void {
  verification.reset();
  streamVerification.reset();
}
const scope = (a: Account) => `${a.id}\0${a.baseUrl}\0${useNetwork.getState().type}`;
useSession.subscribe((s, prev) => {
  if (s.account !== prev.account) resetVerification();
});
useNetwork.subscribe((s, prev) => {
  if (s.type !== prev.type || s.online !== prev.online) resetVerification();
});

export function mediaIsVerified(account: Account): boolean {
  return !isOfflineNow() && getAccount() === account && verification.verified(scope(account));
}

/** Playback needs the stream endpoint only; download permission is independent. */
export function streamIsVerified(account: Account): boolean {
  return !isOfflineNow() && getAccount() === account &&
    (verification.verified(scope(account)) || streamVerification.verified(scope(account)));
}

/** Null means the probe never reached the server; callers must not treat that as a refusal. */
export async function verifyStreamEndpoint(account: Account, songId: string): Promise<boolean | null> {
  if (isOfflineNow() || getAccount() !== account) return false;
  if (streamIsVerified(account)) return true;
  const key = scope(account);
  const ok = await streamVerification.verify(key, [streamUrl(account, songId, { kind: 'original' })]);
  if (ok === null) return null;
  return ok && !isOfflineNow() && getAccount() === account && streamVerification.verified(key);
}

export async function verifyMediaEndpoints(account: Account, songId: string): Promise<boolean> {
  if (isOfflineNow() || getAccount() !== account) return false;
  const key = scope(account);
  const ok = await verification.verify(key, [
    streamUrl(account, songId, { kind: 'original' }), downloadUrl(account, songId, { kind: 'original' }),
  ]);
  return ok === true && !isOfflineNow() && getAccount() === account && verification.verified(key);
}
