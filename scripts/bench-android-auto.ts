// bun scripts/bench-android-auto.ts. Times host-side catalog work, excluding device IPC.
import { updateNetworkPolicy } from '../src/api/networkPolicy';
import { browse, resolvePlayback, search } from '../src/auto/catalog';
import { detachCurrentDb, invalidate, setCurrentDb } from '../src/db/core';
import { migrate } from '../src/db/schema';
import { createBunDb } from '../src/db/testing/bunSqlite';

const conn = createBunDb();
await migrate(conn);
setCurrentDb(conn, 'bench');
await conn.execAsync(`
  WITH RECURSIVE nums(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM nums WHERE i<30000)
  INSERT INTO songs(id,title,sort_title,display_artist,artist_id,album,album_id,track,search_name,search_text)
  SELECT 's'||i, 'Song '||i, 'song '||i, 'Artist '||(i%200), 'ar'||(i%200), 'Album '||(i/10), 'al'||(i/10), i%10+1,
    'song '||i, 'song '||i||' artist '||(i%200)||' album '||(i/10) FROM nums;
  INSERT INTO artists(id,name,sort_name,search_name,search_text)
    SELECT DISTINCT artist_id,display_artist,lower(display_artist),lower(display_artist),lower(display_artist) FROM songs;
  INSERT INTO albums(id,name,sort_name,search_name,search_text)
    SELECT DISTINCT album_id,album,lower(album),lower(album),lower(album) FROM songs;
  INSERT INTO song_artists SELECT id,artist_id,'artist' FROM songs;
  INSERT INTO downloads(song_id,status,created_at,updated_at) SELECT id,'ready',1,1 FROM songs WHERE rowid%20=0;
  ANALYZE;
`);

async function time(label: string, cached: boolean, read: () => Promise<unknown>) {
  const times: number[] = [];
  for (let i = 0; i < 16; i++) {
    if (!cached) { invalidate('songs'); await Promise.resolve(); }
    const start = performance.now();
    await read();
    if (i) times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  console.log(label.padEnd(32), times[7].toFixed(3), 'ms median,', times[14].toFixed(3), 'ms max');
}
const byTitle = async (parent: string, title: string) => (await browse(parent, 0, 80)).find(item => item.title === title)!.id;
const library = await byTitle('root', 'Library');
const songs = await byTitle(library, 'Songs');
const artists = await byTitle(library, 'Artists');
const albums = await byTitle(library, 'Albums');
const home = await byTitle('root', 'Home');
const alphabet = await byTitle(albums, 'Jump to letter');
const letter = await byTitle(alphabet, 'A');
await time('Songs page, cache miss', false, () => browse(songs, 0, 80));
await time('Songs page, cache hit', true, () => browse(songs, 0, 80));
await time('Search, cache miss', false, () => search('Song 27619', 0, 80));
await time('Search, cache hit', true, () => search('Song 27619', 0, 80));
await time('Voice, raw transcript', false, () => resolvePlayback({ query: 'Song 27619' }));
await time('Voice, title and artist', false, () => resolvePlayback({
  query: '', voice: { focus: 'song', title: 'Song 27619', artist: 'Artist 19' },
}));
await conn.runAsync("UPDATE songs SET sort_title = 'custom sort' WHERE id = 's27619'");
await time('Voice, custom sort fallback', false, () => resolvePlayback({
  query: '', voice: { focus: 'song', title: 'Song 27619', artist: 'Artist 19' },
}));
await conn.runAsync("UPDATE songs SET sort_title = 'song 27619' WHERE id = 's27619'");
await time('Home with no history', false, () => browse(home, 0, 80));
await conn.execAsync("INSERT INTO history(song_id, played_at) SELECT id, rowid FROM songs WHERE rowid % 15 = 0");
await time('Home with 2k listens', false, () => browse(home, 0, 80));
await time('Album initials, cache miss', false, () => browse(alphabet, 0, 80));
await time('Albums in A, cache miss', false, () => browse(letter, 0, 80));
// Skip the Play and Shuffle rows to resolve a song occurrence.
const item = (await browse(songs, 0, 80)).find(row => !row.icon)!.id;
await time('Resolve 30k-song queue', false, () => resolvePlayback({ mediaId: item }));
updateNetworkPolicy({ offlineMode: true });
await time('Offline artists, cache miss', false, () => browse(artists, 0, 2147483647));
await time('Offline search, cache miss', false, () => search('Artist 20', 0, 80));
await detachCurrentDb();
await conn.closeAsync();
