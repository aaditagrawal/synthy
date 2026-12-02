// Paged, invalidation-aware SQLite list loading for long lists (FlashList infinite scroll).
// Pages accumulate; when a listed table is invalidated the loaded window is re-read in one query
// so the scroll position and row identities stay stable. Reads are single-flight: invalidations
// that arrive while a read runs coalesce into one window re-read after it settles, so a sync that
// invalidates faster than the query runs still shows each settled window instead of a spinner. Rows belong to the account they were read
// for: after an account switch the list starts over and never shows the previous account's rows.

import { useEffect, useRef, useState } from 'react';

import { subscribe, type TableName } from '@/db/database';
import { useSession } from '@/state/session';

export interface PagedState<T> {
  rows: T[];
  /** First page still loading (no rows yet). */
  loading: boolean;
  loadingMore: boolean;
  done: boolean;
  error: unknown;
  loadMore(): void;
  reload(): void;
}

interface Loaded<T> {
  accountId: string | null;
  scope: string;
  /** The list identity these rows (and `done`/`error`) were read for. */
  listKey: string | null;
  rows: T[];
  done: boolean;
  error: unknown;
}

export function usePagedRows<T>(
  key: string,
  tables: readonly TableName[],
  fetchPage: (offset: number, limit: number) => Promise<T[]>,
  opts: { pageSize?: number; enabled?: boolean; singlePage?: boolean; scope?: string } = {},
): PagedState<T> {
  const pageSize = opts.pageSize ?? 100;
  const enabled = opts.enabled ?? true;
  const singlePage = !!opts.singlePage;
  const scope = opts.scope ?? '';
  const accountId = useSession((s) => s.account?.id ?? null);
  const [tick, setTick] = useState(0);
  const listKey = enabled ? `${accountId ?? ''}\u0000${key}\u0000${pageSize}\u0000${tick}` : null;
  const [loaded, setLoaded] = useState<Loaded<T>>({ accountId, scope, listKey: null, rows: [], done: false, error: undefined });
  const [loadingMore, setLoadingMore] = useState(false);

  // Mutable mirror so async callbacks see the latest fetcher without re-subscribing.
  const fetchRef = useRef(fetchPage);
  useEffect(() => {
    fetchRef.current = fetchPage;
  });
  // The running list's loader (one per list identity); loadMore reaches it through this ref.
  const loaderRef = useRef<{ loadMore(): void } | null>(null);
  // Call sites pass inline arrays; the joined names keep the subscription stable across renders.
  const tableKey = tables.join(',');

  useEffect(() => {
    if (!listKey) return;
    // Per list identity (key/account/page size/reload): `dirty` marks an invalidation that arrived
    // while a read was running; `alive` drops results after the identity changed or on unmount.
    const state = { count: 0, done: false, busy: false, dirty: false, alive: true };

    const run = async (offset: number, limit: number, replace: boolean) => {
      state.busy = true;
      // Promise callbacks instead of try/catch keep this hook compilable by the React Compiler.
      const outcome = await fetchRef.current(offset, limit).then(
        (page) => ({ ok: true as const, page }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      if (!state.alive) return;
      state.busy = false;
      setLoadingMore(false);
      if (outcome.ok) {
        const isDone = singlePage ? true : outcome.page.length < limit;
        state.done = isDone;
        setLoaded((prev) => {
          const base = replace || prev.accountId !== accountId ? [] : prev.rows;
          const rows = base.concat(outcome.page);
          state.count = rows.length;
          return { accountId, scope, listKey, rows, done: isDone, error: undefined };
        });
      } else {
        setLoaded((prev) => ({
          accountId, scope, listKey, done: false, error: outcome.error,
          rows: prev.accountId === accountId && prev.scope === scope ? prev.rows : [],
        }));
      }
      if (state.dirty) refresh();
    };

    /** Re-reads the loaded window (at least one page) in place, or once after the running read. */
    const refresh = () => {
      if (state.busy) {
        state.dirty = true;
        return;
      }
      state.dirty = false;
      void run(0, Math.max(pageSize, state.count), true);
    };

    loaderRef.current = {
      loadMore: () => {
        if (state.done || state.busy || singlePage) return;
        setLoadingMore(true);
        void run(state.count, pageSize, false);
      },
    };
    void run(0, pageSize, true);
    const unsub = subscribe(tableKey.split(',') as TableName[], refresh);
    return () => {
      state.alive = false;
      unsub();
      loaderRef.current = null;
    };
  }, [listKey, tableKey, pageSize, singlePage, accountId, scope]);

  const loadMore = () => loaderRef.current?.loadMore();
  const reload = () => setTick((t) => t + 1);

  if (!listKey) return { rows: [], loading: false, loadingMore: false, done: true, error: undefined, loadMore, reload };
  // Keep rows during a sort or reload. A different account or filter needs its own rows.
  const rows = loaded.accountId === accountId && loaded.scope === scope ? loaded.rows : [];
  const settled = loaded.listKey === listKey;
  return {
    rows,
    loading: !settled && rows.length === 0,
    loadingMore,
    done: settled && loaded.done,
    error: settled ? loaded.error : undefined,
    loadMore,
    reload,
  };
}
