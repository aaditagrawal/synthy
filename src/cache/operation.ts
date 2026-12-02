export type CacheAction = 'refresh' | 'invalidate';
export interface MaintenanceDeps {
  check(): void;
  stop(): Promise<void>;
  invalidate(): Promise<void>;
  sync(): Promise<void>;
  artwork(): Promise<void>;
  details(): Promise<void>;
  phase(value: 'stopping' | 'clearing' | 'syncing' | 'artwork' | 'details'): void;
}

/** Explicit refresh keeps good cached bytes on failure; invalidation is a separate operation. */
export async function maintainCache(action: CacheAction, deps: MaintenanceDeps): Promise<void> {
  deps.check(); deps.phase('stopping'); await deps.stop(); deps.check();
  if (action === 'invalidate') {
    deps.phase('clearing'); await deps.invalidate(); deps.check();
    return;
  }
  deps.phase('syncing'); await deps.sync(); deps.check();
  deps.phase('details'); await deps.details(); deps.check();
  // Details can introduce a new cover id. Check artwork last so the result includes those covers.
  deps.phase('artwork'); await deps.artwork(); deps.check();
}
