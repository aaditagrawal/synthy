// Shared, table-invalidated query cache behind useDbQuery. Pure (no React), so it is unit-tested.
//
// One entry per (account epoch, key). An entry re-runs its query when any of its tables is
// invalidated while it has subscribers; without subscribers it is only marked stale and refetches on
// the next subscribe. Previous data stays visible while reloading; results of superseded runs are
// dropped. Unused entries are evicted after a grace period so navigating back renders instantly.
import { dbEpoch, hasDb, subscribe as subscribeTables, type TableName } from './core';

export interface QueryState<T> {
  data: T | undefined;
  loading: boolean;
  error: unknown;
  /** Increments on every settled run (useful as a list `extraData`). */
  version: number;
}

export const GC_MS = 60_000;

type Listener = () => void;

export class QueryEntry<T> {
  private readonly epoch = dbEpoch();
  readonly key: string;
  private fn: () => Promise<T>;
  private readonly tables: readonly TableName[];
  private state: QueryState<T> = { data: undefined, loading: false, error: undefined, version: 0 };
  private readonly listeners = new Set<Listener>();
  private unsubscribeTables: (() => void) | null = null;
  private runId = 0;
  private stale = true;
  private gcTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(key: string, tables: readonly TableName[], fn: () => Promise<T>, private readonly onEvict: (key: string) => void) {
    this.key = key;
    this.tables = tables;
    this.fn = fn;
    // Entries created by renders that never commit are evicted too.
    this.scheduleGc();
  }

  setFn(fn: () => Promise<T>): void {
    this.fn = fn;
  }

  getSnapshot = (): QueryState<T> => this.state;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    if (this.gcTimer) {
      clearTimeout(this.gcTimer);
      this.gcTimer = null;
    }
    if (!this.unsubscribeTables) {
      this.unsubscribeTables = subscribeTables(this.tables, () => this.onInvalidate());
    }
    if (this.stale && !this.state.loading) this.run();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.scheduleGc();
    };
  };

  /** Re-runs now (keeps current data until the new result arrives). */
  reload = (): void => {
    this.run();
  };

  reset(): void {
    this.runId++;
    this.stale = true;
    this.set({ data: undefined, loading: false, error: undefined });
    if (this.listeners.size) this.run();
  }

  private onInvalidate(): void {
    this.stale = true;
    if (this.epoch !== dbEpoch()) {
      this.runId++;
      this.set({ data: undefined, loading: true, error: undefined });
      return;
    }
    if (this.listeners.size > 0) this.run();
  }

  private scheduleGc(): void {
    if (this.gcTimer) clearTimeout(this.gcTimer);
    this.gcTimer = setTimeout(() => {
      if (this.listeners.size > 0) return;
      this.unsubscribeTables?.();
      this.unsubscribeTables = null;
      this.runId++;
      this.onEvict(this.key);
    }, GC_MS);
  }

  private set(next: Partial<QueryState<T>>): void {
    this.state = { ...this.state, ...next };
    for (const l of [...this.listeners]) l();
  }

  private run(): void {
    const id = ++this.runId;
    this.stale = false;
    if (!hasDb() || this.epoch !== dbEpoch()) {
      // Signed out or not open yet: drop data of the closed database and stay pending; opening a
      // database invalidates every table, which re-runs subscribed entries.
      this.stale = true;
      if (!this.state.loading || this.state.data !== undefined) this.set({ data: undefined, loading: true, error: undefined });
      return;
    }
    if (!this.state.loading) this.set({ loading: true });
    let p: Promise<T>;
    try {
      p = this.fn();
    } catch (e) {
      p = Promise.reject(e);
    }
    p.then(
      (data) => {
        if (id !== this.runId || this.epoch !== dbEpoch()) return;
        this.set({ data, loading: false, error: undefined, version: this.state.version + 1 });
      },
      (error: unknown) => {
        if (id !== this.runId || this.epoch !== dbEpoch()) return;
        // A connection closed mid-query (account switch) is not an error worth showing.
        if (!hasDb()) {
          this.stale = true;
          return;
        }
        this.set({ loading: false, error, version: this.state.version + 1 });
      },
    );
  }
}

const entries = new Map<string, QueryEntry<unknown>>();

export function clearQueryCaches(): void { for (const entry of entries.values()) entry.reset(); }

export function cacheKey(key: readonly unknown[]): string {
  return `${dbEpoch()}|${JSON.stringify(key)}`;
}

/** Returns the shared entry for `key`, creating it on first use. */
export function getEntry<T>(key: readonly unknown[], tables: readonly TableName[], fn: () => Promise<T>): QueryEntry<T> {
  const k = cacheKey(key);
  let e = entries.get(k) as QueryEntry<T> | undefined;
  if (!e) {
    e = new QueryEntry<T>(k, tables, fn, (evicted) => {
      entries.delete(evicted);
    });
    entries.set(k, e as QueryEntry<unknown>);
  }
  e.setFn(fn);
  return e;
}

/** Number of live cache entries (diagnostics and tests). */
export function cachedEntryCount(): number {
  return entries.size;
}

const DISABLED: QueryState<never> = { data: undefined, loading: false, error: undefined, version: 0 };

export function disabledSnapshot<T>(): QueryState<T> {
  return DISABLED as QueryState<T>;
}
