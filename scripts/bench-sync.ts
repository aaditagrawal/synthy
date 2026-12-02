// Benchmarks the library sync against the disposable Navidrome test server.
//   set -a; source /tmp/shear-nd-test.env; set +a; bun scripts/bench-sync.ts [runs]
// Uses the real SubsonicClient + sync engine with bun:sqlite standing in for expo-sqlite (same SQLite
// 3.53 line), so the numbers are desktop/Bun numbers, not phone numbers. Never prints credentials.
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { login } from '../src/api/authCore';
import { SubsonicClient } from '../src/api/client';
import type { Album, Artist, Song } from '../src/api/types';
import { detachCurrentDb, setCurrentDb, type SQLiteDatabase } from '../src/db/core';
import { mapAlbums, mapSongs } from '../src/db/repo/library';
import { albumSongs, listSongs } from '../src/db/repo/songs';
import { listAlbums } from '../src/db/repo/albums';
import { searchLocal } from '../src/db/repo/search';
import { libraryCounts } from '../src/db/repo/shelves';
import { CONNECTION_PRAGMAS, migrate } from '../src/db/schema';
import { PAGE_SIZE, PAGES_AHEAD, pageAll, runSync } from '../src/db/syncEngine';
import { createBunDb } from '../src/db/testing/bunSqlite';

const URL_ = process.env.ND_TEST_URL;
const USER = process.env.ND_TEST_USER;
const PASS = process.env.ND_TEST_PASSWORD;
if (!URL_ || !USER || !PASS) {
  console.error('Set ND_TEST_URL, ND_TEST_USER and ND_TEST_PASSWORD (source /tmp/shear-nd-test.env).');
  process.exit(2);
}
if (/:4533\b/.test(URL_)) {
  console.error('Refusing to benchmark against a real server (port 4533).');
  process.exit(2);
}

const runs = Math.max(1, Number(process.argv[2] ?? 5));

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

async function time<T>(fn: () => Promise<T>): Promise<[number, T]> {
  const t0 = performance.now();
  const v = await fn();
  return [performance.now() - t0, v];
}

async function freshDb(path: string): Promise<SQLiteDatabase> {
  await detachCurrentDb();
  const conn = createBunDb(path);
  if (path !== ':memory:') await conn.execAsync(CONNECTION_PRAGMAS);
  await migrate(conn);
  setCurrentDb(conn, 'bench');
  return conn;
}

const account = await login(
  {
    fetchImpl: fetch,
    randomSalt: () => randomBytes(16).toString('hex'),
    sha256Hex: async (s) => createHash('sha256').update(s, 'utf8').digest('hex'),
  },
  URL_,
  USER,
  PASS,
);
const client = new SubsonicClient(account);
const dir = mkdtempSync(join(tmpdir(), 'beatly-bench-'));

const results: Record<string, number[]> = {};
const add = (k: string, v: number) => (results[k] ??= []).push(v);
let lastCounts = '';
let lastRequests = 0;
let lastPhases: Record<string, number> = {};

try {
  for (let i = 0; i < runs; i++) {
    // 1. Network only: page songs/albums/artists exactly like the engine, no writes.
    let songs: Song[] = [];
    let albums: Album[] = [];
    let artists: Artist[] = [];
    const [net] = await time(async () => {
      await pageAll<Song>(
        (o) => client.search3('', { songCount: PAGE_SIZE, songOffset: o, albumCount: 0, artistCount: 0 }).then((r) => r.song),
        async (p) => void songs.push(...p),
      );
      await pageAll<Album>(
        (o) => client.search3('', { albumCount: PAGE_SIZE, albumOffset: o, songCount: 0, artistCount: 0 }).then((r) => r.album),
        async (p) => void albums.push(...p),
      );
      await pageAll<Artist>(
        (o) => client.search3('', { artistCount: PAGE_SIZE, artistOffset: o, songCount: 0, albumCount: 0 }).then((r) => r.artist),
        async (p) => void artists.push(...p),
      );
    });
    add('network paging songs+albums+artists, sequential (ms)', net);

    const [netAhead] = await time(async () => {
      const sink = async () => undefined;
      const ahead = { ahead: PAGES_AHEAD };
      await pageAll<Song>((o) => client.search3('', { songCount: PAGE_SIZE, songOffset: o, albumCount: 0, artistCount: 0 }).then((r) => r.song), sink, undefined, ahead);
      await pageAll<Album>((o) => client.search3('', { albumCount: PAGE_SIZE, albumOffset: o, songCount: 0, artistCount: 0 }).then((r) => r.album), sink, undefined, ahead);
      await pageAll<Artist>((o) => client.search3('', { artistCount: PAGE_SIZE, artistOffset: o, songCount: 0, albumCount: 0 }).then((r) => r.artist), sink, undefined, ahead);
    });
    add(`network paging songs+albums+artists, ${PAGES_AHEAD} pages ahead (ms)`, netAhead);

    // 2. Mapping only.
    const [map] = await time(async () => {
      mapSongs(songs, 1);
      mapAlbums(albums, 1);
    });
    add('map songs+albums to rows (ms)', map);
    songs = [];
    albums = [];
    artists = [];

    // 3. Full sync into an in-memory DB: sequential paging vs pages ahead, interleaved.
    let conn = await freshDb(':memory:');
    const [fullSeq] = await time(() => runSync(conn, client, { force: true, pagesAhead: 0 }));
    add('full sync, :memory: DB, sequential paging (ms)', fullSeq);
    conn = await freshDb(':memory:');
    const [fullMem, out] = await time(() => runSync(conn, client, { force: true }));
    add(`full sync, :memory: DB, ${PAGES_AHEAD} pages ahead (ms)`, fullMem);
    lastCounts = JSON.stringify(out.counts);
    lastRequests = out.requests;
    lastPhases = out.timings;

    // 4. Full sync into a WAL file DB (synchronous=NORMAL, like the app), then a light refresh.
    const file = join(dir, `bench-${i}.db`);
    conn = await freshDb(file);
    const [fullFile] = await time(() => runSync(conn, client, { force: true }));
    add('full sync, WAL file DB (ms)', fullFile);
    const [light, lightOut] = await time(() => runSync(conn, client));
    if (lightOut.kind !== 'light') throw new Error(`expected light refresh, got ${lightOut.kind}`);
    add('light refresh, WAL file DB (ms)', light);

    // 5. Local reads on the file DB.
    add('listSongs all, title sort (ms)', (await time(() => listSongs({ sort: 'title' })))[0]);
    add('listAlbums all, artist sort (ms)', (await time(() => listAlbums({ sort: 'artist' })))[0]);
    add("searchLocal('the') all kinds (ms)", (await time(() => searchLocal('the')))[0]);
    add("searchLocal('love you') (ms)", (await time(() => searchLocal('love you')))[0]);
    add('libraryCounts (ms)', (await time(() => libraryCounts()))[0]);
    const [first] = await listAlbums({ sort: 'name', limit: 1 });
    add('albumSongs one album (ms)', (await time(() => albumSongs(first.id)))[0]);
    await detachCurrentDb();
  }
} finally {
  await detachCurrentDb();
  rmSync(dir, { recursive: true, force: true });
}

console.log(`Beatly sync bench — ${new Date().toISOString()} — bun ${Bun.version} — server ${account.serverVersion} — runs=${runs}`);
console.log(`library: ${lastCounts}; requests per full sync: ${lastRequests}`);
console.log(`last full-sync phase timings (ms, network+writes): ${JSON.stringify(lastPhases)}`);
console.log('| measurement | median ms | min | max |');
console.log('| --- | ---: | ---: | ---: |');
for (const [k, xs] of Object.entries(results)) {
  console.log(`| ${k.replace(' (ms)', '')} | ${median(xs).toFixed(1)} | ${Math.min(...xs).toFixed(1)} | ${Math.max(...xs).toFixed(1)} |`);
}
