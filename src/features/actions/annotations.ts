// Like (star) and rating writes with confirmed-state semantics (prior-art a.9):
// - the visible state changes only after the server says ok;
// - a pending write shows "Saving…" and repeated taps coalesce into one remote write;
// - a failed write keeps the previous confirmed state; there is no offline outbox.
// Every write belongs to the account + database it started under (its "scope"): when the scope
// changes (sign-out, account switch, DB reopen) all overrides, pending marks and in-flight
// completions of the old scope are dropped, so a late answer for account A never touches B.
// Pure TS (zustand vanilla store + injected effects) so it is bun-testable.

import { createStore } from 'zustand/vanilla';

export type StarKind = 'song' | 'album' | 'artist' | 'playlist';

export interface AnnotationState {
  /** Account/DB identity these overrides belong to (null when signed out). */
  scope: string | null;
  /** Writes in flight, keyed `${kind}:${id}` (ratings `rating:${kind}:${id}`). */
  pending: Record<string, true>;
  /** Confirmed starredAt overrides (ISO string = liked, null = not liked) learned from successful writes. */
  starred: Record<string, string | null>;
  /** Confirmed rating overrides. */
  ratings: Record<string, number>;
  /** When each override was confirmed (ms since epoch), so a later sync can supersede it. */
  confirmedAt: Record<string, number>;
}

export interface AnnotationEffects {
  star(kind: StarKind, id: string): Promise<void>;
  unstar(kind: StarKind, id: string): Promise<void>;
  setRating(id: string, rating: number): Promise<void>;
  /**
   * Mirror a confirmed change locally (best effort; failures do not revert). Called synchronously
   * right after the scope check, so it runs against the originating account's database.
   */
  persistStar(kind: StarKind, id: string, starredAt: string | null): Promise<void>;
  persistRating(kind: StarKind, id: string, rating: number): Promise<void>;
  now(): Date;
  /** Identity of the signed-in account and open database, or null when signed out. */
  scope(): string | null;
}

/** Thrown when there is no signed-in account to write for. */
export class NoAccountError extends Error {
  constructor() {
    super('Sign in to save this.');
    this.name = 'NoAccountError';
  }
}

export const keyOf = (kind: StarKind, id: string) => `${kind}:${id}`;
export const ratingKeyOf = (kind: StarKind, id: string) => `rating:${keyOf(kind, id)}`;

const empty = (scope: string | null): AnnotationState => ({ scope, pending: {}, starred: {}, ratings: {}, confirmedAt: {} });

export function createAnnotationController(effects: AnnotationEffects) {
  const store = createStore<AnnotationState>(() => empty(effects.scope()));
  const inflight = new Map<string, Promise<boolean>>();
  /** Bumped on every reset; completions from an older generation are discarded. */
  let generation = 0;

  function reset(scope: string | null = effects.scope()) {
    generation++;
    inflight.clear();
    store.setState(empty(scope));
  }

  /** Drops the old account's state when the account/database changed. Returns the current scope. */
  function ensureScope(): string | null {
    const scope = effects.scope();
    if (store.getState().scope !== scope) reset(scope);
    return scope;
  }

  function setPending(key: string, on: boolean) {
    store.setState((s) => {
      const pending = { ...s.pending };
      if (on) pending[key] = true;
      else delete pending[key];
      return { pending };
    });
  }

  /** Effective liked state: confirmed override when we wrote it, else the caller's known state. */
  function isStarred(kind: StarKind, id: string, known: boolean): boolean {
    ensureScope();
    const k = keyOf(kind, id);
    const o = store.getState().starred;
    return k in o ? o[k] !== null : known;
  }

  function ratingOf(kind: StarKind, id: string, known: number): number {
    ensureScope();
    const k = keyOf(kind, id);
    const r = store.getState().ratings;
    return k in r ? r[k] : known;
  }

  /**
   * Runs one coalesced write. `send` contacts the server; `apply` records the confirmed result and
   * starts the local mirror. Resolves true when confirmed for the current account, false when the
   * account changed while the request was in flight (nothing local is touched then).
   */
  function write(key: string, send: () => Promise<void>, apply: () => Promise<void>): Promise<boolean> {
    const origin = ensureScope();
    if (!origin) return Promise.reject(new NoAccountError());
    const existing = inflight.get(key);
    if (existing) return existing;
    const gen = generation;
    const current = () => gen === generation && effects.scope() === origin;
    setPending(key, true);
    const run: Promise<boolean> = Promise.resolve().then(async () => {
      try {
        await send();
        if (!current()) return false;
        // Same synchronous tick as the check: the mirror binds to the originating database.
        const mirror = apply();
        try {
          await mirror;
        } catch {
          // The server is the source of truth; the next sync repairs the local mirror.
        }
        return true;
      } finally {
        if (gen === generation) {
          setPending(key, false);
          if (inflight.get(key) === run) inflight.delete(key);
        }
      }
    });
    inflight.set(key, run);
    return run;
  }

  /** Sets liked state. While a write for the same item is pending, further calls join it. */
  function setStarred(kind: StarKind, id: string, like: boolean): Promise<boolean> {
    const k = keyOf(kind, id);
    return write(
      k,
      () => (like ? effects.star(kind, id) : effects.unstar(kind, id)),
      () => {
        const at = like ? effects.now().toISOString() : null;
        store.setState((s) => ({ starred: { ...s.starred, [k]: at }, confirmedAt: { ...s.confirmedAt, [k]: Date.now() } }));
        return effects.persistStar(kind, id, at);
      },
    );
  }

  function toggleStar(kind: StarKind, id: string, known: boolean): Promise<boolean> {
    ensureScope();
    const existing = inflight.get(keyOf(kind, id));
    if (existing) return existing; // coalesce repeated taps
    return setStarred(kind, id, !isStarred(kind, id, known));
  }

  function setRating(kind: StarKind, id: string, rating: number): Promise<boolean> {
    const r = Math.max(0, Math.min(5, Math.round(Number.isFinite(rating) ? rating : 0)));
    const k = keyOf(kind, id);
    return write(
      ratingKeyOf(kind, id),
      () => effects.setRating(id, r),
      () => {
        store.setState((s) => ({ ratings: { ...s.ratings, [k]: r }, confirmedAt: { ...s.confirmedAt, [`rating:${k}`]: Date.now() } }));
        return effects.persistRating(kind, id, r);
      },
    );
  }

  function isPending(kind: StarKind, id: string): boolean {
    ensureScope();
    return !!store.getState().pending[keyOf(kind, id)];
  }

  /**
   * An authoritative refresh (library sync) that started at `startedAt` has landed: overrides
   * confirmed before it are superseded by the refreshed rows. Kinds without a synced mirror
   * (playlists) are kept, as are writes still in flight.
   */
  function reconcile(startedAt: number, keepKinds: readonly StarKind[] = ['playlist']) {
    if (ensureScope() === null) return;
    store.setState((s) => {
      const keep = (key: string) => {
        const base = key.startsWith('rating:') ? key.slice(7) : key;
        const kind = base.slice(0, base.indexOf(':')) as StarKind;
        if (keepKinds.includes(kind) || s.pending[key]) return true;
        return (s.confirmedAt[key] ?? 0) >= startedAt;
      };
      const starred: Record<string, string | null> = {};
      const ratings: Record<string, number> = {};
      const confirmedAt: Record<string, number> = {};
      for (const [k, v] of Object.entries(s.starred)) if (keep(k)) starred[k] = v;
      for (const [k, v] of Object.entries(s.ratings)) if (keep(`rating:${k}`)) ratings[k] = v;
      for (const [k, v] of Object.entries(s.confirmedAt)) if (keep(k)) confirmedAt[k] = v;
      return { starred, ratings, confirmedAt };
    });
  }

  return { store, ensureScope, isStarred, ratingOf, setStarred, toggleStar, setRating, isPending, reconcile, reset };
}

export type AnnotationController = ReturnType<typeof createAnnotationController>;
