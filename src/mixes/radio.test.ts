import { describe, expect, test } from 'bun:test';

import { catalogMap } from './adapters';
import { profileOf } from './profile';
import { provenanceLabel, radioDiversity, radioFromServer, RADIO_LABELS, spaceByRank, weightedOrder } from './radio';
import { seededRng, type Rng } from './rng';
import { syntheticHistory, syntheticLibrary } from './synthetic';
import type { ListenEvent, MixTrack } from './types';

let n = 0;
function track(over: Partial<MixTrack> = {}): MixTrack {
  n++;
  return {
    id: `t${n}`, title: `Song ${n}`, artist: `Artist ${n}`, albumArtist: `Artist ${n}`, album: `Album ${n}`, albumId: `al${n}`, artistId: `ar${n}`,
    year: 2000, genres: ['Indie'], duration: 200, starred: false, playCount: 0, playedAt: null, rating: 0, explicit: false, ...over,
  };
}

const seed = track({ artist: 'Seed Band', albumArtist: 'Seed Band', artistId: 'seed-artist', genres: ['Shoegaze'] });
const serverA = track({ genres: ['Shoegaze'] });
const serverB = track({ genres: ['Dream Pop'] });
const queued = track({ genres: ['Shoegaze'] });
const local = Array.from({ length: 30 }, (_, i) => track({ genres: ['Shoegaze'], artist: `Local ${i % 10}`, albumArtist: `Local ${i % 10}` }));
const unrelated = Array.from({ length: 20 }, () => track({ genres: ['Polka'] }));
const seedArtistTracks = Array.from({ length: 4 }, () => track({ artist: 'Seed Band', albumArtist: 'Seed Band', artistId: 'seed-artist', genres: ['Shoegaze'] }));
const catalog = catalogMap([seed, serverA, serverB, queued, ...local, ...unrelated, ...seedArtistTracks]);

describe('radioFromServer', () => {
  test('keeps valid server ids, drops unknown, duplicate, queued and seed ids', () => {
    const r = radioFromServer({ songId: seed.id }, ['missing', serverA.id, serverA.id, queued.id, seed.id, serverB.id], catalog, new Set([queued.id]), 2, seededRng(1));
    expect(r.ids.sort()).toEqual([serverA.id, serverB.id].sort());
    expect(r).toMatchObject({ fromServer: 2, fromLibrary: 0 });
    expect(r.items.every((i) => i.source === 'server' && i.label === RADIO_LABELS.server)).toBe(true);
  });

  test('fills the shortfall from local Similar with a visible label', () => {
    const r = radioFromServer({ songId: seed.id }, [serverA.id], catalog, new Set([queued.id]), 20, seededRng(2));
    expect(r.ids).toHaveLength(20);
    expect(new Set(r.ids).size).toBe(20);
    expect(r.fromServer).toBe(1);
    expect(r.fromLibrary).toBe(19);
    expect(r.ids).not.toContain(queued.id);
    expect(r.ids).not.toContain(seed.id);
    const polka = new Set(unrelated.map((t) => t.id));
    expect(r.ids.some((id) => polka.has(id))).toBe(false);
    for (const item of r.items.filter((i) => i.source === 'library')) {
      expect(item.label).toBe('From your library');
      expect(['Shared artist', 'Shared genre']).toContain(item.detail!);
    }
  });

  test('server returns nothing → honest library-only result', () => {
    const r = radioFromServer({ songId: seed.id }, [], catalog, new Set(), 10, seededRng(3));
    expect(r.fromServer).toBe(0);
    expect(r.fromLibrary).toBe(10);
  });

  test('artist seed builds a profile from the artist catalog', () => {
    const r = radioFromServer({ artistId: 'seed-artist' }, [], catalog, new Set(), 50, seededRng(4));
    expect(r.ids.length).toBeGreaterThan(0);
    const ids = new Set(r.ids);
    for (const t of seedArtistTracks) expect(ids.has(t.id)).toBe(true);
    for (const t of unrelated) expect(ids.has(t.id)).toBe(false);
  });

  test('unknown seed and no server results → empty', () => {
    expect(radioFromServer({ songId: 'nope' }, [], catalog, new Set(), 10, seededRng(1)).ids).toEqual([]);
    expect(radioFromServer({ songId: seed.id }, [serverA.id], catalog, new Set(), 0, seededRng(1)).ids).toEqual([]);
  });

  test('bounded at 200 and respects hard filters', () => {
    const many = Array.from({ length: 400 }, (_, i) => track({ genres: ['Shoegaze'], artist: `M${i}`, albumArtist: `M${i}` }));
    const cat = catalogMap([seed, ...many]);
    const r = radioFromServer({ songId: seed.id }, many.slice(0, 300).map((t) => t.id), cat, new Set(), 1000, seededRng(5));
    expect(r.ids).toHaveLength(200);
    expect(r.fromServer).toBe(200);
    const filtered = radioFromServer({ songId: seed.id }, [serverA.id, serverB.id], catalog, new Set(), 5, seededRng(6), { filters: { genre: 'dream pop' } });
    expect(filtered.ids).toEqual([serverB.id]);
  });

  test('applies artist spacing while keeping server rank otherwise', () => {
    const same = Array.from({ length: 3 }, () => track({ artist: 'Same', albumArtist: 'Same', genres: ['Shoegaze'] }));
    const other = Array.from({ length: 3 }, (_, i) => track({ artist: `Other ${i}`, albumArtist: `Other ${i}`, genres: ['Shoegaze'] }));
    const cat = catalogMap([seed, ...same, ...other]);
    const r = radioFromServer({ songId: seed.id }, [...same, ...other].map((t) => t.id), cat, new Set(), 6, seededRng(7));
    expect(r.ids).toEqual([same[0].id, other[0].id, other[1].id, other[2].id, same[1].id, same[2].id]);
  });

  test('provenance follows each item through spacing and accounts for every selected track', () => {
    const r = radioFromServer({ songId: seed.id }, ['missing', serverA.id, serverA.id, serverB.id], catalog,
      new Set(), 10, seededRng(8), { serverProvenanceById: new Map([[serverB.id, 'server-top']]) });
    expect(r.items.map((i) => i.id)).toEqual(r.ids);
    expect(r.items.find((i) => i.id === serverA.id)?.provenance).toBe('server-similar');
    expect(r.items.find((i) => i.id === serverB.id)?.provenance).toBe('server-top');
    expect(r.items.filter((i) => i.source === 'library').every((i) => i.provenance === 'library-similar')).toBe(true);
    expect(r.provenanceCounts).toEqual({ 'server-similar': 1, 'server-top': 1, 'library-similar': 8, 'library-fill': 0 });
    expect(Object.values(r.provenanceCounts).reduce((a, b) => a + b, 0)).toBe(r.ids.length);
    expect(r.fromServer).toBe(2);
    expect(r.fromLibrary).toBe(8);
  });

  test('top-song results have their actual endpoint origin', () => {
    const r = radioFromServer({ artistId: 'unknown' }, [serverA.id], catalog, new Set(), 10, seededRng(9),
      { serverProvenance: 'server-top' });
    expect(r.items[0].provenance).toBe('server-top');
    expect(r.provenanceCounts['server-top']).toBe(1);
    expect(r.provenanceCounts['server-similar']).toBe(0);
  });

  test('broad library fill is opt-in and never labelled as a server or Similar result', () => {
    const lonely = track({ genres: ['Unrelated'] });
    const cat = catalogMap([seed, lonely]);
    expect(radioFromServer({ songId: seed.id }, [], cat, new Set()).ids).toEqual([]);
    const r = radioFromServer({ songId: seed.id }, [], cat, new Set(), 10, seededRng(10), { allowLibraryFill: true });
    expect(r.items).toEqual([{ id: lonely.id, source: 'library', provenance: 'library-fill', label: 'From your library' }]);
    expect(r).toMatchObject({ fromServer: 0, fromLibrary: 1,
      provenanceCounts: { 'server-similar': 0, 'server-top': 0, 'library-similar': 0, 'library-fill': 1 } });
    expect(provenanceLabel(r.items[0].provenance)).toBe('From your library');
    const empty = radioFromServer({ songId: seed.id }, [], cat, new Set(), 0);
    expect(Object.values(empty.provenanceCounts)).toEqual([0, 0, 0, 0]);
  });

  test('broad fill still respects hard filters and queue exclusions', () => {
    const allowed = track({ genres: ['Jazz'], year: 2000 });
    const tooOld = track({ genres: ['Jazz'], year: 1980 });
    const wrongGenre = track({ genres: ['Rock'], year: 2000 });
    const cat = catalogMap([seed, allowed, tooOld, wrongGenre]);
    const options = { allowLibraryFill: true, filters: { genre: 'Jazz', fromYear: 1990 } };
    const r = radioFromServer({ songId: seed.id }, [], cat, new Set(), 10, seededRng(3), options);
    expect(r.ids).toEqual([allowed.id]);
    expect(r.provenanceCounts['library-fill']).toBe(1);
    expect(radioFromServer({ songId: seed.id }, [], cat, new Set([allowed.id]), 10, seededRng(3), options).ids).toEqual([]);
  });

  test('scoped server, similar and broad-fill candidates all require the same account/folder and READY ids', () => {
    const scoped = [seed, serverA, ...local.slice(0, 3), unrelated[0]].map((t) => ({ ...t, accountId: 'A', musicFolderId: 'one' }));
    scoped[3] = { ...scoped[3], accountId: 'B' };
    scoped[4] = { ...scoped[4], musicFolderId: 'two' };
    const cat = catalogMap(scoped);
    const readyIds = new Set(scoped.slice(1).map((t) => t.id));
    const r = radioFromServer({ songId: seed.id }, scoped.slice(1).map((t) => t.id), cat, new Set(), 10,
      seededRng(11), { allowLibraryFill: true, scope: { accountId: 'A', musicFolderId: 'one', offline: true, readyIds } });
    expect(r.ids.sort()).toEqual([scoped[1].id, scoped[2].id, scoped[5].id].sort());
    expect(r.ids).not.toContain(seed.id);
    const localOnly = radioFromServer({ songId: seed.id }, [], cat, new Set(), 10, seededRng(12),
      { allowLibraryFill: true, scope: { accountId: 'A', musicFolderId: 'one', offline: true, readyIds } });
    expect(localOnly.ids.sort()).toEqual(r.ids);
    expect(localOnly.provenanceCounts['library-similar']).toBe(2);
    expect(localOnly.provenanceCounts['library-fill']).toBe(1);
  });

  test('provenance copy states origin and makes no acoustic or personalization claim', () => {
    expect(provenanceLabel('server-similar')).toBe('Similar songs from your server');
    expect(provenanceLabel('server-top')).toBe('Top songs from your server');
    expect(provenanceLabel('library-similar')).toBe('Shared metadata from your library');
    expect(provenanceLabel('library-fill')).toBe('From your library');
  });
});

describe('spaceByRank', () => {
  test('stable when there is nothing to fix', () => {
    const items = ['a', 'b', 'c', 'd'];
    expect(spaceByRank(items, (x) => x, () => '')).toEqual(items);
  });
  test('uses profile keys', () => {
    const a = track({ artist: 'Q', albumArtist: 'Q' });
    const b = track({ artist: 'Q', albumArtist: 'Q' });
    const c = track();
    expect(spaceByRank([a, b, c], (t) => profileOf(t).artist, (t) => profileOf(t).album).map((t) => t.id)).toEqual([a.id, c.id, b.id]);
  });
});

// ---------------------------------------------------------------------------
// Song radio over a realistic library: the reported "radio for one song just plays its album" bug.

interface Lib {
  tracks: MixTrack[];
  catalog: Map<string, MixTrack>;
  seed: MixTrack;
  seedAlbum: MixTrack[];
  byArtist: Map<string, MixTrack[]>;
}

let libN = 0;
function album(artist: string, artistId: string, title: string, year: number, genres: string[], count: number, over: Partial<MixTrack> = {}): MixTrack[] {
  const albumId = `${artistId}-${title}`;
  return Array.from({ length: count }, (_, i) => ({
    id: `lib${libN++}`, title: `${title} ${i + 1}`, artist, albumArtist: artist, album: title, albumId, artistId,
    year, genres, duration: 200, starred: false, playCount: 0, playedAt: null, rating: 0, explicit: false, ...over,
  }));
}

const ROCK = [['Rock'], ['Alternative Rock'], ['Grunge'], ['Hard Rock'], ['Alternative', 'Rock'], ['Indie Rock']];
const OTHER = [['Jazz'], ['Hip-Hop'], ['Classical'], ['Pop'], ['Ambient']];

function library(opts: { rockGenres?: string[][]; seedGenres?: string[]; noGenres?: boolean } = {}): Lib {
  const tracks: MixTrack[] = [];
  const g = (x: string[]) => (opts.noGenres ? [] : x);
  const seedGenres = g(opts.seedGenres ?? ['Grunge']);
  const nevermind = album('Nirvana', 'nirvana', 'Nevermind', 1991, seedGenres, 13);
  tracks.push(...nevermind, ...album('Nirvana', 'nirvana', 'In Utero', 1993, seedGenres, 12));
  const rock = opts.rockGenres ?? ROCK;
  for (let a = 0; a < 60; a++) {
    for (let b = 0; b < 2; b++) {
      tracks.push(...album(`Rock ${a}`, `rock${a}`, `Rock ${a} LP${b}`, 1985 + ((a * 3 + b * 4) % 26), g(rock[a % rock.length]), 10));
    }
  }
  for (let a = 0; a < 40; a++) {
    tracks.push(...album(`Other ${a}`, `other${a}`, `Other ${a} LP`, 1960 + ((a * 7) % 60), g(OTHER[a % OTHER.length]), 10));
  }
  const byArtist = new Map<string, MixTrack[]>();
  for (const t of tracks) byArtist.set(t.artistId, [...(byArtist.get(t.artistId) ?? []), t]);
  return { tracks, catalog: catalogMap(tracks), seed: nevermind[0], seedAlbum: nevermind, byArtist };
}

function shape(ids: readonly string[], catalog: ReadonlyMap<string, MixTrack>) {
  const perArtist = new Map<string, number>();
  const perAlbum = new Map<string, number>();
  for (const id of ids) {
    const t = catalog.get(id)!;
    perArtist.set(t.artistId, (perArtist.get(t.artistId) ?? 0) + 1);
    perAlbum.set(t.albumId, (perAlbum.get(t.albumId) ?? 0) + 1);
  }
  return {
    artists: perArtist.size,
    albums: perAlbum.size,
    maxPerArtist: Math.max(0, ...perArtist.values()),
    maxPerAlbum: Math.max(0, ...perAlbum.values()),
    perArtist,
    perAlbum,
  };
}

const isRock = (t: MixTrack) => t.genres.some((x) => /rock|grunge|alternative/i.test(x));

describe('song radio diversity', () => {
  const lib = library();
  const seedAlbumIds = new Set(lib.seedAlbum.map((t) => t.id));

  test('server answer that is just the seed album (Navidrome without Last.fm) does not collapse the queue', () => {
    const serverSongs = lib.seedAlbum.map((t) => t.id); // includes the seed itself, like Navidrome
    for (let s = 1; s <= 20; s++) {
      const r = radioFromServer({ songId: lib.seed.id }, serverSongs, lib.catalog, new Set(), 50, seededRng(s));
      expect(r.ids).toHaveLength(50);
      expect(r.ids).not.toContain(lib.seed.id);
      expect(r.ids.filter((id) => seedAlbumIds.has(id))).toEqual([]);
      const sh = shape(r.ids, lib.catalog);
      expect(sh.artists).toBeGreaterThanOrEqual(15);
      expect(sh.maxPerArtist).toBeLessThanOrEqual(4);
      expect(sh.maxPerAlbum).toBeLessThanOrEqual(2);
      expect(sh.perArtist.get('nirvana') ?? 0).toBeLessThanOrEqual(4);
      expect(r.ids.every((id) => isRock(lib.catalog.get(id)!))).toBe(true);
    }
  });

  test('empty similarity fallback: no server answer still gives a varied queue of related songs', () => {
    const r = radioFromServer({ songId: lib.seed.id }, [], lib.catalog, new Set(), 50, seededRng(3));
    expect(r.ids).toHaveLength(50);
    expect(r).toMatchObject({ fromServer: 0, fromLibrary: 50 });
    expect(r.items.every((i) => i.provenance === 'library-similar')).toBe(true);
    expect(r.ids.filter((id) => seedAlbumIds.has(id))).toEqual([]);
    const sh = shape(r.ids, lib.catalog);
    expect(sh.artists).toBeGreaterThanOrEqual(15);
    expect(sh.albums).toBeGreaterThanOrEqual(25);
    expect(sh.maxPerArtist).toBeLessThanOrEqual(4);
    expect(r.ids.every((id) => isRock(lib.catalog.get(id)!))).toBe(true);
  });

  test('partial genre matches count ("Alternative Rock" is related to "Rock")', () => {
    const rockSeedLib = library({ seedGenres: ['Rock'], rockGenres: [['Alternative Rock'], ['Hard Rock'], ['Indie Rock']] });
    const r = radioFromServer({ songId: rockSeedLib.seed.id }, [], rockSeedLib.catalog, new Set(), 50, seededRng(4));
    expect(r.ids).toHaveLength(50);
    expect(shape(r.ids, rockSeedLib.catalog).artists).toBeGreaterThanOrEqual(15);
    expect(r.items.filter((i) => i.detail === 'Shared genre').length).toBeGreaterThan(40);
  });

  test('similar artists and artists played together in history are used when genres do not overlap', () => {
    // Only the seed artist is tagged "Grunge"; everything else uses unrelated genre words.
    const iso = library({ rockGenres: [['Xyzzy'], ['Plugh'], ['Frotz']] });
    const before = radioFromServer({ songId: iso.seed.id }, [], iso.catalog, new Set(), 50, seededRng(5));
    expect(before.ids.every((id) => iso.catalog.get(id)!.artistId === 'nirvana')).toBe(true); // nothing else is known

    const now = 1_800_000_000_000;
    const history: ListenEvent[] = [];
    let at = now - 3 * 86_400_000;
    for (let i = 0; i < 6; i++) {
      for (const t of [iso.byArtist.get('nirvana')![i + 13], iso.byArtist.get('rock7')![i]]) {
        history.push({ trackId: t.id, playedAt: (at += 240_000), completed: true, skipped: false, listenedMs: 200_000, endReason: 'transition' });
      }
    }
    const r = radioFromServer({ songId: iso.seed.id }, [], iso.catalog, new Set(), 50, seededRng(6), {
      history, now, similarArtists: [{ id: 'rock3', name: 'Rock 3' }, { name: 'Rock 11' }, { id: '-1', name: 'Not In Library' }],
    });
    const sh = shape(r.ids, iso.catalog);
    for (const a of ['rock3', 'rock11', 'rock7']) expect(sh.perArtist.get(a) ?? 0).toBeGreaterThan(0);
    expect(r.items.find((i) => iso.catalog.get(i.id)!.artistId === 'rock3')?.detail).toBe('Similar artist');
    expect(r.items.find((i) => iso.catalog.get(i.id)!.artistId === 'rock7')?.detail).toBe('Played together in your history');
    // The related songs lead; only then does the queue fall back to what the caps held back.
    const head = r.ids.slice(0, 12).map((id) => iso.catalog.get(id)!.artistId);
    expect(new Set(head).size).toBeGreaterThanOrEqual(4);
    expect(r.ids.slice(0, 12).filter((id) => seedAlbumIds.has(id) || iso.seedAlbum.some((t) => t.id === id))).toEqual([]);
  });

  test('a seed without tags borrows its artist\'s genres, and an untagged library falls back to era', () => {
    const tagless = { ...lib.seed, id: 'tagless-seed', genres: [] };
    const cat = catalogMap([...lib.tracks, tagless]);
    const r = radioFromServer({ songId: tagless.id }, [], cat, new Set(), 30, seededRng(7));
    expect(r.ids).toHaveLength(30);
    expect(r.ids.every((id) => isRock(cat.get(id)!))).toBe(true);

    const bare = library({ noGenres: true });
    const era = radioFromServer({ songId: bare.seed.id }, [], bare.catalog, new Set(), 40, seededRng(8));
    expect(era.ids).toHaveLength(40);
    expect(shape(era.ids, bare.catalog).artists).toBeGreaterThanOrEqual(10);
    for (const id of era.ids) {
      const t = bare.catalog.get(id)!;
      if (t.artistId !== 'nirvana') expect(Math.abs(t.year - 1991)).toBeLessThanOrEqual(5);
    }
    expect(era.items.some((i) => i.detail === 'Same era')).toBe(true);
  });

  test('offline: only downloaded (READY) songs are candidates, and the queue stays varied', () => {
    const scoped = lib.tracks.map((t) => ({ ...t, accountId: 'A' }));
    const cat = catalogMap(scoped);
    const readyIds = new Set(scoped.filter((_, i) => i % 3 === 0).map((t) => t.id));
    const r = radioFromServer({ songId: lib.seed.id }, [], cat, new Set(), 50, seededRng(9),
      { scope: { accountId: 'A', offline: true, readyIds } });
    expect(r.ids.length).toBe(50);
    expect(r.ids.every((id) => readyIds.has(id))).toBe(true);
    expect(r.ids.filter((id) => seedAlbumIds.has(id))).toEqual([]);
    expect(shape(r.ids, cat).artists).toBeGreaterThanOrEqual(15);
  });

  test('queues vary between runs but always keep the caps', () => {
    const a = radioFromServer({ songId: lib.seed.id }, [], lib.catalog, new Set(), 50, seededRng(10));
    const b = radioFromServer({ songId: lib.seed.id }, [], lib.catalog, new Set(), 50, seededRng(11));
    expect(a.ids).not.toEqual(b.ids);
    const overlap = a.ids.filter((id) => b.ids.includes(id)).length;
    expect(overlap).toBeLessThan(40);
  });

  test('liked and often-completed songs are more likely to be picked', () => {
    const plain = lib.byArtist.get('rock2')![0];
    const liked = lib.byArtist.get('rock8')![0]; // same genre (Grunge) family and similar era
    const cat = catalogMap(lib.tracks.map((t) => (t.id === liked.id ? { ...t, starred: true, rating: 5 } : t)));
    let likedHits = 0;
    let plainHits = 0;
    for (let s = 0; s < 200; s++) {
      const r = radioFromServer({ songId: lib.seed.id }, [], cat, new Set(), 20, seededRng(100 + s));
      if (r.ids.includes(liked.id)) likedHits++;
      if (r.ids.includes(plain.id)) plainHits++;
    }
    expect(likedHits).toBeGreaterThan(plainHits);
  });

  test('a one-album library still plays that album rather than nothing', () => {
    const cat = catalogMap(lib.seedAlbum);
    const r = radioFromServer({ songId: lib.seed.id }, [], cat, new Set(), 50, seededRng(12));
    expect(r.ids.sort()).toEqual(lib.seedAlbum.slice(1).map((t) => t.id).sort());
  });

  test('a seed missing from the catalog uses the supplied seed metadata', () => {
    const outside = { ...lib.seed, id: 'online-only-seed' };
    const r = radioFromServer({ songId: outside.id }, [], lib.catalog, new Set(), 30, seededRng(13), { seedTrack: outside });
    expect(r.ids).toHaveLength(30);
    expect(r.ids.filter((id) => seedAlbumIds.has(id))).toEqual([]);
  });

  test('artist radio keeps more of the artist but still mixes in others; album radio keeps some of the album', () => {
    const artist = radioFromServer({ artistId: 'nirvana' }, [], lib.catalog, new Set(), 50, seededRng(14));
    const nirvana = artist.ids.filter((id) => lib.catalog.get(id)!.artistId === 'nirvana').length;
    expect(nirvana).toBeGreaterThanOrEqual(10);
    expect(nirvana).toBeLessThanOrEqual(20);
    const albumR = radioFromServer({ albumId: lib.seed.albumId }, [], lib.catalog, new Set(), 50, seededRng(15));
    const fromAlbum = albumR.ids.filter((id) => seedAlbumIds.has(id)).length;
    expect(fromAlbum).toBeGreaterThan(0);
    expect(fromAlbum).toBeLessThanOrEqual(5);
    expect(shape(albumR.ids, lib.catalog).artists).toBeGreaterThanOrEqual(10);
  });

  test('caps scale with the queue length', () => {
    expect(radioDiversity({ songId: 's' }, 50)).toEqual({ artistMax: 4, albumMax: 2, seedArtistMax: 4, seedAlbumMax: 0 });
    expect(radioDiversity({ songId: 's' }, 10)).toEqual({ artistMax: 2, albumMax: 1, seedArtistMax: 2, seedAlbumMax: 0 });
  });
});

describe('radio top-k order and shared catalog profiles', () => {
  /** The previous full sort: keys drawn in input order, stable descending sort. */
  const sortedOrder = <T extends { weight: number }>(items: T[], rng: Rng): T[] =>
    items.map((x) => ({ x, k: Math.log(Math.max(rng.next(), 1e-12)) / x.weight })).sort((a, b) => b.k - a.k).map((e) => e.x);

  test('lazy heap order equals the stable full sort, including ties, and draws the same keys', () => {
    for (let k = 0; k < 300; k++) {
      const r = seededRng(k);
      const n = r.int(0, 400);
      // Few distinct weights and (for odd k) a coarse rng force many equal keys.
      const items = Array.from({ length: n }, (_, i) => ({ i, weight: [1, 2, 0.5, 1e-9, 1e6][r.int(0, k % 2 ? 1 : 4)] }));
      const coarse = (seed: number): Rng => {
        const base = seededRng(seed);
        return { ...base, next: () => (k % 2 ? Math.floor(base.next() * 4) / 4 : base.next()) };
      };
      const a = coarse(k), b = coarse(k);
      expect([...weightedOrder(items, a)].map((x) => x.i)).toEqual(sortedOrder(items, b).map((x) => x.i));
      expect(a.next()).toBe(b.next()); // the same number of draws were consumed
    }
  }, 30_000);

  test('repeated radio over one catalog map equals radio over fresh copies', () => {
    const NOW = Date.UTC(2026, 9, 25, 12);
    const NAMES = ['夜に駆ける', '봄날', 'Beyoncé', 'Sigur Rós', ''];
    const lib = syntheticLibrary(2500, { seed: 5 }).map((t, i) =>
      i % 6 ? { ...t, accountId: 'acct', musicFolderId: 1 + (i % 2) }
        : { ...t, artist: NAMES[i % 5], albumArtist: NAMES[i % 5], album: `${NAMES[i % 5]} 1`, accountId: 'acct', musicFolderId: 1 });
    const history = syntheticHistory(lib, 1200, NOW, { seed: 6 });
    const shared = catalogMap(lib);
    for (let k = 0; k < 24; k++) {
      const t = lib[(k * 131) % lib.length];
      const seedRef = [{ songId: t.id }, { artistId: t.artistId }, { albumId: t.albumId }][k % 3];
      const server = lib.slice(k * 10, k * 10 + (k % 4) * 8).map((x) => x.id);
      const queue = new Set(lib.slice(500 + k, 510 + k).map((x) => x.id));
      const opts = {
        history: k % 4 === 3 ? [] : history, now: NOW, variety: (k * 23) % 101, allowLibraryFill: k % 3 === 0, avoidRecent: k % 2 === 0,
        ...(k % 5 === 0 ? { scope: { accountId: 'acct', musicFolderId: 1, offline: false, readyIds: new Set<string>() } } : {}),
        ...(k % 7 === 0 ? { filters: { genre: 'Rock' } } : {}),
      };
      const cap = [10, 50, 120][k % 3];
      const cached = radioFromServer(seedRef, server, shared, queue, cap, seededRng(k), opts);
      const again = radioFromServer(seedRef, server, shared, queue, cap, seededRng(k), opts);
      const fresh = radioFromServer(seedRef, server, catalogMap(lib.map((x) => ({ ...x }))), queue, cap, seededRng(k), { ...opts, history: opts.history.map((e) => ({ ...e })) });
      expect(again).toEqual(cached);
      expect(cached).toEqual(fresh);
    }
  }, 60_000);
});
