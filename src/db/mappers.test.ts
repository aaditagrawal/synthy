import { describe, expect, test } from 'bun:test';

import type { Album, Artist, Playlist, Song } from '@/api/types';

import {
  formatItemDate,
  mapAlbum,
  mapArtist,
  mapArtistInfo,
  mapPlaylist,
  mapSong,
  mergeGenres,
  normalizeTimestamp,
  rowToAlbum,
  rowToSong,
  type AlbumDbRow,
  type SongDbRow,
} from './mappers';

// Shape observed on ND 0.64.2 (opensubsonic-api.md §4.1).
const ndSong: Song = {
  id: '1mDuzHlLuiRUosPK6rNKqN',
  parent: 'al1',
  isDir: false,
  title: 'Take On Me',
  album: 'Hunting High and Low',
  albumId: 'al1',
  artist: 'a-ha',
  artistId: 'ar1',
  track: 1,
  discNumber: 1,
  year: 1985,
  genre: 'Pop',
  genres: [{ name: 'Pop' }, { name: 'Synth-pop' }, { name: 'pop' }],
  coverArt: 'mf-1mDuzHlLuiRUosPK6rNKqN',
  size: 30_000_000,
  contentType: 'audio/flac',
  suffix: 'flac',
  duration: 225,
  bitRate: 1001,
  bitDepth: 16,
  samplingRate: 44100,
  channelCount: 2,
  playCount: 3,
  played: '2026-10-25T10:44:05.61180503Z',
  created: '2026-10-20T08:00:00Z',
  starred: '2026-10-21T09:30:00.123456Z',
  mediaType: 'song',
  bpm: 0,
  comment: '',
  sortName: 'take on me',
  musicBrainzId: '',
  isrc: ['NOA018500001'],
  artists: [
    { id: 'ar1', name: 'a-ha' },
    { id: 'ar1', name: 'a-ha' },
  ],
  displayArtist: 'a-ha',
  albumArtists: [{ id: 'ar1', name: 'a-ha' }],
  displayAlbumArtist: 'a-ha',
  contributors: [{ role: 'composer', artist: { id: 'ar9', name: 'Magne Furuholmen' } }],
  displayComposer: 'Magne Furuholmen • Paul Waaktaar-Savoy • Morten Harket',
  moods: [],
  replayGain: {},
  explicitStatus: '',
};

describe('normalizeTimestamp', () => {
  test('cuts nanoseconds and normalizes to ISO ms', () => {
    expect(normalizeTimestamp('2026-10-25T10:44:05.61180503Z')).toBe('2026-10-25T10:44:05.611Z');
    expect(normalizeTimestamp('2026-10-25T10:42:48Z')).toBe('2026-10-25T10:42:48.000Z');
    expect(normalizeTimestamp('2026-10-25T10:42:48.5Z')).toBe('2026-10-25T10:42:48.500Z');
  });

  test('converts offsets to UTC', () => {
    expect(normalizeTimestamp('2026-10-25T12:00:00+02:00')).toBe('2026-10-25T10:00:00.000Z');
    expect(normalizeTimestamp('2026-10-25T12:00:00+0200')).toBe('2026-10-25T10:00:00.000Z');
  });

  test('treats Go zero time, garbage and empty as null', () => {
    expect(normalizeTimestamp('0001-01-01T00:00:00Z')).toBeNull();
    expect(normalizeTimestamp('not a date')).toBeNull();
    expect(normalizeTimestamp('')).toBeNull();
    expect(normalizeTimestamp(undefined)).toBeNull();
  });
});

test('mergeGenres dedupes case-insensitively, first spelling wins', () => {
  expect(mergeGenres([{ name: 'Pop' }, { name: 'Synth-pop' }, { name: 'pop' }], 'Pop')).toEqual(['Pop', 'Synth-pop']);
  expect(mergeGenres(undefined, 'Rock')).toEqual(['Rock']);
  expect(mergeGenres([], '')).toEqual([]);
});

test('formatItemDate', () => {
  expect(formatItemDate({ year: 1985 })).toBe('1985');
  expect(formatItemDate({ year: 1985, month: 6 })).toBe('1985-06');
  expect(formatItemDate({ year: 1985, month: 6, day: 3 })).toBe('1985-06-03');
  expect(formatItemDate({})).toBeNull();
  expect(formatItemDate(undefined)).toBeNull();
});

describe('mapSong', () => {
  test('maps an ND song and round-trips to SongRow', () => {
    const m = mapSong(ndSong, 7);
    expect(m).not.toBeNull();
    const r = m!.record;
    expect(r.gen).toBe(7);
    expect(r.starred_at).toBe('2026-10-21T09:30:00.123Z');
    expect(r.played_at).toBe('2026-10-25T10:44:05.611Z');
    expect(r.explicit).toBe(0);
    expect(r.replay_gain_json).toBeNull();
    expect(r.search_name).toBe('take on me');
    expect(r.search_text).toBe('take on me a ha hunting high and low');
    expect(m!.links.artists).toEqual([
      { song_id: ndSong.id, artist_id: 'ar1', role: 'artist' },
      { song_id: ndSong.id, artist_id: 'ar1', role: 'albumartist' },
    ]);
    expect(m!.links.genres.map((g) => g.genre)).toEqual(['Pop', 'Synth-pop']);

    // Simulate the DB row SQLite returns for the selected columns.
    const row = Object.fromEntries(Object.entries(r)) as unknown as SongDbRow;
    const song = rowToSong(row);
    expect(song).toMatchObject({
      id: ndSong.id,
      title: 'Take On Me',
      albumId: 'al1',
      displayArtist: 'a-ha',
      albumArtist: 'a-ha',
      track: 1,
      disc: 1,
      year: 1985,
      genre: 'Pop',
      genres: ['Pop', 'Synth-pop'],
      duration: 225,
      bitRate: 1001,
      samplingRate: 44100,
      playCount: 3,
      explicit: false,
      replayGain: null,
      artists: [{ id: 'ar1', name: 'a-ha' }],
    });
  });

  test('missing track/disc/year stay null (never defaulted)', () => {
    const m = mapSong({ id: 's2', title: 'Untitled' }, 1)!;
    expect(m.record.track).toBeNull();
    expect(m.record.disc).toBeNull();
    expect(m.record.year).toBeNull();
    expect(m.record.created_at).toBe('');
    expect(m.record.genres_json).toBe('[]');
    expect(m.record.artists_json).toBe('[]');
  });

  test('explicit and replay gain', () => {
    const m = mapSong({ ...ndSong, explicitStatus: 'explicit', replayGain: { trackGain: -6.5, trackPeak: 0.98 } }, 1)!;
    expect(m.record.explicit).toBe(1);
    expect(JSON.parse(m.record.replay_gain_json as string)).toEqual({ trackGain: -6.5, trackPeak: 0.98 });
  });

  test('skips directories, non-songs and missing ids', () => {
    expect(mapSong({ ...ndSong, isDir: true }, 1)).toBeNull();
    expect(mapSong({ ...ndSong, mediaType: 'podcast' }, 1)).toBeNull();
    expect(mapSong({ ...ndSong, id: '' }, 1)).toBeNull();
  });

  test('falls back to artistId when artists[] is empty', () => {
    const m = mapSong({ id: 's3', title: 'x', artist: 'Solo', artistId: 'arX', artists: [] }, 1)!;
    expect(JSON.parse(m.record.artists_json as string)).toEqual([{ id: 'arX', name: 'Solo' }]);
    expect(m.links.artists).toEqual([{ song_id: 's3', artist_id: 'arX', role: 'artist' }]);
  });
});

describe('mapAlbum', () => {
  const album: Album = {
    id: 'al1',
    name: 'Hunting High and Low',
    artist: 'a-ha',
    artistId: 'ar1',
    coverArt: 'al-al1_3ac2',
    songCount: 10,
    duration: 2280,
    created: '2026-10-20T08:00:00Z',
    year: 1985,
    genre: 'Pop',
    userRating: 0,
    genres: [{ name: 'Pop' }],
    isCompilation: false,
    sortName: 'hunting high and low',
    discTitles: [
      { disc: 2, title: '' },
      { disc: 1, title: 'Original' },
    ],
    originalReleaseDate: { year: 1985, month: 6, day: 1 },
    releaseDate: {},
    releaseTypes: ['album'],
    recordLabels: [{ name: 'Warner' }],
    artists: [{ id: 'ar1', name: 'a-ha' }],
    displayArtist: 'a-ha',
    explicitStatus: 'explicit',
    version: 'Deluxe',
  };

  test('maps disc titles by disc number, dates and flags', () => {
    const m = mapAlbum(album, 3)!;
    const row = rowToAlbum({ ...(m.record as unknown as AlbumDbRow), detail_synced_at: null });
    expect(row.discTitles).toEqual([
      { disc: 1, title: 'Original' },
      { disc: 2, title: '' },
    ]);
    expect(row.originalReleaseDate).toBe('1985-06-01');
    expect(row.releaseDate).toBeNull();
    expect(row.recordLabels).toEqual(['Warner']);
    expect(row.releaseTypes).toEqual(['album']);
    expect(row.explicit).toBe(true);
    expect(row.version).toBe('Deluxe');
    expect(row.isCompilation).toBe(false);
    expect(m.links.artists).toEqual([{ album_id: 'al1', artist_id: 'ar1' }]);
  });
});

test('mapArtist skips not-present similar artists', () => {
  const a: Artist = { id: '-1', name: 'Missing' };
  expect(mapArtist(a, 1, false)).toBeNull();
  const r = mapArtist({ id: 'ar1', name: 'The Cure', albumCount: 3, roles: ['albumartist', 'artist'] }, 1, true)!;
  expect(r.sort_name).toBe('cure');
  expect(r.is_album_artist).toBe(1);
  expect(JSON.parse(r.roles_json as string)).toEqual(['albumartist', 'artist']);
});

test('mapPlaylist readonly is conservative', () => {
  const base: Playlist = { id: 'p1', name: 'Mix', songCount: 1, duration: 10, created: '2026-01-01T00:00:00Z', changed: '2026-01-02T00:00:00Z' };
  expect(mapPlaylist(base, 1)!.readonly).toBe(0);
  expect(mapPlaylist({ ...base, readonly: false }, 1)!.readonly).toBe(0);
  expect(mapPlaylist({ ...base, readonly: true }, 1)!.readonly).toBe(1);
  expect(mapPlaylist({ ...base, public: true }, 1)!.is_public).toBe(1);
});

test('mapArtistInfo marks similar artists outside the library', () => {
  const info = mapArtistInfo(
    'ar1',
    {
      biography: ' Norwegian band. ',
      similarArtist: [
        { id: 'ar2', name: 'Alphaville', albumCount: 0 },
        { id: '-1', name: 'Not Here' },
      ],
    },
    123,
  );
  expect(info.biography).toBe('Norwegian band.');
  expect(info.similar.map((s) => [s.name, s.inLibrary])).toEqual([
    ['Alphaville', true],
    ['Not Here', false],
  ]);
});
