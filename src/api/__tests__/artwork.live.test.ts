import { createHash, randomBytes } from 'node:crypto';
import { expect, test } from 'bun:test';
import { login } from '../authCore';
import { SubsonicClient } from '../client';
import { fetchArtwork } from '../artwork';
import { coverArtUrl } from '../urls';

test.skipIf(!process.env.ND_TEST_PASSWORD)('disposable Navidrome reuses unchanged cover bytes through conditional GET', async () => {
  if (process.env.ND_TEST_URL !== 'http://127.0.0.1:4545') throw new Error('Artwork QA requires the disposable :4545 fixture.');
  const account = await login({ fetchImpl: fetch, randomSalt: () => randomBytes(16).toString('hex'),
    sha256Hex: async value => createHash('sha256').update(value).digest('hex') },
  process.env.ND_TEST_URL, process.env.ND_TEST_USER!, process.env.ND_TEST_PASSWORD!);
  const albums = await new SubsonicClient(account).getAlbumList2('alphabeticalByName', { size: 10 });
  const cover = albums.find(album => album.coverArt)?.coverArt;
  expect(cover).toBeTruthy();
  const first = await fetchArtwork(account, cover!, null);
  expect(first.unchanged).toBe(false); expect(first.bytes?.byteLength).toBeGreaterThan(0);
  expect(!!first.etag || !!first.lastModified).toBe(true);
  const second = await fetchArtwork(account, cover!, first);
  expect(second.unchanged).toBe(true); expect(second.bytes).toBeUndefined();
  const forced = await fetch(coverArtUrl(account, cover!, 1200, undefined, 'invalidate-test'), { redirect: 'manual' });
  expect(forced.status).toBe(200);
  await forced.body?.cancel();
}, 30_000);
