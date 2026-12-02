import { describe, expect, test } from 'bun:test';

import { apiSongToMixTrack, catalogMap, parseTimestamp, songRowToMixTrack, songRowsToMixTracks } from './adapters';
import { profileOf } from './profile';
import { discoverShelves, relativeTime } from './shelves';
import { DAY, SOURCE_DOWNLOADED, SOURCE_SERVER, type ListenEvent, type MixTrack } from './types';

describe('adapters', () => {
  test('SongRow → MixTrack', () => {
    const t = songRowToMixTrack(
      {
        id: 's1', title: 'Paranoid Android', artist: 'Radiohead', artistId: 'ar1', albumArtist: 'Radiohead', album: 'OK Computer', albumId: 'al1',
        year: 1997, genre: 'Alternative', genres: [], duration: 383, starredAt: '2026-01-02T03:04:05Z', userRating: 4, playCount: 12,
        playedAt: '2026-10-01T10:00:00.000Z', explicit: false, artists: [{ name: 'Radiohead' }],
      },
      { downloaded: true, releaseTypes: ['Album'] },
    );
    expect(t).toMatchObject({
      id: 's1', year: 1997, genres: ['Alternative'], duration: 383, starred: true, rating: 4, playCount: 12,
      playedAt: Date.parse('2026-10-01T10:00:00.000Z'), sources: [SOURCE_SERVER, SOURCE_DOWNLOADED], artistNames: ['Radiohead'], releaseTypes: ['Album'],
    });
  });

  test('missing values become honest defaults', () => {
    const t = songRowToMixTrack({ id: 'x', title: 'X', year: null, duration: null, starredAt: null, playedAt: null, genres: null });
    expect(t).toMatchObject({ artist: '', album: '', year: 0, duration: 0, starred: false, playedAt: null, genres: [], sources: [SOURCE_SERVER] });
    expect(t.artistNames).toBeUndefined();
  });

  test('batch with download lookup', () => {
    const ts = songRowsToMixTracks([{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }], (id) => id === 'b');
    expect(ts.map((t) => t.sources)).toEqual([[SOURCE_SERVER], [SOURCE_SERVER, SOURCE_DOWNLOADED]]);
  });

  test('API Song → MixTrack', () => {
    const t = apiSongToMixTrack({
      id: 's', title: 'T', artist: 'A feat. B', artists: [{ name: 'A' }, { name: 'B' }], albumArtists: [{ name: 'A' }], genres: [{ name: 'Pop' }],
      starred: '2026-01-01T00:00:00Z', explicitStatus: 'explicit',
    });
    expect(t).toMatchObject({ albumArtist: 'A', genres: ['Pop'], starred: true, explicit: true, artistNames: ['A', 'B'] });
    // Spacing key is the primary artist, not the composite display string.
    expect(profileOf(t).artist).toBe('a');
    expect([...profileOf(t).artists].sort()).toEqual(['a', 'a feat b', 'b']);
  });

  test('parseTimestamp', () => {
    expect(parseTimestamp('2026-10-25T00:00:00Z')).toBe(Date.UTC(2026, 9, 25));
    expect(parseTimestamp('garbage')).toBeNull();
    expect(parseTimestamp('')).toBeNull();
    expect(parseTimestamp(null)).toBeNull();
    expect(parseTimestamp(1234)).toBe(1234);
  });

  test('catalogMap keeps the first occurrence', () => {
    const a = songRowToMixTrack({ id: 'a', title: 'first' });
    const b = songRowToMixTrack({ id: 'a', title: 'second' });
    expect(catalogMap([a, b]).get('a')!.title).toBe('first');
  });
});

describe('discoverShelves', () => {
  const NOW = Date.UTC(2026, 9, 25, 12);
  const mk = (id: string, albumId: string, over: Partial<MixTrack> = {}): MixTrack => ({
    id, title: id, artist: 'A', albumArtist: 'A', album: albumId, albumId, artistId: 'a', year: 2000, genres: ['Rock'], duration: 200,
    starred: false, playCount: 0, playedAt: null, rating: 0, explicit: false, ...over,
  });
  const tracks = [mk('1', 'A1'), mk('2', 'A1'), mk('3', 'A2', { starred: true }), mk('4', 'A3', { genres: ['Jazz'] }), mk('5', 'A4')];
  const ev = (trackId: string, ago: number, completed = true): ListenEvent => ({ trackId, playedAt: NOW - ago, completed, skipped: false, listenedMs: completed ? 200_000 : 5_000, endReason: 'ended' });

  test('recent, rotation, not lately, unplayed and hero', () => {
    const h = [ev('1', DAY), ev('2', 2 * DAY), ev('3', 40 * DAY), ev('3', 45 * DAY), ev('4', 3 * DAY, false)];
    const s = discoverShelves(tracks, h, NOW);
    expect(s.recent).toEqual(['A1', 'A3', 'A2']);
    expect(s.rotation).toEqual(['A1']);
    expect(s.notLately).toEqual(['A2']);
    expect(s.unplayed.sort()).toEqual(['A3', 'A4']);
    expect(s.hero).toEqual({ albumId: 'A2', reason: '2 plays · Last played 1 month ago' });
    expect(s.unplayedTitle).toBe('Unplayed');
    expect(s.favorites).toEqual(['3']);
    expect(s.genres[0]).toEqual({ genre: 'Rock', albumIds: ['A1', 'A2', 'A4'] });
  });

  test('no history → explore your albums, hero not played yet', () => {
    const s = discoverShelves(tracks, [], NOW);
    expect(s.unplayedTitle).toBe('Explore your albums');
    expect(s.hero?.reason).toBe('Not played yet');
    expect(s.unplayed).toHaveLength(4);
    expect(discoverShelves(tracks, [], NOW + 1000).unplayed).toEqual(s.unplayed); // stable within the day
  });

  test('relativeTime', () => {
    expect(relativeTime(null, NOW)).toBe('never');
    expect(relativeTime(NOW - 30_000, NOW)).toBe('just now');
    expect(relativeTime(NOW - DAY, NOW)).toBe('yesterday');
    expect(relativeTime(NOW - 3 * DAY, NOW)).toBe('3 days ago');
    expect(relativeTime(NOW - 400 * DAY, NOW)).toBe('1 year ago');
  });
});
