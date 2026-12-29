import { afterEach, beforeEach, expect, test } from 'bun:test';

import { registerSecret, unregisterSecret } from '../api/errors';
import { updateNetworkPolicy } from '../api/networkPolicy';
import { detachCurrentDb, invalidate, setCurrentDb } from '../db/core';
import { migrate } from '../db/schema';
import { runSync } from '../db/syncEngine';
import { createBunDb } from '../db/testing/bunSqlite';
import { fakeClient, makeLibrary } from '../db/testing/fakeServer';
import { useDevices } from '../player/outputs';
import { usePlayerStore } from '../player/store';
import { browse, getItem, onMissingCarArtwork, queueTarget, resolvePlayback, resumeItem, search, type CarItem } from './catalog';

let conn: ReturnType<typeof createBunDb>;
beforeEach(async () => {
  await detachCurrentDb();
  conn = createBunDb();
  await migrate(conn);
  setCurrentDb(conn, 'accountA');
  updateNetworkPolicy({ offlineMode: false, connected: true });
  await runSync(conn, fakeClient(makeLibrary(18, 5)).client);
});
afterEach(async () => {
  await detachCurrentDb();
  await conn.closeAsync();
  updateNetworkPolicy({ offlineMode: false, connected: true });
});

// Collections open with Play and Shuffle rows ahead of their songs.
const songsOnly = (items: CarItem[]) => items.filter(item => !item.icon);

async function branch(parent: string, title: string): Promise<CarItem> {
  const hit = (await browse(parent, 0, 1000)).find(item => item.title === title);
  if (!hit) throw Error('Missing menu entry ' + title);
  return hit;
}

test('unpaged hosts reach every song, paged hosts receive the requested slice, and repeated reads share one SQL query', async () => {
  const library = await branch('root', 'Library');
  const songs = await branch(library.id, 'Songs');
  const before = conn.stats.calls;
  const [first, repeat] = await Promise.all([browse(songs.id, 0, 2147483647), browse(songs.id, 0, 2147483647)]);
  expect(conn.stats.calls - before).toBe(1);
  expect(repeat).toBe(first);
  expect(first.length).toBe(80);
  const next = await browse(first[79].id, 0, 2147483647);
  const full = [...first.slice(0, -1), ...next];
  expect(full.slice(0, 2).map(i => i.title)).toEqual(['Play', 'Shuffle']);
  expect(new Set(full.map(i => i.id)).size).toBe(92);
  expect(await browse(songs.id, 75, 9)).toEqual(full.slice(75, 84));
});

test('playlist duplicates keep their server occurrence and changed entries cannot select another song', async () => {
  const lists = await branch('root', 'Playlists');
  const road = await branch(lists.id, 'Road Trip');
  const items = songsOnly(await browse(road.id, 0, 10));
  expect(items[2].id).not.toBe(items[0].id);
  expect(await resolvePlayback({ mediaId: items[2].id })).toEqual({
    accountId: 'accountA', context: { kind: 'playlist', id: 'p1', title: 'Road Trip' },
    songIds: ['s1', 's2', 's1', 's7'], startIndex: 2, shuffle: false,
  });
  await conn.runAsync("UPDATE playlist_entries SET song_id = 's3' WHERE playlist_id = 'p1' AND position = 2");
  invalidate('playlist_entries');
  expect(await resolvePlayback({ mediaId: items[2].id })).toBeNull();
  expect(songsOnly(await browse(road.id, 0, 10))[2].id).not.toBe(items[2].id);
});

test('voice resolves tracks, whole named collections, accent-folded artists and no hits', async () => {
  expect((await resolvePlayback({ query: 'Road Trip' }))?.context.kind).toBe('playlist');
  expect((await resolvePlayback({ query: 'Album 1' }))?.songIds).toEqual(['s5', 's6', 's7', 's8', 's9']);
  expect((await resolvePlayback({ query: 'Beyonce' }))?.context.id).toBe('ar1');
  expect((await resolvePlayback({ query: 'Love Song 0' }))?.songIds).toEqual(['s0']);
  expect(await resolvePlayback({ query: 'no such track' })).toBeNull();
  const pages = await search('love song', 0, 3);
  expect(pages).toHaveLength(3);
  expect(await getItem(pages[0].id)).toEqual(pages[0]);
});

test('Assistant focus resolves the requested type and artist even with an empty or ambiguous transcript', async () => {
  await conn.runAsync("UPDATE songs SET title = 'Love Song 0', search_name = 'love song 0', search_text = 'love song 0 beyonce' WHERE id = 's5'");
  expect((await resolvePlayback({ query: 'Love Song 0', voice: { focus: 'song', title: 'Love Song 0', artist: 'Beyonce' } }))?.songIds).toEqual(['s5']);
  expect((await resolvePlayback({ query: '', voice: { focus: 'song', title: 'Love Song 0', album: 'Album 1' } }))?.songIds).toEqual(['s5']);
  expect((await resolvePlayback({ query: 'Love Song 0', voice: { focus: 'song', title: 'Love Song 0', artist: 'Wrong Artist' } }))).toBeNull();
  expect((await resolvePlayback({ query: 'Play Road Trip', voice: { focus: 'playlist', playlist: 'Road Trip' } }))?.context.id).toBe('p1');
  expect((await resolvePlayback({ query: 'Play Jazz', voice: { focus: 'genre', genre: 'Jazz' } }))?.context)
    .toEqual({ kind: 'genre', id: 'Jazz', title: 'Jazz' });
  expect((await resolvePlayback({ query: '' }))?.shuffle).toBe(true);
  expect((await resolvePlayback({ query: '', voice: { focus: 'song' } }))?.shuffle).toBe(true);
});

test('genres and saved-track metadata use the local download filter', async () => {
  const library = await branch('root', 'Library');
  const genres = await branch(library.id, 'Genres');
  const rock = await branch(genres.id, 'Rock');
  expect((await resolvePlayback({ mediaId: rock.id }))?.songIds).toContain('s0');
  expect(await resumeItem('accountA', 's0', 90)).toMatchObject({ title: 'Love Song 0', completion: 0.5 });
  await conn.runAsync("INSERT INTO downloads(song_id,status,created_at,updated_at) VALUES('s7','ready',1,1)");
  updateNetworkPolicy({ offlineMode: true });
  expect((await browse(genres.id, 0, 80)).map(item => item.title)).toEqual(['Pop']);
  expect(await resumeItem('accountA', 's0', 90)).toBeNull();
  expect(await resumeItem('accountB', 's7', 90)).toBeNull();
  expect(await resolvePlayback({ query: '', voice: { focus: 'genre', genre: 'Jazz' } })).toBeNull();
});

test('large album lists jump to normalized initials and carry the letter into More', async () => {
  await conn.execAsync(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<100)
    INSERT INTO albums(id, name, sort_name, search_name, search_text)
      SELECT 'bx'||i, 'Björk '||i, 'bjork '||i, 'bjork '||i, 'bjork '||i FROM n;
    INSERT INTO albums(id, name, sort_name) VALUES ('numeric', '2 Albums', '2 albums'), ('other', '東京', '東京');`);
  const albums = await branch((await branch('root', 'Library')).id, 'Albums');
  const jump = await branch(albums.id, 'Jump to letter');
  expect((await browse(jump.id, 0, 80)).map(item => item.title)).toEqual(['0–9', 'A', 'B', 'Other']);
  const letter = await branch(jump.id, 'B');
  const page = await browse(letter.id, 0, 2147483647);
  const next = await browse(page.at(-1)!.id, 0, 2147483647);
  expect(page.at(-1)?.title).toBe('More');
  expect(next).toHaveLength(21);
  expect([...page.slice(0, -1), ...next].every(item => item.title.startsWith('Björk '))).toBe(true);
  expect(new Set([...page.slice(0, -1), ...next].map(item => item.id)).size).toBe(100);
});

test('offline browse, search and playback only expose downloaded tracks and their collections', async () => {
  const songs = await branch((await branch('root', 'Library')).id, 'Songs');
  const picked = songsOnly(await browse(songs.id, 0, 3))[0];
  await conn.runAsync("INSERT INTO downloads(song_id,status,created_at,updated_at) VALUES ('s7','ready',1,1), ('s0','queued',1,1)");
  updateNetworkPolicy({ offlineMode: true });
  expect(await resolvePlayback({ mediaId: picked.id })).toBeNull();
  const available = songsOnly(await browse(songs.id, 0, 10));
  expect(available.length).toBe(1);
  expect(await resolvePlayback({ mediaId: available[0].id })).toMatchObject({ songIds: ['s7'], startIndex: 0 });
  expect((await search('album 0', 0, 10))).toEqual([]);
  expect((await resolvePlayback({ query: 'Road Trip' }))?.songIds).toEqual(['s7']);
  expect((await resolvePlayback({ query: 'Beyonce' }))?.songIds).toEqual(['s7']);
});

test('sign-out and a new account reject retained browser IDs', async () => {
  const library = await branch('root', 'Library');
  const pick = (await search('Love Song 0', 0, 1))[0];
  await detachCurrentDb();
  expect((await browse('root', 0, 10))[0].title).toBe('Sign in on your phone');
  setCurrentDb(conn, 'accountB');
  expect(await browse(library.id, 0, 10)).toEqual([]);
  expect(await resolvePlayback({ mediaId: pick.id })).toBeNull();
  expect(await getItem(pick.id)).toBeNull();
});

test('finite oversized pages stop at the host boundary', async () => {
  const songs = await branch((await branch('root', 'Library')).id, 'Songs');
  const first = await browse(songs.id, 0, 84);
  const rest = await browse(first[79].id, 0, 84);
  const next = await browse(songs.id, 84, 84);
  expect(rest.length).toBe(5);
  expect(next.length).toBe(8);
  expect(new Set([...first.slice(0, -1), ...rest, ...next].map(item => item.id)).size).toBe(92);
});

test('artwork shares validated filenames, and cached browse results survive download progress writes', async () => {
  const ref = (await search('Love Song 0', 0, 1))[0];
  const filename = '1234567890abcdef1234567890abcdef-01234567-89ab-cdef-0123-456789abcdef.img';
  await conn.runAsync("INSERT INTO artwork_cache(cover_art,file_name) VALUES('mf-s0',?)", [filename]);
  await conn.runAsync("INSERT INTO downloads(song_id,status,art_uri,created_at,updated_at) VALUES('s0','ready','art/mf-s0-600.jpg',1,1)");
  invalidate('artwork_cache');
  await Promise.resolve();
  const enriched = await search('Love Song 0', 0, 1);
  expect(enriched[0]).toMatchObject({ artworkFile: filename, downloadArt: 'art/mf-s0-600.jpg' });
  expect(await getItem(ref.id)).toEqual(enriched[0]);
  invalidate('downloads');
  await Promise.resolve();
  const before = conn.stats.calls;
  expect((await search('Love Song 0', 0, 1))[0]).toBe(enriched[0]);
  expect(conn.stats.calls).toBe(before);

  await conn.runAsync("UPDATE downloads SET art_uri='art/../music/secret-600.jpg'");
  await conn.runAsync("UPDATE artwork_cache SET file_name='../secrets'");
  expect((await getItem(ref.id))?.artworkFile).toBeUndefined();
  expect((await getItem(ref.id))?.downloadArt).toBeUndefined();
});

test('pages report covers without saved art, and albums fall back to downloaded track art', async () => {
  const reported: string[][] = [];
  onMissingCarArtwork(covers => reported.push(covers));
  try {
    const library = await branch('root', 'Library');
    const albums = await branch(library.id, 'Albums');
    const first = await browse(albums.id, 0, 3);
    expect(first.every(item => !item.artworkFile && !item.downloadArt)).toBe(true);
    const covers = reported.flat();
    expect(covers).toHaveLength(3);
    expect(covers.every(cover => cover.startsWith('al-'))).toBe(true);

    const filename = '1234567890abcdef1234567890abcdef-01234567-89ab-cdef-0123-456789abcdef.img';
    await conn.runAsync('INSERT INTO artwork_cache(cover_art,file_name) VALUES(?,?)', [covers[0], filename]);
    const song = await conn.getFirstAsync<{ id: string }>('SELECT s.id FROM songs s JOIN albums a ON a.id = s.album_id WHERE a.cover_art = ? LIMIT 1', [covers[1]]);
    await conn.runAsync("INSERT INTO downloads(song_id,status,art_uri,created_at,updated_at) VALUES(?,'ready','art/mf-x-600.jpg',1,1)", [song!.id]);
    invalidate('artwork_cache');
    await Promise.resolve();
    reported.length = 0;
    const [cached, saved, missing] = await browse(albums.id, 0, 3);
    expect(cached.artworkFile).toBe(filename);
    expect(saved).toMatchObject({ downloadArt: 'art/mf-x-600.jpg' });
    expect(missing.artworkFile ?? missing.downloadArt).toBeUndefined();
    expect(reported.flat()).toEqual([covers[0], covers[2]]);
  } finally {
    onMissingCarArtwork(null);
  }
});

test('long display labels fit the car payload without changing selection IDs', async () => {
  const title = 'x'.repeat(254) + '🎵'.repeat(500);
  await conn.runAsync("UPDATE songs SET title = ? WHERE id = 's0'", [title]);
  const [item] = await search('Love Song 0', 0, 1);
  expect(item.title.length).toBeLessThanOrEqual(256);
  expect(item.title.endsWith('…')).toBe(true);
  expect(await resolvePlayback({ mediaId: item.id })).toMatchObject({ songIds: ['s0'] });
});

test('search retains the continuation when the host requests the announced item count', async () => {
  await conn.runAsync("UPDATE songs SET search_text = search_text || ' libraryterm'");
  const all = await search('libraryterm', 0, 2147483647);
  expect(all).toHaveLength(80);
  expect(await search('libraryterm', 0, 80)).toEqual(all);
  expect(await search('libraryterm', 77, 3)).toEqual(all.slice(77));
  const remainder = await browse(all[79].id, 0, 80);
  expect(remainder).toHaveLength(11);
  expect(new Set([...all.slice(0, -1), ...remainder].map(item => item.id)).size).toBe(90);
});

test('work already in flight drops its results across a database switch', async () => {
  const songs = await branch((await branch('root', 'Library')).id, 'Songs');
  const picked = songsOnly(await browse(songs.id, 0, 5))[0];
  const pending = Promise.all([browse(songs.id, 5, 5), getItem(picked.id), resolvePlayback({ mediaId: picked.id })]);
  setCurrentDb(conn, 'other');
  expect(await pending).toEqual([[], null, null]);
});

test('browse metadata and retained voice context redact addresses, auth parameters and registered secrets', async () => {
  const token = 'fake-car-secret';
  registerSecret(token);
  try {
    await conn.runAsync("UPDATE songs SET title = ?, display_artist = ?, search_text = search_text || ' address' WHERE id = 's0'",
      ['Love https://fixture.invalid/rest/stream?t=sample', `Guest ${token} jwt=sample`]);
    const library = await branch('root', 'Library');
    const songs = await branch(library.id, 'Songs');
    const item = await branch(songs.id, 'Love [address]');
    expect(item.subtitle).toBe('Guest ••• jwt=•••');
    expect(await getItem(item.id)).toEqual(item);
    const voice = await resolvePlayback({ query: 'Love Song 0 https://fixture.invalid/rest/stream?t=sample' });
    expect(voice?.context.title).toBe('Love Song 0 [address]');
    const [hit] = await search('Love Song 0 https://fixture.invalid/rest/stream?t=sample', 0, 1);
    expect(decodeURIComponent(hit.id)).not.toContain('stream');
    expect(JSON.stringify(hit)).not.toContain(token);
  } finally { unregisterSecret(token); }
});

test('a lost connection explains an empty offline list instead of returning nothing', async () => {
  const library = await branch('root', 'Library');
  const albums = await branch(library.id, 'Albums');
  updateNetworkPolicy({ connected: false });
  const [notice] = await browse(albums.id, 0, 10);
  expect(notice).toMatchObject({ id: 'offline-empty', playable: false, browsable: false });
  expect(await getItem(notice.id)).toEqual(notice);
  expect(await browse(albums.id, 1, 10)).toEqual([]);
  expect(await search('Love Song 0', 0, 10)).toEqual([]);
  expect(await resolvePlayback({ mediaId: notice.id })).toBeNull();
  updateNetworkPolicy({ connected: true });
  expect(await getItem(notice.id)).toBeNull();
  expect((await browse(albums.id, 0, 10)).length).toBeGreaterThan(1);
});

test('the root keeps four tabs, and Liked songs is also the first playlist', async () => {
  expect((await browse('root', 0, 100)).map(item => item.title)).toEqual(['Home', 'Playlists', 'Liked songs', 'Library']);
  const library = await branch('root', 'Library');
  expect((await browse(library.id, 0, 100)).map(item => item.title)).toEqual(['Albums', 'Artists', 'Songs', 'Downloads', 'Genres']);
  const playlists = await branch('root', 'Playlists');
  const lists = await browse(playlists.id, 0, 100);
  expect(lists[0]).toEqual(await branch('root', 'Liked songs'));
  expect(lists.some(item => item.title === 'Road Trip')).toBe(true);
  // Paged hosts see the same order as unpaged ones.
  expect([...await browse(playlists.id, 0, 1), ...await browse(playlists.id, 1, 99)]).toEqual(lists);
});

test('every collection offers Play and Shuffle, and an empty one offers neither', async () => {
  await conn.runAsync('UPDATE songs SET starred_at = NULL');
  invalidate('songs');
  await Promise.resolve();
  const liked = await branch('root', 'Liked songs');
  expect(await browse(liked.id, 0, 100)).toEqual([]);
  expect(await browse(liked.id, 0, 1)).toEqual([]);
  expect(await browse(liked.id, 1, 1)).toEqual([]);
  await conn.runAsync("UPDATE songs SET starred_at = CASE id WHEN 's3' THEN 3 WHEN 's5' THEN 2 WHEN 's8' THEN 1 END WHERE id IN ('s3', 's5', 's8')");
  invalidate('songs');
  await Promise.resolve();
  const [play, shuffle, ...songs] = await browse(liked.id, 0, 100);
  expect([play.title, shuffle.title, play.icon, shuffle.icon]).toEqual(['Play', 'Shuffle', 'play', 'shuffle']);
  expect(play).toMatchObject({ playable: true, browsable: false });
  expect(songs.map(item => item.id.split('/')[4])).toEqual(['s3', 's5', 's8']);
  expect(await resolvePlayback({ mediaId: shuffle.id })).toEqual({
    accountId: 'accountA', context: { kind: 'liked', title: 'Liked songs' }, songIds: ['s3', 's5', 's8'], startIndex: 0, shuffle: true,
  });
  expect(await resolvePlayback({ mediaId: play.id })).toMatchObject({ songIds: ['s3', 's5', 's8'], startIndex: 0, shuffle: false });
  expect(await getItem(shuffle.id)).toEqual(shuffle);

  const road = await branch((await branch('root', 'Playlists')).id, 'Road Trip');
  const [roadPlay, roadShuffle] = await browse(road.id, 0, 2);
  expect(await resolvePlayback({ mediaId: roadShuffle.id })).toMatchObject({
    context: { kind: 'playlist', id: 'p1' }, songIds: ['s1', 's2', 's1', 's7'], shuffle: true,
  });
  expect(roadPlay.id).not.toBe(roadShuffle.id);
  // Actions belong to collections, not to individual songs.
  expect(await getItem(roadPlay.id.replace('//play/', '/s1/play/'))).toBeNull();
});

test('Home offers shuffle shortcuts, recent listening and Up next', async () => {
  await conn.runAsync('UPDATE songs SET starred_at = NULL');
  invalidate('songs');
  await Promise.resolve();
  const home = await branch('root', 'Home');
  expect((await browse(home.id, 0, 100)).map(item => item.title)).toEqual(['Shuffle all songs']);
  await conn.runAsync("UPDATE songs SET starred_at = 1 WHERE id = 's2'");
  await conn.runAsync("INSERT INTO history(song_id, played_at) VALUES ('s6', 10), ('s1', 20), ('s6', 30)");
  invalidate('songs');
  await Promise.resolve();
  usePlayerStore.setState({
    queue: ['s4', 's1', 's9'].map((songId, i) => ({ occurrenceId: 'o' + i, songId })), index: 1, current: null,
  });
  try {
    const items = await browse(home.id, 0, 100);
    expect(items.slice(0, 4).map(item => item.title)).toEqual(['Shuffle liked songs', 'Shuffle all songs', 'Up next', 'Recently played']);
    const albums = items.slice(4);
    expect(albums.length).toBe(2);
    expect(albums.every(item => item.browsable && item.group === 'Recent albums')).toBe(true);
    expect(await resolvePlayback({ mediaId: items[0].id })).toMatchObject({ songIds: ['s2'], shuffle: true });

    const recent = await browse(items[3].id, 0, 100);
    expect(recent.map(item => item.id.split('/')[4])).toEqual(['s6', 's1']);
    expect(await resolvePlayback({ mediaId: recent[1].id })).toMatchObject({ songIds: ['s6', 's1'], startIndex: 1 });

    const upNext = await browse(items[2].id, 0, 100);
    expect(upNext.map(item => item.id.split('/')[4])).toEqual(['s1', 's9']);
    expect(upNext[0].subtitle?.startsWith('Now playing')).toBe(true);
    expect(queueTarget(upNext[1].id)).toBe(2);
    expect(await getItem(upNext[1].id)).toMatchObject({ id: upNext[1].id, playable: true });
    // A saved local row must never become a skip to that index on a different output.
    useDevices.setState({ remote: true });
    expect((await browse(home.id, 0, 100)).some(item => item.title === 'Up next')).toBe(false);
    expect(await browse(items[2].id, 0, 100)).toEqual([]);
    expect(queueTarget(upNext[1].id)).toBeNull();
    expect(await getItem(upNext[1].id)).toBeNull();
    useDevices.setState({ remote: false });
    expect(queueTarget(upNext[1].id)).toBe(2);
    // Replacing a queue with the same songs still creates new occurrences.
    usePlayerStore.setState({ queue: ['s4', 's1', 's9'].map((songId, i) => ({ occurrenceId: 'new' + i, songId })) });
    expect(queueTarget(upNext[1].id)).toBeNull();
    // A row whose queue slot now holds another song no longer selects anything.
    usePlayerStore.setState({ queue: ['s4', 's1', 's3'].map((songId, i) => ({ occurrenceId: 'o' + i, songId })) });
    expect(queueTarget(upNext[1].id)).toBeNull();
    expect(await resolvePlayback({ mediaId: upNext[1].id })).toBeNull();
  } finally {
    useDevices.setState({ remote: false });
    usePlayerStore.setState({ queue: [], index: -1 });
  }
});
