/**
 * Pure: run network work now when online, otherwise once the device comes back online (offline mode switched off
 * or connectivity restored). Boot uses it so an offline launch sends no requests at all (review F01).
 */
export interface OnlineGateDeps {
  isOffline(): boolean;
  /** Subscribe to anything that can end the offline state; returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
}

/** Returns a cancel function (sign-out, account switch). `work` runs at most once. */
export function runWhenOnline(deps: OnlineGateDeps, work: () => void): () => void {
  if (!deps.isOffline()) {
    work();
    return () => {};
  }
  let done = false;
  let unsubscribe: (() => void) | null = null;
  const stop = () => {
    done = true;
    unsubscribe?.();
    unsubscribe = null;
  };
  unsubscribe = deps.subscribe(() => {
    if (done || deps.isOffline()) return;
    stop();
    work();
  });
  if (done) unsubscribe();
  return stop;
}
