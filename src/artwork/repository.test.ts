import { expect, test } from 'bun:test';
import { createBunDb } from '@/db/testing/bunSqlite';
import { ARTWORK_CACHE_SQL, getArtwork, registerArtwork, saveArtwork, touchArtwork } from './repository';

test('saved cover registration preserves existing check metadata and recency with one statement', async () => {
  const conn = createBunDb(); await conn.execAsync(ARTWORK_CACHE_SQL);
  const [seen] = await touchArtwork(conn, ['existing'], 200);
  const cached = { ...seen, revision: 'revision', fileName: 'image.img', digest: 'digest', etag: 'etag', lastModified: 'yesterday', checkedAt: 100 };
  await saveArtwork(conn, cached);
  const before = conn.stats.calls;
  await registerArtwork(conn, ['existing', 'new', 'new']);
  expect(conn.stats.calls - before).toBe(1);
  expect(await getArtwork(conn, 'existing')).toEqual(cached);
  expect(await getArtwork(conn, 'new')).toEqual({ coverArt: 'new', revision: '', fileName: null,
    digest: null, etag: null, lastModified: null, checkedAt: 0, usedAt: 0 });
  const emptyBefore = conn.stats.calls;
  await registerArtwork(conn, []);
  expect(conn.stats.calls).toBe(emptyBefore);
  await conn.closeAsync();
});
