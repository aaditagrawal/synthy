import { describe, expect, test } from 'bun:test';

import type { SongInfoRow } from '@/db/types';

import { buildSongInfo, factsFromInfoRow, factsFromSong, mergeFacts } from '../player/songInfo';

const localRow: SongInfoRow = {
  id: 's1',
  title: 'Night Drive',
  album: 'Neon',
  albumId: 'al1',
  artist: 'Aria',
  artistId: 'ar1',
  albumArtist: 'Aria',
  albumArtistId: 'ar1',
  displayArtist: 'Aria',
  track: 3,
  disc: null,
  year: 2021,
  genre: 'Synthwave',
  genres: [],
  duration: 245,
  bitRate: 0,
  suffix: 'flac',
  contentType: 'audio/flac',
  samplingRate: 0,
  bitDepth: 0,
  channelCount: 0,
  size: 0,
  coverArt: 'al-al1',
  starredAt: null,
  userRating: 0,
  playCount: 2,
  playedAt: '2026-10-20T10:00:00Z',
  createdAt: '2026-01-02T00:00:00Z',
  explicit: false,
  replayGain: null,
  bpm: 0,
  musicBrainzId: '',
  artists: [],
  extras: { composer: '', comment: '', contributors: [], moods: [], isrc: [], albumArtists: [] },
};

const labels = (s: ReturnType<typeof buildSongInfo>) => s.flatMap((sec) => sec.rows.map((r) => r.label));

describe('song info facts', () => {
  test('local zeros/empties are treated as not reported', () => {
    const f = factsFromInfoRow(localRow);
    expect(f.bitRate).toBeNull();
    expect(f.size).toBeNull();
    expect(f.musicBrainzId).toBeNull();
    expect(f.genres).toEqual(['Synthwave']);
    const l = labels(buildSongInfo(f));
    expect(l).not.toContain('Bitrate');
    expect(l).not.toContain('Size');
    expect(l).not.toContain('Path');
    expect(l).not.toContain('MusicBrainz ID');
    expect(l).toContain('Play count');
    expect(l).toContain('Format');
  });

  test('server facts fill the gaps and win where supplied', () => {
    const server = factsFromSong({
      id: 's1',
      title: 'Night Drive',
      bitRate: 1011,
      samplingRate: 44100,
      bitDepth: 16,
      size: 31_000_000,
      path: 'Aria/Neon/03 - Night Drive.flac',
      playCount: 5,
      genres: [{ name: 'Synthwave' }, { name: 'Electronic' }],
      isrc: ['USXXX2100001'],
      musicBrainzId: 'b1a2',
      explicitStatus: 'explicit',
    });
    const merged = mergeFacts(factsFromInfoRow(localRow), server)!;
    expect(merged.playCount).toBe(5);
    expect(merged.genres).toEqual(['Synthwave', 'Electronic']);
    expect(merged.album).toBe('Neon');
    const all = buildSongInfo(merged).flatMap((s) => s.rows);
    expect(all.find((r) => r.label === 'Path')?.copyable).toBe(true);
    expect(all.find((r) => r.label === 'Sample rate')).toBeTruthy();
    expect(all.find((r) => r.label === 'ISRC')?.value).toBe('USXXX2100001');
    expect(all.find((r) => r.label === 'Content')?.value).toBe('Explicit');
  });

  test('server omission of playCount means zero plays', () => {
    expect(factsFromSong({ id: 'x', title: 'X' }).playCount).toBe(0);
    expect(factsFromSong({ id: 'x', title: 'X' }).path).toBeNull();
  });
});
