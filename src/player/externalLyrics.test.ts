import { expect, test } from 'bun:test';
import { EXTERNAL_LYRICS_LIMIT, requestExternalLyrics } from './externalLyrics';
const meta = { title: 'Song', artist: 'Artist', album: 'Album', duration: 100 };
const result = { trackName: 'Song', artistName: 'Artist', duration: 101, instrumental: false, syncedLyrics: '[00:01]Line', plainLyrics: 'Line' };
test('W16 external lookup sends only approved metadata, has isolated transport and matches the recording', async () => {
  const r = await requestExternalLyrics(meta, async (url, init) => {
    const u = new URL(url);
    expect(u.origin).toBe('https://lrclib.net');
    expect([...u.searchParams.keys()].sort()).toEqual(['album_name', 'artist_name', 'duration', 'track_name']);
    expect(init.credentials).toBe('omit'); expect(init.redirect).toBe('manual'); expect(init.cache).toBe('no-store');
    expect(Object.keys(init.headers!).sort()).toEqual(['Accept', 'User-Agent']);
    return Response.json(result);
  });
  expect(r.kind).toBe('synced');
  for (const changed of [{ ...result, trackName: 'Other' }, { ...result, artistName: 'Other' }, { ...result, duration: 102.1 }]) {
    await expect(requestExternalLyrics(meta, async () => Response.json(changed))).rejects.toThrow('does not match');
  }
});
test('W16 external instrumental, plain and missing results remain distinct', async () => {
  expect((await requestExternalLyrics(meta, async () => Response.json({ ...result, instrumental: true }))).kind).toBe('instrumental');
  expect((await requestExternalLyrics(meta, async () => Response.json({ ...result, syncedLyrics: null }))).kind).toBe('plain');
  expect((await requestExternalLyrics(meta, async () => new Response(null, { status: 404 }))).kind).toBe('missing');
  await expect(requestExternalLyrics(meta, async () => new Response(null, { status: 307 }))).rejects.toThrow();
});
test('W16 external responses are capped at one MiB even without Content-Length', async () => {
  await expect(requestExternalLyrics(meta, async () => new Response(new Uint8Array(EXTERNAL_LYRICS_LIMIT + 1)))).rejects.toThrow('too large');
});
