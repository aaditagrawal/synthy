import { describe, expect, test } from 'bun:test';

import {
  escapeLike,
  initials,
  matchesAllTerms,
  normalizeSearch,
  searchTerms,
  searchText,
  sortKey,
} from './text';

describe('normalizeSearch', () => {
  test('strips Latin diacritics and case', () => {
    expect(normalizeSearch('Beyoncé – Déjà Vu')).toBe('beyonce deja vu');
    expect(normalizeSearch('Sigur Rós')).toBe('sigur ros');
    expect(normalizeSearch('MOTÖRHEAD')).toBe('motorhead');
    expect(normalizeSearch('Ñandú')).toBe('nandu');
  });

  test('folds letters NFKD does not decompose', () => {
    expect(normalizeSearch('Straße')).toBe('strasse');
    expect(normalizeSearch('Mø')).toBe('mo');
    expect(normalizeSearch('Łódź')).toBe('lodz');
    expect(normalizeSearch('Ægir')).toBe('aegir');
  });

  test('punctuation becomes spaces, apostrophes vanish, whitespace collapses', () => {
    expect(normalizeSearch('AC/DC')).toBe('ac dc');
    expect(normalizeSearch("Don't Stop Me Now")).toBe('dont stop me now');
    expect(normalizeSearch('Don’t')).toBe('dont');
    expect(normalizeSearch('  Hello,   World!  ')).toBe('hello world');
    expect(normalizeSearch('Magne Furuholmen • Paul Waaktaar-Savoy')).toBe('magne furuholmen paul waaktaar savoy');
    expect(normalizeSearch('(Remastered) [2015]')).toBe('remastered 2015');
  });

  test('compatibility forms (NFKD)', () => {
    expect(normalizeSearch('Ｆｕｌｌｗｉｄｔｈ')).toBe('fullwidth');
    expect(normalizeSearch('ﬁne')).toBe('fine');
    expect(normalizeSearch('½')).toBe('1 2');
  });

  test('keeps non-Latin scripts matching themselves', () => {
    expect(normalizeSearch('हिंदी')).toBe('हिंदी'.normalize('NFC'));
    expect(normalizeSearch('ガンダム')).toBe('ガンダム');
    expect(normalizeSearch('日本語 歌')).toBe('日本語 歌');
    expect(normalizeSearch('Москва')).toBe('москва');
    expect(normalizeSearch('Ελλάδα')).toBe('ελλαδα');
  });

  test('empty input', () => {
    expect(normalizeSearch('')).toBe('');
    expect(normalizeSearch(null)).toBe('');
    expect(normalizeSearch('---')).toBe('');
  });
});

describe('terms and matching', () => {
  test('searchTerms dedupes', () => {
    expect(searchTerms('Déjà  deja vu')).toEqual(['deja', 'vu']);
    expect(searchTerms('  ')).toEqual([]);
  });

  test('searchText joins fields', () => {
    expect(searchText('Paranoid Android', 'Radiohead', null, 'OK Computer')).toBe(
      'paranoid android radiohead ok computer',
    );
  });

  test('matchesAllTerms requires every term', () => {
    const hay = searchText('Déjà Vu', 'Beyoncé');
    expect(matchesAllTerms(hay, searchTerms('beyonce deja'))).toBe(true);
    expect(matchesAllTerms(hay, searchTerms('beyonce halo'))).toBe(false);
    expect(matchesAllTerms(hay, [])).toBe(false);
  });

  test('escapeLike', () => {
    expect(escapeLike('100%_a\\b')).toBe('100\\%\\_a\\\\b');
  });
});

describe('sortKey and initials', () => {
  test('sortKey drops one leading article', () => {
    expect(sortKey('The Beatles')).toBe('beatles');
    expect(sortKey('A Perfect Circle')).toBe('perfect circle');
    expect(sortKey('The')).toBe('the');
    expect(sortKey('Los Lobos', 'The El La Los Las Le Les Os As O A')).toBe('lobos');
    expect(sortKey('Theory of a Deadman')).toBe('theory of a deadman');
  });

  test('initials', () => {
    expect(initials('Shear Time')).toBe('ST');
    expect(initials('shear')).toBe('S');
    expect(initials('mary.jane.watson')).toBe('MW');
    expect(initials('')).toBe('');
    expect(initials('Émile Zola')).toBe('ÉZ');
  });
});
