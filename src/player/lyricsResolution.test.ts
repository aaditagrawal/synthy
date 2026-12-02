import { describe, expect, test } from 'bun:test';

import type { LyricsDoc } from './lyricsParse';
import { resolveLyrics } from './lyricsResolution';

const docs: LyricsDoc[] = [{ synced: false, lang: 'en', kind: 'main', offsetMs: 0, lines: [{ text: 'A lyric line' }] }];

describe('opening Lyrics resolves the whole request', () => {
  test('uses Navidrome lyrics without contacting the fallback', async () => {
    let externalCalls = 0;
    const result = await resolveLyrics(async () => ({ docs, stale: false }), async () => {
      externalCalls++;
      return { kind: 'missing', docs: [] };
    });
    expect(result).toEqual({ docs, stale: false, source: 'navidrome' });
    expect(externalCalls).toBe(0);
  });

  test('falls back automatically when Navidrome has no lyrics', async () => {
    const result = await resolveLyrics(async () => ({ docs: [], stale: false }), async () => ({ kind: 'plain', docs }));
    expect(result.docs).toBe(docs);
    expect(result.source).toBe('lrclib');
  });

  test('preserves available stale server lyrics instead of replacing them', async () => {
    const result = await resolveLyrics(async () => ({ docs, stale: true }), async () => { throw Error('Must not request'); });
    expect(result.stale).toBe(true);
    expect(result.source).toBe('navidrome');
  });

  test('can use cached fallback lyrics when the server is offline', async () => {
    const result = await resolveLyrics(async () => { throw Error('Offline'); }, async () => ({ kind: 'plain', docs }));
    expect(result.docs).toBe(docs);
  });

  test('does not start a fallback after cancellation or account change', async () => {
    let externalCalls = 0;
    await expect(resolveLyrics(async () => { throw Object.assign(Error('Cancelled'), { name: 'AbortError' }); }, async () => {
      externalCalls++;
      return { kind: 'plain', docs };
    })).rejects.toMatchObject({ name: 'AbortError' });
    expect(externalCalls).toBe(0);
  });

  test('distinguishes an instrumental recording from missing lyrics', async () => {
    const result = await resolveLyrics(async () => ({ docs: [], stale: false }), async () => ({ kind: 'instrumental', docs: [] }));
    expect(result.instrumental).toBe(true);
    expect(result.docs).toEqual([]);
  });

  test('keeps lookup failures retryable', async () => {
    await expect(resolveLyrics(async () => ({ docs: [], stale: false }), async () => { throw Error('Network unavailable'); })).rejects.toThrow('Network unavailable');
  });
});
