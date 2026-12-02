import { describe, expect, test } from 'bun:test';

import {
  duplicateMessage,
  exceedsPlaylistLimit,
  findDuplicates,
  parseSongIds,
  pickablePlaylists,
  pickerTitle,
  playlistNameError,
  songCountLabel,
} from './picker';

describe('parseSongIds', () => {
  test('splits, trims and drops empties; keeps order and duplicates', () => {
    expect(parseSongIds('a, b,,c,a ')).toEqual(['a', 'b', 'c', 'a']);
  });
  test('accepts arrays and missing values', () => {
    expect(parseSongIds(['a,b', 'c'])).toEqual(['a', 'b', 'c']);
    expect(parseSongIds(undefined)).toEqual([]);
    expect(parseSongIds('')).toEqual([]);
  });
});

describe('pickablePlaylists', () => {
  const rows = [
    { id: '1', name: 'Mine old', owner: 'me', readonly: false, songCount: 3, changedAt: '2026-01-01T00:00:00Z' },
    { id: '2', name: 'Theirs', owner: 'bob', readonly: false, songCount: 3, changedAt: '2026-09-01T00:00:00Z' },
    { id: '3', name: 'Smart', owner: 'me', readonly: true, songCount: 9, changedAt: '2026-09-01T00:00:00Z' },
    { id: '4', name: 'Mine new', owner: 'me', readonly: false, songCount: 0, changedAt: '2026-10-01T00:00:00Z' },
    { id: '5', name: 'No owner', owner: '', readonly: false, songCount: 1, changedAt: '2026-10-02T00:00:00Z' },
    { id: '6', name: 'A same time', owner: 'me', readonly: false, songCount: 1, changedAt: '2026-01-01T00:00:00Z' },
    { id: '7', name: 'Rules', owner: 'me', readonly: false, songCount: 4, changedAt: '2026-10-03T00:00:00Z', validUntil: '2026-10-04T00:00:00Z' },
  ];
  test('only owned, writable playlists, newest change first then name', () => {
    expect(pickablePlaylists(rows, 'me').map((p) => p.id)).toEqual(['4', '6', '1']);
  });
  test('no username → nothing editable', () => {
    expect(pickablePlaylists(rows, null)).toEqual([]);
  });
  test('does not mutate the input', () => {
    const copy = rows.map((r) => r.id);
    pickablePlaylists(rows, 'me');
    expect(rows.map((r) => r.id)).toEqual(copy);
  });
});

describe('duplicates', () => {
  test('reports distinct duplicates and keeps fresh multiplicity', () => {
    const r = findDuplicates(['a', 'b'], ['a', 'c', 'a', 'c']);
    expect(r.duplicates).toEqual(['a']);
    expect(r.fresh).toEqual(['c', 'c']);
  });
  test('messages', () => {
    expect(duplicateMessage({ duplicates: [], fresh: ['x'] }, 1, 'P')).toBeNull();
    expect(duplicateMessage({ duplicates: ['x'], fresh: [] }, 1, 'P')).toBe('This song is already in “P”.');
    expect(duplicateMessage({ duplicates: ['x', 'y'], fresh: [] }, 2, 'P')).toBe('All 2 songs are already in “P”.');
    expect(duplicateMessage({ duplicates: ['x'], fresh: ['z'] }, 2, 'P')).toBe('1 song is already in “P”.');
    expect(duplicateMessage({ duplicates: ['x', 'y'], fresh: ['z'] }, 3, 'P')).toBe('2 songs are already in “P”.');
  });
});

describe('names, limits, labels', () => {
  test('name validation', () => {
    expect(playlistNameError('   ')).toBe('Enter a playlist name.');
    expect(playlistNameError(' Road trip ')).toBeNull();
    expect(playlistNameError('x'.repeat(201))).not.toBeNull();
  });
  test('limit', () => {
    expect(exceedsPlaylistLimit(1999, 1)).toBe(false);
    expect(exceedsPlaylistLimit(1999, 2)).toBe(true);
  });
  test('labels', () => {
    expect(songCountLabel(0)).toBe('No songs');
    expect(songCountLabel(1)).toBe('1 song');
    expect(songCountLabel(1200)).toBe('1,200 songs');
    expect(pickerTitle(1)).toBe('Add to playlist');
    expect(pickerTitle(12)).toBe('Add 12 songs to playlist');
  });
});
