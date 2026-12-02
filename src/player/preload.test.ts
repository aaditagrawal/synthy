import { expect, test } from 'bun:test';
import { shouldPrefetch, PREFETCH_BYTES, PrefixPreloader } from './preload';
const wifi = { online: true, type: 'wifi', metered: false };
test('W06 extra prefix prefetch follows both switches, intent and offline on any connection', () => {
  const settings = { preloadNext: true, gapless: true };
  expect(shouldPrefetch(settings, wifi, true, false)).toBe(true);
  for (const input of [
    [settings, wifi, false, false], [settings, wifi, true, true],
    [{ ...settings, preloadNext: false }, wifi, true, false],
    [{ ...settings, gapless: false }, wifi, true, false],
    [settings, { ...wifi, online: false }, true, false],
  ] as const) expect(shouldPrefetch(input[0], input[1], input[2], input[3])).toBe(false);
  for (const net of [{ ...wifi, type: 'cellular', metered: true }, { ...wifi, type: 'other', metered: null }]) {
    expect(shouldPrefetch(settings, net, true, false)).toBe(true);
  }
});
test('W06 a Range-ignoring server cannot turn prefix preload into a full download', async () => {
  let read = 0; let cancelled = false; let init: RequestInit | undefined;
  const preloader = new PrefixPreloader(async (_url, options) => {
    init = options;
    return new Response(new ReadableStream({ pull(controller) {
      read += 16_384; controller.enqueue(new Uint8Array(16_384));
    }, cancel() { cancelled = true; } }));
  });
  preloader.start('one', 'https://music.test/stream');
  await Bun.sleep(10);
  expect(init?.headers).toEqual({ Range: `bytes=0-${PREFETCH_BYTES - 1}` });
  expect(read).toBeLessThanOrEqual(PREFETCH_BYTES + 16_384);
  expect(cancelled).toBe(true);
  preloader.cancel();
});
test('W06 same-target requests dedupe; pause or a new target aborts the old request', async () => {
  const signals: AbortSignal[] = [];
  const preloader = new PrefixPreloader(async (_url, init) => {
    signals.push(init.signal!);
    await new Promise<void>(resolve => init.signal!.addEventListener('abort', () => resolve()));
    throw new Error('aborted');
  });
  preloader.start('a', 'https://music.test/a'); preloader.start('a', 'https://music.test/a');
  expect(signals).toHaveLength(1);
  preloader.start('b', 'https://music.test/b'); expect(signals[0].aborted).toBe(true);
  preloader.cancel(); expect(signals[1].aborted).toBe(true);
  await Bun.sleep(0);
});
