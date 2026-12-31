import { expect, test } from 'bun:test';

import { albumWhere } from './repo/albums';
import { searchClause } from './repo/search';
import { songWhere } from './repo/songs';
import { buildInsert, chunk, flattenRows, lookupBeatsScan, orderBy, paging, placeholders, rowsPerStatement } from './sql';

test('buildInsert upsert updates every non-key column', () => {
  expect(buildInsert('t', ['id', 'a', 'b'], 2, { kind: 'upsert', target: ['id'] })).toBe(
    'INSERT INTO t (id,a,b) VALUES (?,?,?),(?,?,?) ON CONFLICT(id) DO UPDATE SET a=excluded.a,b=excluded.b',
  );
});

test('buildInsert with explicit update list, ignore and replace', () => {
  expect(buildInsert('t', ['id', 'a', 'flag'], 1, { kind: 'upsert', target: ['id'], update: ['a'] })).toBe(
    'INSERT INTO t (id,a,flag) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET a=excluded.a',
  );
  expect(buildInsert('t', ['x'], 1, { kind: 'ignore' })).toBe('INSERT OR IGNORE INTO t (x) VALUES (?)');
  expect(buildInsert('t', ['x'], 1, { kind: 'replace' })).toBe('INSERT OR REPLACE INTO t (x) VALUES (?)');
});

test('buildInsert rejects unsafe identifiers', () => {
  expect(() => buildInsert('t; DROP TABLE x', ['a'], 1, { kind: 'none' })).toThrow();
  expect(() => buildInsert('t', ['a b'], 1, { kind: 'none' })).toThrow();
});

test('rowsPerStatement respects the bound-variable budget', () => {
  expect(rowsPerStatement(40)).toBe(500);
  expect(rowsPerStatement(100)).toBe(300);
  expect(rowsPerStatement(1)).toBe(500);
});

test('flattenRows orders values by column and maps undefined to null', () => {
  expect(flattenRows([{ a: 1, b: 'x' }, { a: 2, b: undefined as unknown as string }], ['b', 'a'])).toEqual(['x', 1, null, 2]);
});

test('chunk and placeholders', () => {
  expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  expect(placeholders(3)).toBe('?,?,?');
});

test('orderBy applies direction and falls back for unknown keys', () => {
  const map = { name: { sql: 'x.name $DIR, x.id ASC', dir: 'asc' as const }, added: { sql: 'x.created $DIR', dir: 'desc' as const } };
  expect(orderBy('name', map, 'name')).toBe('x.name ASC, x.id ASC');
  expect(orderBy('name', map, 'name', 'desc')).toBe('x.name DESC, x.id ASC');
  expect(orderBy('added', map, 'name')).toBe('x.created DESC');
  expect(orderBy('bogus' as 'name', map, 'name')).toBe('x.name ASC, x.id ASC');
});

test('paging normalizes input', () => {
  expect(paging(undefined, undefined)).toEqual({ limit: 5000, offset: 0 });
  expect(paging(20.7, -3)).toEqual({ limit: 20, offset: 0 });
});

test('songWhere and albumWhere compose filters with bound params', () => {
  expect(songWhere({})).toEqual({ sql: '', params: [] });
  const w = songWhere({ starredOnly: true, genre: 'Rock', fromYear: 1990, toYear: 1999 });
  expect(w.sql).toContain('s.starred_at IS NOT NULL');
  expect(w.params).toEqual(['Rock', 1990, 1999]);
  const a = albumWhere({ artistId: 'ar1', playedOnly: true });
  expect(a.params).toEqual(['ar1', 'ar1']);
  expect(a.sql).toContain('a.play_count > 0');
});

test('lookupBeatsScan prefers the index lookup for small matches and deep pages', () => {
  // 50k songs, first page of 150: crossover near 1,000 matches.
  expect(lookupBeatsScan(40, 50_000, 150)).toBe(true);
  expect(lookupBeatsScan(1000, 50_000, 150)).toBe(true);
  expect(lookupBeatsScan(12_500, 50_000, 150)).toBe(false);
  // Deeper pages make the walk longer, so lookup wins for larger matches.
  expect(lookupBeatsScan(3000, 50_000, 1650)).toBe(true);
  expect(lookupBeatsScan(0, 0, 150)).toBe(true);
});

test('searchClause builds one LIKE per token and rank params', () => {
  expect(searchClause('  !! ', 's')).toBeNull();
  const c = searchClause('Taylor 100%', 's')!;
  expect(c.params).toEqual(['%taylor%', '%100%']);
  expect(c.rankParams).toEqual(['taylor 100', 'taylor 100%', '% taylor 100%', '% taylor 100%']);
});
