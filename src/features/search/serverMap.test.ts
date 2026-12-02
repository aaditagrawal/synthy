import { describe, expect, test } from 'bun:test';

import { bucketsFromSearch3, playlistFromApi, songFromApi } from './serverMap';

describe('serverMap', () => {
  test('maps songs and drops directories', () => {
    const r = bucketsFromSearch3({
      song: [
        { id: 's1', title: 'Starboy', artist: 'The Weeknd', artistId: 'ar1', album: 'Starboy', albumId: 'al1', duration: 230, explicitStatus: 'explicit' },
        { id: 'd1', title: 'Folder', isDir: true },
      ],
      album: [{ id: 'al1', name: 'Starboy', songCount: 18, duration: 4080, created: '2026-01-01T00:00:00Z', artist: 'The Weeknd' }],
      artist: [{ id: 'ar1', name: 'The Weeknd', albumCount: 4 }],
    });
    expect(r.songs.map((s) => s.id)).toEqual(['s1']);
    expect(r.songs[0]).toMatchObject({ title: 'Starboy', displayArtist: 'The Weeknd', explicit: true, duration: 230, disc: null });
    expect(r.albums[0]).toMatchObject({ id: 'al1', songCount: 18, detailSyncedAt: null });
    expect(r.artists[0]).toMatchObject({ id: 'ar1', isAlbumArtist: true });
    expect(r.playlists).toEqual([]);
  });

  test('playlist and empty song', () => {
    expect(playlistFromApi({ id: 'p', name: 'Mix', songCount: 1, duration: 5, created: '', changed: '', readonly: false })).toMatchObject({
      id: 'p',
      readonly: false,
      entriesSyncedAt: null,
    });
    expect(songFromApi({ id: '', title: '' })).toBeNull();
  });
});
