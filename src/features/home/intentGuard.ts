/**
 * Playback-intent reservation for actions that must await before they can play (Home mixes, Profile "play liked").
 * A reservation stays current only while no newer reservation was made, the account is unchanged and no user
 * action changed what the player intends to play (queue, context, play/pause). Pure: the store is injected.
 */

export interface IntentStore<S> {
  getState(): S;
  subscribe(listener: (state: S, prev: S) => void): () => void;
}

export interface IntentDeps<S> {
  accountId(): string | null;
  store: IntentStore<S>;
  /** True when a state change reflects a newer user intent (not progress/buffering). */
  superseded(state: S, prev: S): boolean;
  /**
   * The player's own intent generation (`player.reserveIntent` / `isIntentCurrent`). It also moves on transport
   * commands that leave queue/context/playIntent alone, such as an in-app or OS Next (review r2 F01), so a mix that
   * finishes after the user skipped never replaces the song they skipped to.
   */
  player?: { reserveIntent(): number; isIntentCurrent(token: number): boolean };
}

export interface IntentReservation {
  /** Account the work was started for (use it instead of re-reading the session after an await). */
  readonly accountId: string | null;
  /** Still safe to start playback. */
  readonly current: boolean;
  /** Stop watching the store (call before handing over to the player, and in finally). */
  release(): void;
}

let latest = 0;

export function reserveIntent<S>(deps: IntentDeps<S>): IntentReservation {
  const generation = ++latest;
  const accountId = deps.accountId();
  const playerToken = deps.player?.reserveIntent() ?? null;
  let superseded = false;
  let unsubscribe: (() => void) | null = deps.store.subscribe((state, prev) => {
    if (deps.superseded(state, prev)) superseded = true;
  });
  return {
    accountId,
    get current() {
      return (
        accountId !== null &&
        !superseded &&
        generation === latest &&
        deps.accountId() === accountId &&
        (playerToken === null || deps.player?.isIntentCurrent(playerToken) === true)
      );
    },
    release() {
      unsubscribe?.();
      unsubscribe = null;
    },
  };
}

/** Fields of the player state that only change when someone chose to play, pause or replace the queue. */
export interface PlaybackIntentFields {
  queue: unknown;
  context: unknown;
  playIntent: boolean;
}

/**
 * Index changes are not counted: the player advances on its own when a song ends, and treating that as a newer
 * intent would silently drop the user's tap.
 */
export function intentChanged(state: PlaybackIntentFields, prev: PlaybackIntentFields): boolean {
  return state.queue !== prev.queue || state.context !== prev.context || state.playIntent !== prev.playIntent;
}
