// Test-only in-memory Navidrome: generates a deterministic library in ND 0.64.2 JSON shapes and
// implements the SyncClient surface with offset paging, so the sync engine can be exercised offline.
import type { Album, Artist, ArtistsResponse, Genre, Playlist, ScanStatus, Song, Starred2 } from '@/api/types';
import { SubsonicError } from '@/api/errors';

import type { SyncClient } from '../syncEngine';

export interface FakeLibrary {
  songs: Song[];
  albums: Album[];
  artists: Artist[];
  playlists: (Playlist & { entry: Song[] })[];
  genres: Genre[];
  scan: ScanStatus;
}

const GENRES = ['Rock', 'Pop', 'Jazz', 'Electronic'];

/** `albumCount` albums × `perAlbum` songs; every 3rd song has a featured track artist. */
export function makeLibrary(albumCount = 6, perAlbum = 5): FakeLibrary {
  const songs: Song[] = [];
  const albums: Album[] = [];
  const artists = new Map<string, Artist>();
  for (let a = 0; a < albumCount; a++) {
    const artistId = `ar${a % 3}`;
    const artistName = ['The Cure', 'Beyoncé', 'Massive Attack'][a % 3];
    artists.set(artistId, { id: artistId, name: artistName, albumCount: 0, coverArt: `ar-${artistId}_00`, roles: ['albumartist', 'artist'] });
    const albumId = `al${a}`;
    const genre = GENRES[a % GENRES.length];
    const albumSongs: Song[] = [];
    for (let t = 0; t < perAlbum; t++) {
      const n = a * perAlbum + t;
      const featured = n % 3 === 0 ? { id: `feat${n % 2}`, name: `Guest ${n % 2}` } : null;
      if (featured) artists.set(featured.id, { id: featured.id, name: featured.name, albumCount: 0, roles: ['artist'] });
      const trackArtists = featured ? [{ id: artistId, name: artistName }, featured] : [{ id: artistId, name: artistName }];
      albumSongs.push({
        id: `s${n}`,
        parent: albumId,
        isDir: false,
        title: t === 0 ? `Love Song ${a}` : `Track ${t + 1} of ${albumId}`,
        album: `Album ${a}`,
        albumId,
        artist: trackArtists.map((x) => x.name).join(' • '),
        artistId,
        // Disc 2 for the last track of every other album to exercise disc ordering.
        track: t === perAlbum - 1 && a % 2 === 1 ? 1 : t + 1,
        discNumber: t === perAlbum - 1 && a % 2 === 1 ? 2 : 1,
        year: 1990 + a,
        genre,
        genres: [{ name: genre }],
        coverArt: `mf-s${n}`,
        size: 1_000_000 + n,
        contentType: 'audio/flac',
        suffix: 'flac',
        duration: 180 + t,
        bitRate: 900,
        bitDepth: 16,
        samplingRate: 44100,
        channelCount: 2,
        created: new Date(Date.UTC(2026, 0, 1 + a, 0, t)).toISOString(),
        playCount: n % 4,
        ...(n % 4 > 0 ? { played: new Date(Date.UTC(2026, 9, 1 + (n % 20))).toISOString() } : {}),
        ...(n % 5 === 0 ? { starred: new Date(Date.UTC(2026, 8, 1 + (n % 20))).toISOString() } : {}),
        mediaType: 'song',
        type: 'music',
        artists: trackArtists,
        displayArtist: trackArtists.map((x) => x.name).join(' • '),
        albumArtists: [{ id: artistId, name: artistName }],
        displayAlbumArtist: artistName,
        explicitStatus: n % 7 === 0 ? 'explicit' : '',
        replayGain: {},
        isrc: [],
        moods: [],
        contributors: [],
      });
    }
    songs.push(...albumSongs);
    const plays = albumSongs.reduce((s, x) => s + (x.playCount ?? 0), 0);
    albums.push({
      id: albumId,
      name: `Album ${a}`,
      artist: artistName,
      artistId,
      coverArt: `al-${albumId}_abcd`,
      songCount: albumSongs.length,
      duration: albumSongs.reduce((s, x) => s + (x.duration ?? 0), 0),
      playCount: plays,
      ...(plays > 0 ? { played: new Date(Date.UTC(2026, 9, 1 + a)).toISOString() } : {}),
      created: new Date(Date.UTC(2026, 0, 1 + a)).toISOString(),
      year: 1990 + a,
      genre,
      genres: [{ name: genre }],
      userRating: 0,
      isCompilation: false,
      discTitles: a % 2 === 1 ? [{ disc: 1, title: '' }, { disc: 2, title: 'Bonus' }] : [],
      releaseDate: {},
      originalReleaseDate: { year: 1990 + a },
      releaseTypes: ['album'],
      recordLabels: [],
      artists: [{ id: artistId, name: artistName }],
      displayArtist: artistName,
      explicitStatus: '',
      version: '',
      ...(a === 0 ? { starred: '2026-09-15T00:00:00Z' } : {}),
    });
  }
  for (const al of albums) {
    const ar = artists.get(al.artistId!)!;
    ar.albumCount = (ar.albumCount ?? 0) + 1;
  }
  const byId = new Map(songs.map((s) => [s.id, s]));
  const pick = (ids: string[]) => ids.map((id) => byId.get(id)!).filter(Boolean);
  const pl = (id: string, name: string, ids: string[], changed: string, extra: Partial<Playlist> = {}) => {
    const entry = pick(ids);
    return {
      id,
      name,
      owner: 'tester',
      songCount: entry.length,
      duration: entry.reduce((s, x) => s + (x.duration ?? 0), 0),
      created: '2026-01-01T00:00:00Z',
      changed,
      coverArt: `pl-${id}_ff`,
      readonly: false,
      entry,
      ...extra,
    };
  };
  const playlists = [
    pl('p1', 'Road Trip', ['s1', 's2', 's1', 's7'], '2026-10-01T00:00:00Z'),
    pl('p2', 'Chill', ['s3', 's4'], '2026-10-02T00:00:00Z', { readonly: true, comment: "Auto-imported from 'chill.m3u'" }),
  ];
  const genres: Genre[] = GENRES.map((g) => ({
    value: g,
    songCount: songs.filter((s) => s.genre === g).length,
    albumCount: albums.filter((x) => x.genre === g).length,
  })).filter((g) => g.songCount > 0);
  return {
    songs,
    albums,
    artists: [...artists.values()],
    playlists,
    genres,
    scan: { scanning: false, count: songs.length, folderCount: 1, lastScan: '2026-10-25T10:00:00.123456789Z', scanType: 'quick' },
  };
}

export interface FakeServerControls {
  lib: FakeLibrary;
  calls: Record<string, number>;
  /** Throw this from the named method (once per call while set). */
  failOn: Partial<Record<keyof SyncClient, Error>>;
  /** Ignore offsets (simulates a server that repeats page 0). */
  ignoreOffsets: boolean;
  /** Cap page size below what was requested. */
  maxPage: number;
}

function notFound(method: string): SubsonicError {
  return new SubsonicError('Not found', { kind: 'notFound', code: 70, method });
}

export function fakeClient(lib: FakeLibrary): { client: SyncClient; controls: FakeServerControls } {
  const controls: FakeServerControls = { lib, calls: {}, failOn: {}, ignoreOffsets: false, maxPage: 10_000 };
  const hit = (m: keyof SyncClient) => {
    controls.calls[m] = (controls.calls[m] ?? 0) + 1;
    const err = controls.failOn[m];
    if (err) throw err;
  };
  const slice = <T>(items: T[], offset = 0, count = 20): T[] => {
    if (count <= 0) return [];
    const o = controls.ignoreOffsets ? 0 : offset;
    return items.slice(o, o + Math.min(count, controls.maxPage));
  };
  const starredOf = (): Starred2 => ({
    song: lib.songs.filter((s) => s.starred),
    album: lib.albums.filter((a) => a.starred),
    artist: lib.artists.filter((a) => a.starred),
  });
  const albumArtistIds = () => new Set(lib.albums.map((a) => a.artistId));
  const client: SyncClient = {
    async getScanStatus() {
      hit('getScanStatus');
      return { ...lib.scan };
    },
    async search3(_query, opts = {}) {
      hit('search3');
      return {
        song: slice(lib.songs, opts.songOffset, opts.songCount ?? 20),
        album: slice(lib.albums, opts.albumOffset, opts.albumCount ?? 20),
        artist: slice(lib.artists, opts.artistOffset, opts.artistCount ?? 20),
      };
    },
    async getArtists() {
      hit('getArtists');
      const ids = albumArtistIds();
      const res: ArtistsResponse & { index: { name: string; artist: Artist[] }[] } = {
        index: [{ name: '#', artist: lib.artists.filter((a) => ids.has(a.id)) }],
        lastModified: 0,
        ignoredArticles: 'The',
      };
      return res;
    },
    async getPlaylists() {
      hit('getPlaylists');
      return lib.playlists.map(({ entry: _entry, ...p }) => ({ ...p }));
    },
    async getPlaylist(id) {
      hit('getPlaylist');
      const p = lib.playlists.find((x) => x.id === id);
      if (!p) throw notFound('getPlaylist');
      return { ...p, entry: [...p.entry] };
    },
    async getStarred2() {
      hit('getStarred2');
      return starredOf();
    },
    async getGenres() {
      hit('getGenres');
      return [...lib.genres];
    },
    async getAlbumList2(type, opts = {}) {
      hit('getAlbumList2');
      const size = opts.size ?? 10;
      if (type === 'recent') return lib.albums.filter((a) => a.played).sort((x, y) => (y.played! < x.played! ? -1 : 1)).slice(0, size);
      if (type === 'frequent') return lib.albums.filter((a) => (a.playCount ?? 0) > 0).sort((x, y) => (y.playCount ?? 0) - (x.playCount ?? 0)).slice(0, size);
      return lib.albums.slice(0, size);
    },
    async getAlbum(id) {
      hit('getAlbum');
      const a = lib.albums.find((x) => x.id === id);
      if (!a) throw notFound('getAlbum');
      return { ...a, song: lib.songs.filter((s) => s.albumId === id) };
    },
    async getArtist(id) {
      hit('getArtist');
      const a = lib.artists.find((x) => x.id === id);
      if (!a) throw notFound('getArtist');
      return { ...a, album: lib.albums.filter((x) => x.artistId === id) };
    },
    async getArtistInfo2(id) {
      hit('getArtistInfo2');
      return {
        biography: `Bio of ${id}`,
        largeImageUrl: `http://example.invalid/share/img/x?size=600`,
        similarArtist: lib.artists.filter((a) => a.id !== id).slice(0, 2),
      };
    },
    async getAlbumInfo2(id) {
      hit('getAlbumInfo2');
      return { notes: `Notes for ${id}` };
    },
  };
  return { client, controls };
}
