// Small async utilities: abortable sleep, bounded concurrency pools, debounce/throttle,
// retry with exponential backoff, serial execution and single-flight dedupe.

function abortError(): Error {
  const e = new Error('Aborted');
  e.name = 'AbortError';
  return e;
}

/** Resolves after `ms`; rejects with an AbortError if `signal` aborts first. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Runs `fn` over `items` with at most `concurrency` in flight; results keep input order.
 * Fail-fast: the first error rejects and no new items start (running ones finish quietly).
 */
export async function pool<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
  opts: { signal?: AbortSignal } = {},
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const width = Math.max(1, Math.min(Math.floor(concurrency) || 1, items.length));

  async function worker(): Promise<void> {
    while (!failed && next < items.length) {
      if (opts.signal?.aborted) throw abortError();
      const i = next++;
      try {
        results[i] = await fn(items[i], i);
      } catch (e) {
        failed = true;
        throw e;
      }
    }
  }

  await Promise.all(Array.from({ length: width }, worker));
  return results;
}

/** Like `pool`, but never rejects: returns a settled result per item. */
export async function poolSettled<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
  opts: { signal?: AbortSignal } = {},
): Promise<PromiseSettledResult<R>[]> {
  return pool(
    items,
    concurrency,
    async (item, i): Promise<PromiseSettledResult<R>> => {
      try {
        return { status: 'fulfilled', value: await fn(item, i) };
      } catch (reason) {
        return { status: 'rejected', reason };
      }
    },
    opts,
  );
}

export interface Debounced<A extends unknown[]> {
  (...args: A): void;
  cancel(): void;
  /** Runs a pending call now. */
  flush(): void;
  pending(): boolean;
}

/** Trailing-edge debounce. */
export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): Debounced<A> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastArgs: A | null = null;
  const run = () => {
    timer = null;
    const args = lastArgs;
    lastArgs = null;
    if (args) fn(...args);
  };
  const d = ((...args: A) => {
    lastArgs = args;
    if (timer) clearTimeout(timer);
    timer = setTimeout(run, ms);
  }) as Debounced<A>;
  d.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    lastArgs = null;
  };
  d.flush = () => {
    if (!timer) return;
    clearTimeout(timer);
    run();
  };
  d.pending = () => timer !== null;
  return d;
}

/** Leading + trailing throttle: at most one call per `ms`, the latest args win. */
export function throttle<A extends unknown[]>(fn: (...args: A) => void, ms: number): Debounced<A> {
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastArgs: A | null = null;
  const run = () => {
    timer = null;
    last = Date.now();
    const args = lastArgs;
    lastArgs = null;
    if (args) fn(...args);
  };
  const t = ((...args: A) => {
    lastArgs = args;
    const wait = ms - (Date.now() - last);
    if (wait <= 0 && !timer) run();
    else if (!timer) timer = setTimeout(run, Math.max(0, wait));
  }) as Debounced<A>;
  t.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    lastArgs = null;
  };
  t.flush = () => {
    if (!timer) return;
    clearTimeout(timer);
    run();
  };
  t.pending = () => timer !== null;
  return t;
}

export interface BackoffOptions {
  baseMs?: number;
  maxMs?: number;
  factor?: number;
  /** 0..1: fraction of the delay randomized (full jitter = 1). Default 0. */
  jitter?: number;
  random?: () => number;
}

/**
 * Delay before retry number `attempt` (1-based): base * factor^(attempt-1), capped.
 * Defaults match the outbox rule: 30 s * 2^(n-1), max 6 h.
 */
export function backoffMs(attempt: number, opts: BackoffOptions = {}): number {
  const { baseMs = 30_000, maxMs = 6 * 3600_000, factor = 2, jitter = 0, random = Math.random } = opts;
  const n = Math.max(1, Math.floor(attempt));
  const raw = Math.min(maxMs, baseMs * factor ** (n - 1));
  if (jitter <= 0) return raw;
  const j = Math.min(1, jitter);
  return Math.round(raw * (1 - j) + raw * j * random());
}

export interface RetryOptions extends BackoffOptions {
  /** Retries after the first attempt. Default 3. */
  retries?: number;
  shouldRetry?: (error: unknown, attempt: number) => boolean;
  onRetry?: (error: unknown, attempt: number, delayMs: number) => void;
  signal?: AbortSignal;
}

/** Calls `fn` until it succeeds, `shouldRetry` returns false, or retries run out. */
export async function retry<T>(fn: (attempt: number) => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const { retries = 3, shouldRetry = () => true, onRetry, signal } = opts;
  const backoff: BackoffOptions = { baseMs: 1000, ...opts };
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw abortError();
    try {
      return await fn(attempt);
    } catch (e) {
      if ((e as { name?: string })?.name === 'AbortError') throw e;
      if (attempt >= retries || !shouldRetry(e, attempt + 1)) throw e;
      const delay = backoffMs(attempt + 1, backoff);
      onRetry?.(e, attempt + 1, delay);
      await sleep(delay, signal);
    }
  }
}

/** Runs tasks one at a time in call order (e.g. ordered writes). */
export function serial(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>) => {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  };
}

/** Concurrent calls share one in-flight promise; a new call after it settles starts again. */
export function singleFlight<T>(fn: () => Promise<T>): () => Promise<T> {
  let inflight: Promise<T> | null = null;
  return () => {
    inflight ??= fn().finally(() => {
      inflight = null;
    });
    return inflight;
  };
}
