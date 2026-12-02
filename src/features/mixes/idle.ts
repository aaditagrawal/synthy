// Runs heavy mix generation off the critical path. InteractionManager was removed in RN 0.88, so
// this uses the global requestIdleCallback (typed in RN's globals) with a setTimeout fallback.
// Pure TS: no react-native import, safe for bun tests.

type IdleHandle = { cancel(): void };

interface IdleGlobals {
  requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
}

/** Schedules `fn` when the JS thread is idle (at most `timeoutMs` later). */
export function whenIdle(fn: () => void, timeoutMs = 120): IdleHandle {
  const g = globalThis as unknown as IdleGlobals;
  if (typeof g.requestIdleCallback === 'function') {
    const h = g.requestIdleCallback(fn, { timeout: timeoutMs });
    return { cancel: () => g.cancelIdleCallback?.(h) };
  }
  const t = setTimeout(fn, 0);
  return { cancel: () => clearTimeout(t) };
}

/** Promise form: resolves with `fn()` once idle; rejects if `fn` throws. */
export function runWhenIdle<T>(fn: () => T, timeoutMs = 120): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    whenIdle(() => {
      try {
        resolve(fn());
      } catch (e) {
        reject(e);
      }
    }, timeoutMs);
  });
}

function nowMs(): number {
  const perf = (globalThis as { performance?: { now(): number } }).performance;
  return perf ? perf.now() : Date.now();
}

/**
 * Calls `fn` for every item in idle slices of at most ~`sliceMs` each, yielding to the JS thread
 * between slices (PERF-02: warm per-track mix caches without one long task). Cancel stops it.
 */
export function eachWhenIdle<T>(items: readonly T[], fn: (item: T) => void, sliceMs = 6, timeoutMs = 500): IdleHandle {
  let i = 0;
  let cancelled = false;
  let handle: IdleHandle | null = null;
  const step = () => {
    if (cancelled) return;
    const end = nowMs() + sliceMs;
    do fn(items[i++]);
    while (i < items.length && nowMs() < end);
    if (!cancelled && i < items.length) handle = whenIdle(step, timeoutMs);
  };
  if (items.length) handle = whenIdle(step, timeoutMs);
  return {
    cancel() {
      cancelled = true;
      handle?.cancel();
    },
  };
}

/** Trailing debounce for live previews (one generation per burst of option changes). */
export function debounce<A extends unknown[]>(fn: (...args: A) => void, waitMs: number): ((...args: A) => void) & { cancel(): void } {
  let t: ReturnType<typeof setTimeout> | null = null;
  const run = (...args: A) => {
    if (t) clearTimeout(t);
    t = setTimeout(() => {
      t = null;
      fn(...args);
    }, waitMs);
  };
  run.cancel = () => {
    if (t) clearTimeout(t);
    t = null;
  };
  return run;
}
