// Small reactive SQLite read: runs `fn` when `key` changes and whenever a listed table is
// invalidated, keeping the previous data visible while it reloads. Results belong to the account
// they were read for: after an account switch the old data is never returned (parity W03).
// Reads are single-flight: invalidations during a read coalesce into one re-read after it settles,
// and every settled read is published. (Latest-wins used to discard each in-flight read, so a sync
// invalidating faster than the query ran kept the screen on its spinner until the sync ended.)

import { useEffect, useRef, useState } from 'react';

import { subscribe, type TableName } from '@/db/database';
import { useSession } from '@/state/session';

export interface Live<T> {
  data: T | undefined;
  loading: boolean;
  error: unknown;
  reload(): void;
}

export function useLive<T>(key: string, tables: readonly TableName[], fn: () => Promise<T>, enabled = true): Live<T> {
  const accountId = useSession((s) => s.account?.id ?? null);
  const [result, setData] = useState<{ accountId: string | null; value: T } | undefined>(undefined);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<unknown>(undefined);
  const [tick, setTick] = useState(0);
  const fnRef = useRef(fn);
  useEffect(() => {
    fnRef.current = fn;
  });

  // Call sites pass inline arrays; the joined names keep the subscription stable across renders.
  const tableKey = tables.join(',');

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let running = false;
    let dirty = false;
    const load = () => {
      if (running) {
        dirty = true;
        return;
      }
      running = true;
      dirty = false;
      setLoading(true);
      fnRef.current()
        .then((v) => {
          if (!alive) return;
          setData({ accountId, value: v });
          setError(undefined);
        })
        .catch((e: unknown) => {
          if (alive) setError(e);
        })
        .finally(() => {
          running = false;
          if (!alive) return;
          if (dirty) load();
          else setLoading(false);
        });
    };
    load();
    const unsub = subscribe(tableKey.split(',') as TableName[], load);
    return () => {
      alive = false;
      unsub();
    };
    // `key` captures the query inputs (fn is read through fnRef).
  }, [key, enabled, tick, accountId, tableKey]);

  const data = result && result.accountId === accountId ? result.value : undefined;
  return { data, loading: enabled && loading, error, reload: () => setTick((t) => t + 1) };
}
