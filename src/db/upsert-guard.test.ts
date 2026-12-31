// Guarded upserts: unchanged library rows are not rewritten, yet stay in the current generation so
// the full-sync sweep keeps them; changed rows, NULL transitions and link tables stay exact.
import { beforeEach, describe, expect, test } from 'bun:test';

import { detachCurrentDb, setCurrentDb } from './core';
import { mapAlbums, mapSongs, pruneOlderGenerations, writeAlbums, writeArtists, writeSongs } from './repo/library';
import { setStarredLocal } from './repo/annotations';
import { countOutbox, deleteOutbox, enqueueOutbox } from './repo/outbox';
import { artistSongs, getSong } from './repo/songs';
import { migrate } from './schema';
import { buildInsert } from './sql';
import { runSync } from './syncEngine';
import { createBunDb } from './testing/bunSqlite';
import { fakeClient, makeLibrary } from './testing/fakeServer';

let conn: ReturnType<typeof createBunDb>;

beforeEach(async () => {
  await detachCurrentDb();
  conn = createBunDb();
  await migrate(conn);
  setCurrentDb(conn, 'test');
  // Audit triggers: a full-row upsert sets `title`/`name`; the gen stamp only sets `gen`.
  conn.raw.exec(`
    CREATE TEMP TABLE audit (tbl TEXT, id TEXT, what TEXT);
    CREATE TEMP TRIGGER a_song_row AFTER UPDATE OF title ON main.songs BEGIN INSERT INTO audit VALUES ('songs', new.id, 'row'); END;
    CREATE TEMP TRIGGER a_song_any AFTER UPDATE ON main.songs BEGIN INSERT INTO audit VALUES ('songs', new.id, 'any'); END;
    CREATE TEMP TRIGGER a_album_row AFTER UPDATE OF name ON main.albums BEGIN INSERT INTO audit VALUES ('albums', new.id, 'row'); END;
    CREATE TEMP TRIGGER a_artist_row AFTER UPDATE OF name ON main.artists BEGIN INSERT INTO audit VALUES ('artists', new.id, 'row'); END;
    CREATE TEMP TRIGGER a_sa_del AFTER DELETE ON main.song_artists BEGIN INSERT INTO audit VALUES ('song_artists', old.song_id, 'del'); END;
    CREATE TEMP TRIGGER a_sg_del AFTER DELETE ON main.song_genres BEGIN INSERT INTO audit VALUES ('song_genres', old.song_id, 'del'); END;
    CREATE TEMP TRIGGER a_aa_del AFTER DELETE ON main.album_artists BEGIN INSERT INTO audit VALUES ('album_artists', old.album_id, 'del'); END;
  `);
});

const audit = (tbl: string, what: string) =>
  (conn.raw.query('SELECT id FROM audit WHERE tbl = ? AND what = ? ORDER BY id').all(tbl, what) as { id: string }[]).map((r) => r.id);
const clearAudit = () => conn.raw.exec('DELETE FROM audit');
const gens = (table: string) => conn.raw.query(`SELECT DISTINCT gen FROM ${table} ORDER BY gen`).all().map((r: any) => r.gen);
const links = () => ({
  artists: conn.raw.query('SELECT song_id, artist_id, role FROM song_artists ORDER BY 1, 2, 3').all(),
  genres: conn.raw.query('SELECT song_id, genre FROM song_genres ORDER BY 1, 2').all(),
});

describe('buildInsert whereChanged', () => {
  test('adds a NULL-safe row-value guard', () => {
    const sql = buildInsert('t', ['id', 'a', 'b'], 1, { kind: 'upsert', target: ['id'], whereChanged: ['a', 'b'] });
    expect(sql).toBe('INSERT INTO t (id,a,b) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET a=excluded.a,b=excluded.b WHERE (t.a,t.b) IS NOT (excluded.a,excluded.b)');
  });
  test('no guard without updatable columns or a guard list', () => {
    expect(buildInsert('t', ['id'], 1, { kind: 'upsert', target: ['id'], whereChanged: ['id'] })).not.toContain('WHERE');
    expect(buildInsert('t', ['id', 'a'], 1, { kind: 'upsert', target: ['id'] })).not.toContain('WHERE');
  });
  test('rejects unsafe guard identifiers', () => {
    expect(() => buildInsert('t', ['id', 'a'], 1, { kind: 'upsert', target: ['id'], whereChanged: ['a;drop'] })).toThrow();
  });
});

describe('writeSongs', () => {
  test('unchanged rows and their links are not rewritten; gen is still stamped', async () => {
    const lib = makeLibrary(3, 4);
    await writeSongs(conn, mapSongs(lib.songs, 1));
    const before = links();
    clearAudit();

    await writeSongs(conn, mapSongs(lib.songs, 1));
    expect(audit('songs', 'any')).toEqual([]); // same gen: nothing at all written
    expect(audit('song_artists', 'del')).toEqual([]);
    expect(audit('song_genres', 'del')).toEqual([]);

    await writeSongs(conn, mapSongs(lib.songs, 2));
    expect(audit('songs', 'row')).toEqual([]); // only the narrow gen stamp
    expect(audit('songs', 'any')).toHaveLength(lib.songs.length);
    expect(gens('songs')).toEqual([2]);
    expect(links()).toEqual(before);
  });

  test('a changed row is rewritten with its links; the rest are left alone', async () => {
    const lib = makeLibrary(3, 4);
    await writeSongs(conn, mapSongs(lib.songs, 1));
    clearAudit();
    lib.songs[2] = { ...lib.songs[2], title: 'Renamed', genre: 'Jazz', genres: [{ name: 'Jazz' }, { name: 'Blues' }] };
    lib.songs[5] = { ...lib.songs[5], artists: [{ id: 'arX', name: 'New Artist' }], artistId: 'arX', artist: 'New Artist' };
    await writeSongs(conn, mapSongs(lib.songs, 2));
    expect(audit('songs', 'row')).toEqual(['s2', 's5']);
    expect(audit('song_genres', 'del').sort()).toEqual(['s2', 's5']);
    expect((await getSong('s2'))?.title).toBe('Renamed');
    expect(conn.raw.query("SELECT genre FROM song_genres WHERE song_id = 's2' ORDER BY genre").all().map((r: any) => r.genre)).toEqual(['Blues', 'Jazz']);
    expect(conn.raw.query("SELECT artist_id FROM song_artists WHERE song_id = 's5' AND role = 'artist'").all().map((r: any) => r.artist_id)).toEqual(['arX']);
    expect((await artistSongs('arX')).map((s) => s.id)).toEqual(['s5']);
    expect(gens('songs')).toEqual([2]);
    // Link tables match a from-scratch write of the same input.
    const now = links();
    conn.raw.exec('DELETE FROM song_artists; DELETE FROM song_genres; DELETE FROM songs');
    await writeSongs(conn, mapSongs(lib.songs, 2));
    expect(links()).toEqual(now);
  });

  test('NULL <-> value transitions are detected', async () => {
    const lib = makeLibrary(1, 3);
    const s = lib.songs[0];
    delete s.played;
    delete s.starred;
    await writeSongs(conn, mapSongs([s], 1));
    expect((await getSong(s.id))?.playedAt).toBeNull();
    clearAudit();

    await writeSongs(conn, mapSongs([{ ...s, played: '2026-10-01T00:00:00Z' }], 1));
    expect(audit('songs', 'row')).toEqual([s.id]);
    expect((await getSong(s.id))?.playedAt).toBe('2026-10-01T00:00:00.000Z');
    clearAudit();

    await writeSongs(conn, mapSongs([s], 1));
    expect(audit('songs', 'row')).toEqual([s.id]);
    expect((await getSong(s.id))?.playedAt).toBeNull();
    clearAudit();

    // replay_gain_json / extra_json switch between NULL and JSON too.
    await writeSongs(conn, mapSongs([{ ...s, replayGain: { trackGain: -6 } }], 1));
    expect(audit('songs', 'row')).toEqual([s.id]);
  });

  test('prune keeps unchanged rows of the new generation and drops rows gone from the server', async () => {
    const lib = makeLibrary(3, 4);
    await writeSongs(conn, mapSongs(lib.songs, 1));
    const kept = lib.songs.filter((x) => x.id !== 's7');
    await writeSongs(conn, mapSongs(kept, 2));
    const pruned = await pruneOlderGenerations(conn, 2);
    expect(pruned.songs).toBe(1);
    expect(conn.raw.query('SELECT COUNT(*) n FROM songs').get()).toEqual({ n: kept.length });
    expect(await getSong('s7')).toBeNull();
    expect(conn.raw.query("SELECT COUNT(*) n FROM song_artists WHERE song_id = 's7'").get()).toEqual({ n: 0 });
    expect(conn.raw.query("SELECT COUNT(*) n FROM song_genres WHERE song_id = 's7'").get()).toEqual({ n: 0 });
  });
});

describe('writeAlbums / writeArtists', () => {
  test('unchanged albums and artists are not rewritten but move to the new generation', async () => {
    const lib = makeLibrary(4, 2);
    await writeSongs(conn, mapSongs(lib.songs, 1));
    await writeAlbums(conn, mapAlbums(lib.albums, 1));
    await writeArtists(conn, lib.artists, 1, new Set(['ar0']));
    clearAudit();
    lib.albums[1] = { ...lib.albums[1], name: 'Changed', artists: [{ id: 'ar9', name: 'Other' }], artistId: 'ar9' };
    await writeAlbums(conn, mapAlbums(lib.albums, 2));
    await writeArtists(conn, lib.artists, 2, new Set(['ar0']));
    expect(audit('albums', 'row')).toEqual(['al1']);
    expect(audit('album_artists', 'del')).toEqual(['al1']);
    expect(audit('artists', 'row')).toEqual([]);
    expect(gens('albums')).toEqual([2]);
    expect(gens('artists')).toEqual([2]);
    expect(conn.raw.query("SELECT artist_id FROM album_artists WHERE album_id = 'al1'").all()).toEqual([{ artist_id: 'ar9' }]);
    // The album-artist flag is still authoritative on a full write, even for otherwise unchanged rows.
    await writeArtists(conn, lib.artists, 2, new Set(['ar1']));
    expect(conn.raw.query('SELECT id FROM artists WHERE is_album_artist = 1').all()).toEqual([{ id: 'ar1' }]);
  });

  test('album year bounds still follow song changes when the album row is unchanged', async () => {
    const lib = makeLibrary(1, 2);
    await writeSongs(conn, mapSongs(lib.songs, 1));
    await writeAlbums(conn, mapAlbums(lib.albums, 1));
    expect(conn.raw.query('SELECT min_year, max_year FROM albums').get()).toEqual({ min_year: 1990, max_year: 1990 });
    await writeSongs(conn, mapSongs([{ ...lib.songs[1], year: 2001 }], 1));
    await writeAlbums(conn, mapAlbums(lib.albums, 1));
    expect(conn.raw.query('SELECT min_year, max_year FROM albums').get()).toEqual({ min_year: 1990, max_year: 2001 });
  });
});

describe('sync engine', () => {
  test('a light refresh of unchanged favourites rewrites no song rows', async () => {
    const lib = makeLibrary(6, 5);
    const { client } = fakeClient(lib);
    expect((await runSync(conn, client)).kind).toBe('full');
    clearAudit();
    const light = await runSync(conn, client);
    expect(light.kind).toBe('light');
    expect(light.counts.starred).toBeGreaterThan(0);
    expect(audit('songs', 'any')).toEqual([]);
    expect(audit('song_artists', 'del')).toEqual([]);
    expect(audit('albums', 'row')).toEqual([]);
  });

  test('a repeat full sync rewrites only changed songs and prunes removed ones', async () => {
    const lib = makeLibrary(6, 5);
    const { client } = fakeClient(lib);
    await runSync(conn, client);
    const total = lib.songs.length;
    clearAudit();
    lib.songs = lib.songs.filter((s) => s.id !== 's29');
    lib.songs[3] = { ...lib.songs[3], title: 'New Title', genres: [{ name: 'Ambient' }], genre: 'Ambient' };
    lib.scan = { ...lib.scan, lastScan: '2026-10-26T00:00:00Z' };
    const cacheBefore = conn.raw.query('PRAGMA cache_size').get();
    const out = await runSync(conn, client);
    expect(out.kind).toBe('full');
    expect(out.pruned.songs).toBe(1);
    expect(audit('songs', 'row')).toEqual(['s3']);
    expect(conn.raw.query('SELECT COUNT(*) n FROM songs').get()).toEqual({ n: total - 1 });
    expect(gens('songs')).toEqual([2]);
    expect((await getSong('s3'))?.title).toBe('New Title');
    expect(conn.raw.query("SELECT genre FROM song_genres WHERE song_id = 's3'").all()).toEqual([{ genre: 'Ambient' }]);
    expect(conn.raw.query("SELECT COUNT(*) n FROM song_genres WHERE song_id = 's29'").get()).toEqual({ n: 0 });
    expect(conn.raw.query('SELECT COUNT(*) n FROM mix_catalog').get()).toEqual({ n: total - 1 });
    expect(conn.raw.query('PRAGMA cache_size').get()).toEqual(cacheBefore);
  });
});

describe('batched annotation and outbox writes', () => {
  test('setStarredLocal stars and clears many ids at once, duplicates included', async () => {
    const lib = makeLibrary(2, 3);
    await writeSongs(conn, mapSongs(lib.songs, 1));
    await setStarredLocal('song', ['s0', 's1', 's1', 'missing'], '2026-10-25T00:00:00.000Z');
    expect(conn.raw.query("SELECT id FROM songs WHERE starred_at = '2026-10-25T00:00:00.000Z' ORDER BY id").all()).toEqual([{ id: 's0' }, { id: 's1' }]);
    expect(conn.raw.query("SELECT id FROM starred WHERE kind = 'song' AND starred_at = '2026-10-25T00:00:00.000Z' ORDER BY id").all()).toEqual([
      { id: 'missing' },
      { id: 's0' },
      { id: 's1' },
    ]);
    await setStarredLocal('song', ['s0', 'missing'], null);
    expect((await getSong('s0'))?.starredAt).toBeNull();
    expect((await getSong('s1'))?.starredAt).toBe('2026-10-25T00:00:00.000Z');
    expect(conn.raw.query("SELECT id FROM starred WHERE kind = 'song' AND id IN ('s0', 'missing', 's1') ORDER BY id").all()).toEqual([{ id: 's1' }]);
  });

  test('deleteOutbox removes a batch of ids', async () => {
    for (const id of ['a', 'b', 'c']) await enqueueOutbox({ id, kind: 'k', payload: {} });
    await deleteOutbox(['a', 'c', 'zz']);
    expect(await countOutbox()).toBe(1);
    await deleteOutbox('b');
    expect(await countOutbox()).toBe(0);
  });
});
