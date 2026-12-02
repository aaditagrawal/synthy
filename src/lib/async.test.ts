import { describe, expect, test } from 'bun:test';

import { backoffMs, debounce, pool, poolSettled, retry, serial, singleFlight, sleep, throttle } from './async';

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe('sleep', () => {
  test('resolves', async () => {
    const t0 = Date.now();
    await sleep(20);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(15);
  });

  test('aborts', async () => {
    const c = new AbortController();
    const p = sleep(10_000, c.signal);
    c.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    await expect(sleep(1, c.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('pool', () => {
  test('keeps order and bounds concurrency', async () => {
    let active = 0;
    let peak = 0;
    const out = await pool([5, 1, 4, 2, 3, 0], 2, async (n, i) => {
      active++;
      peak = Math.max(peak, active);
      await tick(n * 3);
      active--;
      return n * 10 + i;
    });
    expect(out).toEqual([50, 11, 42, 23, 34, 5]);
    expect(peak).toBe(2);
  });

  test('fail-fast stops scheduling new items', async () => {
    const started: number[] = [];
    const p = pool([0, 1, 2, 3, 4, 5], 2, async (n) => {
      started.push(n);
      await tick(2);
      if (n === 1) throw new Error('boom');
      return n;
    });
    await expect(p).rejects.toThrow('boom');
    await tick(20);
    expect(started.length).toBeLessThan(6);
  });

  test('empty input and abort', async () => {
    expect(await pool([], 4, async () => 1)).toEqual([]);
    const c = new AbortController();
    c.abort();
    await expect(pool([1], 1, async (n) => n, { signal: c.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });

  test('poolSettled never rejects', async () => {
    const r = await poolSettled([1, 2, 3], 3, async (n) => {
      if (n === 2) throw new Error('x');
      return n;
    });
    expect(r.map((x) => x.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
  });
});

describe('debounce / throttle', () => {
  test('debounce runs once with the latest args; flush and cancel', async () => {
    const calls: number[] = [];
    const d = debounce((n: number) => calls.push(n), 10);
    d(1);
    d(2);
    d(3);
    expect(d.pending()).toBe(true);
    await tick(25);
    expect(calls).toEqual([3]);
    d(4);
    d.flush();
    expect(calls).toEqual([3, 4]);
    d(5);
    d.cancel();
    await tick(25);
    expect(calls).toEqual([3, 4]);
  });

  test('throttle: leading call, then one trailing call with the latest args', async () => {
    const calls: number[] = [];
    const t = throttle((n: number) => calls.push(n), 20);
    t(1);
    t(2);
    t(3);
    expect(calls).toEqual([1]);
    await tick(40);
    expect(calls).toEqual([1, 3]);
  });
});

describe('backoff and retry', () => {
  test('backoffMs defaults: 30 s * 2^(n-1), capped at 6 h', () => {
    expect(backoffMs(1)).toBe(30_000);
    expect(backoffMs(2)).toBe(60_000);
    expect(backoffMs(3)).toBe(120_000);
    expect(backoffMs(20)).toBe(6 * 3600_000);
    expect(backoffMs(0)).toBe(30_000);
  });

  test('backoffMs jitter stays within range', () => {
    expect(backoffMs(2, { jitter: 1, random: () => 0 })).toBe(0);
    expect(backoffMs(2, { jitter: 1, random: () => 1 })).toBe(60_000);
    expect(backoffMs(2, { jitter: 0.5, random: () => 0 })).toBe(30_000);
  });

  test('retry succeeds after transient failures', async () => {
    let n = 0;
    const delays: number[] = [];
    const v = await retry(
      async () => {
        if (++n < 3) throw new Error('flaky');
        return 'ok';
      },
      { retries: 3, baseMs: 1, onRetry: (_e, _a, d) => delays.push(d) },
    );
    expect(v).toBe('ok');
    expect(n).toBe(3);
    expect(delays).toEqual([1, 2]);
  });

  test('retry stops when shouldRetry is false or retries run out', async () => {
    let n = 0;
    await expect(
      retry(
        async () => {
          n++;
          throw new Error('fatal');
        },
        { retries: 5, baseMs: 1, shouldRetry: () => false },
      ),
    ).rejects.toThrow('fatal');
    expect(n).toBe(1);

    n = 0;
    await expect(
      retry(
        async () => {
          n++;
          throw new Error('again');
        },
        { retries: 2, baseMs: 1 },
      ),
    ).rejects.toThrow('again');
    expect(n).toBe(3);
  });
});

describe('serial / singleFlight', () => {
  test('serial runs in call order even after a failure', async () => {
    const run = serial();
    const order: string[] = [];
    const a = run(async () => {
      await tick(10);
      order.push('a');
    });
    const b = run(async () => {
      order.push('b');
      throw new Error('b failed');
    });
    const c = run(async () => {
      order.push('c');
      return 'c';
    });
    await a;
    await expect(b).rejects.toThrow('b failed');
    expect(await c).toBe('c');
    expect(order).toEqual(['a', 'b', 'c']);
  });

  test('singleFlight shares one in-flight call', async () => {
    let calls = 0;
    const f = singleFlight(async () => {
      calls++;
      await tick(5);
      return calls;
    });
    const [x, y] = await Promise.all([f(), f()]);
    expect(x).toBe(1);
    expect(y).toBe(1);
    expect(await f()).toBe(2);
  });
});
