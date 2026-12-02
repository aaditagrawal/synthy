/**
 * Pure boot orchestration. All side effects are injected so the order and failure
 * semantics can be tested with `bun test` without React Native.
 *
 * Order (ARCHITECTURE §Routing): hydrateSession → (signed in) openAccountDb →
 * player.init → downloads.init → syncLibrary in the background (never awaited).
 */

export interface BootDeps {
  hydrateSession(): Promise<void>;
  /** Current account id after hydration, or null when signed out. */
  currentAccountId(): string | null;
  openAccountDb(accountId: string): Promise<unknown>;
  initPlayer(): Promise<void>;
  initDownloads(): Promise<void>;
  syncLibrary(): Promise<void>;
  /** Non-fatal problems (player/downloads/sync) are reported here, never thrown. */
  onWarning?(step: BootStep, error: unknown): void;
  /**
   * A hydrate failure that must not read as "signed out" (saved credentials exist but could not be read, e.g. the
   * device is locked): boot stops with a retryable session error instead of dropping the user to Welcome.
   */
  isRetryableSessionError?(error: unknown): boolean;
}

export type BootStep = 'session' | 'database' | 'player' | 'downloads' | 'sync';

export type BootResult =
  | { status: 'signedOut' }
  | { status: 'signedIn'; accountId: string; warnings: BootStep[] }
  | { status: 'error'; step: BootStep; error: unknown };

/** Boot the app from cold start: hydrate the persisted session, then start the account. */
export async function runBoot(deps: BootDeps): Promise<BootResult> {
  try {
    await deps.hydrateSession();
  } catch (error) {
    if (deps.isRetryableSessionError?.(error)) return { status: 'error', step: 'session', error };
    // Anything else is treated as signed out, so the caller shows Welcome instead of a dead splash.
    deps.onWarning?.('session', error);
    return { status: 'signedOut' };
  }
  const accountId = deps.currentAccountId();
  if (!accountId) return { status: 'signedOut' };
  return startAccount(accountId, deps);
}

/**
 * Start services for a signed-in account. Used at cold boot and right after login.
 * The database is required (every screen renders from SQLite first); player and
 * downloads failures degrade gracefully; sync is fire-and-forget.
 */
export async function startAccount(
  accountId: string,
  deps: Omit<BootDeps, 'hydrateSession' | 'currentAccountId'>,
): Promise<BootResult> {
  try {
    await deps.openAccountDb(accountId);
  } catch (error) {
    return { status: 'error', step: 'database', error };
  }

  const warnings: BootStep[] = [];
  try {
    await deps.initPlayer();
  } catch (error) {
    warnings.push('player');
    deps.onWarning?.('player', error);
  }
  try {
    await deps.initDownloads();
  } catch (error) {
    warnings.push('downloads');
    deps.onWarning?.('downloads', error);
  }

  // Library sync runs in the background; its progress is exposed by useSyncStore.
  void Promise.resolve()
    .then(() => deps.syncLibrary())
    .catch((error: unknown) => deps.onWarning?.('sync', error));

  return { status: 'signedIn', accountId, warnings };
}
