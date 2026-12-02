import { describe, expect, test } from 'bun:test';

import { dayIndex, escapeLike, fnv1a, normalizeText, queryTokens, searchHaystack, seededOrder, sortKey } from './text';

describe('normalizeText', () => {
  test('lowercases and strips diacritics', () => {
    expect(normalizeText('Beyoncé')).toBe('beyonce');
    expect(normalizeText('Sigur Rós — Ágætis byrjun')).toBe('sigur ros agaetis byrjun');
    expect(normalizeText('Motörhead')).toBe('motorhead');
    expect(normalizeText('Straße')).toBe('strasse');
    expect(normalizeText('Łódź')).toBe('lodz');
  });

  test('drops apostrophes and folds punctuation to single spaces', () => {
    expect(normalizeText("Don't Stop Me Now")).toBe('dont stop me now');
    expect(normalizeText('Don’t')).toBe('dont');
    expect(normalizeText('AC/DC')).toBe('ac dc');
    expect(normalizeText('  Hello,   World!!  ')).toBe('hello world');
    expect(normalizeText('Magne Furuholmen • Paul Waaktaar-Savoy')).toBe('magne furuholmen paul waaktaar savoy');
  });

  test('keeps CJK and digits', () => {
    expect(normalizeText('坂本龍一「戦場のメリークリスマス」')).toBe('坂本龍一 戦場のメリークリスマス');
    expect(normalizeText('1999 (Remastered)')).toBe('1999 remastered');
    expect(normalizeText('Ⅳ')).toBe('iv');
  });

  test('handles empty input', () => {
    expect(normalizeText('')).toBe('');
    expect(normalizeText(null)).toBe('');
    expect(normalizeText(undefined)).toBe('');
    expect(normalizeText('!!!')).toBe('');
  });
});

describe('sortKey', () => {
  test('drops leading articles', () => {
    expect(sortKey('The Beatles')).toBe('beatles');
    expect(sortKey('A Tribe Called Quest')).toBe('tribe called quest');
    expect(sortKey('Los Lobos')).toBe('lobos');
  });

  test('keeps a lone article and words that merely start like one', () => {
    expect(sortKey('The')).toBe('the');
    expect(sortKey('Theory of a Deadman')).toBe('theory of a deadman');
    expect(sortKey('Alanis')).toBe('alanis');
  });
});

test('searchHaystack dedupes repeated parts', () => {
  expect(searchHaystack(['Hello', 'Adele', 'Adele', '25', null, ''])).toBe('hello adele 25');
});

test('queryTokens splits and dedupes', () => {
  expect(queryTokens('  Taylor  taylor Swift ')).toEqual(['taylor', 'swift']);
  expect(queryTokens('...')).toEqual([]);
});

test('escapeLike escapes wildcards', () => {
  expect(escapeLike('100%_a\\b')).toBe('100\\%\\_a\\\\b');
});

test('fnv1a is stable', () => {
  expect(fnv1a('')).toBe(0x811c9dc5);
  expect(fnv1a('a')).toBe(0xe40c292c);
  expect(fnv1a('foobar')).toBe(0xbf9cf968);
});

test('seededOrder is deterministic per seed and a permutation', () => {
  const ids = Array.from({ length: 50 }, (_, i) => `id${i}`);
  const a = seededOrder(ids, 'day:1', (x) => x);
  const b = seededOrder(ids, 'day:1', (x) => x);
  const c = seededOrder(ids, 'day:2', (x) => x);
  expect(a).toEqual(b);
  expect(a).not.toEqual(c);
  expect([...a].sort()).toEqual([...ids].sort());
});

test('dayIndex changes at local midnight only', () => {
  const noon = new Date(2026, 9, 25, 12, 0, 0).getTime();
  const late = new Date(2026, 9, 25, 23, 59, 0).getTime();
  const next = new Date(2026, 9, 26, 0, 1, 0).getTime();
  expect(dayIndex(noon)).toBe(dayIndex(late));
  expect(dayIndex(next)).toBe(dayIndex(noon) + 1);
});
