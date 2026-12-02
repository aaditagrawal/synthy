// Background network refresh for a screen that renders from SQLite first (offline-first rule):
// runs once per key, exposes progress and a retry, and never clears the cached data.

import { useEffect, useRef, useState } from 'react';

import { friendlyMessage, isAbortError } from '@/api/errors';
import { useIsOffline } from '@/downloads';
import { useSession } from '@/state/session';

export interface RefreshState {
  refreshing: boolean;
  error: string | null;
  retry(): void;
}

export function useRefresh(key: string | null, fn: () => Promise<unknown>): RefreshState {
  // Offline mode or no connectivity: no request is made; cached data stays (functional-r1 F01).
  const offline = useIsOffline();
  const accountId = useSession((s) => s.account?.id ?? null);
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<{ run: string; error: string | null } | null>(null);
  const fnRef = useRef(fn);
  useEffect(() => {
    fnRef.current = fn;
  });
  const run = key && !offline && accountId ? `${accountId}\u0000${key}\u0000${attempt}` : null;

  useEffect(() => {
    if (!run) return;
    let alive = true;
    fnRef
      .current()
      .then(() => {
        if (alive) setSettled({ run, error: null });
      })
      .catch((e: unknown) => {
        if (alive) setSettled({ run, error: isAbortError(e) ? null : friendlyMessage(e) });
      });
    return () => {
      alive = false;
    };
  }, [run]);

  const refreshing = !!run && settled?.run !== run;
  const error = run && settled?.run === run ? settled.error : null;
  return { refreshing, error, retry: () => setAttempt((n) => n + 1) };
}
