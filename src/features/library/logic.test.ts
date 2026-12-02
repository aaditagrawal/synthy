import { describe, expect, test } from 'bun:test';

import { hasMorePages, parseBrowseKind } from './browse';
import { dayLabel, groupByDay } from './history';
import {
  artistSortName,
  buildAlphaSections,
  effectiveSort,
  indexLetter,
  letterAtOffset,
  nextSort,
  albumRepoSort,
  artistRepoSort,
  compareText,
  parseCountText,
  playlistRepoSort,
  songRepoSort,
  sortLabel,
} from './logic';

describe('sort cycling', () => {
  test('cycles through the chip options and wraps', () => {
    expect(nextSort('recent', 'songs')).toBe('title');
    expect(nextSort('rating', 'songs')).toBe('recent');
    expect(nextSort('title', 'playlists')).toBe('recent');
    expect(nextSort('artist', 'artists')).toBe('recent');
    expect(nextSort('title', 'artists', 'library')).toBe('rating');
    expect(effectiveSort('recent', 'artists', 'library')).toBe('title');
  });
  test('effectiveSort coerces unsupported sorts', () => {
    expect(effectiveSort('mostPlayed', 'playlists')).toBe('recent');
    expect(effectiveSort('title', 'artists')).toBe('title');
  });
  test('labels', () => {
    expect(sortLabel('recent')).toBe('Recently added');
    expect(sortLabel('mostPlayed')).toBe('Most played');
  });
});

describe('repo sorts', () => {
  test('recent depends on the view', () => {
    expect(songRepoSort('recent', 'favorites')).toBe('starred');
    expect(songRepoSort('recent', 'library')).toBe('added');
    expect(songRepoSort('mostPlayed', 'downloaded')).toBe('playCount');
    expect(albumRepoSort('title', 'library')).toBe('name');
    expect(artistRepoSort('recent', 'favorites')).toBe('starred');
    expect(artistRepoSort('recent', 'library')).toBe('name');
    expect(playlistRepoSort('recent')).toBe('changed');
  });
  test('compareText puts blanks last and is numeric/diacritic aware', () => {
    expect(['Track 10', 'track 2', '', 'Éclair', 'apple'].sort(compareText)).toEqual(['apple', 'Éclair', 'track 2', 'Track 10', '']);
  });
});

describe('alphabetical index', () => {
  test('article stripping and letters', () => {
    expect(artistSortName('The Neighbourhood')).toBe('Neighbourhood');
    expect(artistSortName('The')).toBe('The');
    expect(indexLetter('Éric Serra')).toBe('E');
    expect(indexLetter('2Pac')).toBe('#');
    expect(indexLetter('ØRGANIC')).toBe('#');
  });

  test('sections are ordered A–Z with # last and indices point at headers', () => {
    const rows = [
      { id: '1', name: 'Zara' },
      { id: '2', name: '50 Cent' },
      { id: '3', name: 'ABBA' },
      { id: '4', name: 'The Alan Parsons Project' },
    ];
    const { items, letters } = buildAlphaSections(rows);
    expect(letters.map((l) => l.letter)).toEqual(['A', 'Z', '#']);
    for (const l of letters) expect(items[l.index]).toEqual({ type: 'section', key: `section:${l.letter}`, letter: l.letter });
    const aItems = items.slice(1, 3).map((i) => (i.type === 'item' ? i.item.id : ''));
    expect(aItems).toEqual(['3', '4']);
  });

  test('letterAtOffset clamps to the rail', () => {
    const letters = [
      { letter: 'A', index: 0 },
      { letter: 'B', index: 5 },
    ];
    expect(letterAtOffset(letters, -10, 100)?.letter).toBe('A');
    expect(letterAtOffset(letters, 75, 100)?.letter).toBe('B');
    expect(letterAtOffset(letters, 500, 100)?.letter).toBe('B');
    expect(letterAtOffset([], 1, 100)).toBeNull();
  });
});

describe('history grouping', () => {
  const now = new Date(2026, 9, 25, 15, 0).getTime();
  test('labels', () => {
    expect(dayLabel(new Date(2026, 9, 25, 1).getTime(), now)).toBe('Today');
    expect(dayLabel(new Date(2026, 9, 24, 23).getTime(), now)).toBe('Yesterday');
    expect(dayLabel(new Date(2026, 9, 21, 12).getTime(), now)).toBe('Wednesday');
    expect(dayLabel(new Date(2026, 8, 5, 12).getTime(), now)).toBe('Sat, Sep 5');
    expect(dayLabel(new Date(2025, 8, 5, 12).getTime(), now)).toBe('Fri, Sep 5, 2025');
  });
  test('groups consecutive entries by local day', () => {
    const entries = [
      { id: 'a', at: new Date(2026, 9, 25, 14).getTime() },
      { id: 'b', at: new Date(2026, 9, 25, 9).getTime() },
      { id: 'c', at: new Date(2026, 9, 24, 22).toISOString() },
      { id: 'd', at: 'garbage' },
    ];
    const items = groupByDay(entries, (e) => e.at, (e) => e.id, now);
    expect(items.map((i) => (i.type === 'day' ? `${i.label}:${i.count}` : i.key))).toEqual(['Today:2', 'a', 'b', 'Yesterday:1', 'c']);
  });
});

describe('browse', () => {
  test('parseBrowseKind', () => {
    expect(parseBrowseKind('newest')).toBe('newest');
    expect(parseBrowseKind(['playlists'])).toBe('playlists');
    expect(parseBrowseKind('nope')).toBeNull();
    expect(parseBrowseKind(undefined)).toBeNull();
  });
  test('hasMorePages', () => {
    expect(hasMorePages(60, 60)).toBe(true);
    expect(hasMorePages(10, 60)).toBe(false);
  });
});

describe('parseCountText', () => {
  test('reads bare counts with grouping separators', () => {
    expect(parseCountText('342')).toBe(342);
    expect(parseCountText('1,204')).toBe(1204);
    expect(parseCountText('1.204')).toBe(1204);
    expect(parseCountText(' 12345 ')).toBe(12345);
    expect(parseCountText('0')).toBe(0);
  });
  test('rejects worded or empty labels', () => {
    expect(parseCountText('')).toBeNull();
    expect(parseCountText('12 songs')).toBeNull();
    expect(parseCountText('1,2')).toBeNull();
    expect(parseCountText('-3')).toBeNull();
  });
});
