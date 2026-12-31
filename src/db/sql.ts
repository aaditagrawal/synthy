// SQL builders and batch writers. Builders are pure; writers take an explicit connection so they can
// run inside a caller's transaction (they never lock on their own).
import type { BindValue, SQLiteDatabase } from './core';

/** SQLite 3.53 (bundled by expo-sqlite 58) allows 32,766 bound variables; stay well below it. */
export const MAX_VARS = 30_000;
/** Upper bound of rows per multi-row statement. */
export const MAX_ROWS_PER_STATEMENT = 500;

export type ConflictMode =
  | {
      kind: 'upsert';
      target: readonly string[];
      update?: readonly string[];
      /** Skip the update (no row or index writes) unless one of these columns differs; NULL-safe. */
      whereChanged?: readonly string[];
    }
  | { kind: 'ignore' }
  | { kind: 'replace' }
  | { kind: 'none' };

const IDENT = /^[a-z_][a-z0-9_]*$/;

function ident(name: string): string {
  if (!IDENT.test(name)) throw new Error(`Unsafe SQL identifier: ${name}`);
  return name;
}

/** Rows that fit in one statement for `columnCount` columns. */
export function rowsPerStatement(columnCount: number): number {
  if (columnCount <= 0) return MAX_ROWS_PER_STATEMENT;
  return Math.max(1, Math.min(MAX_ROWS_PER_STATEMENT, Math.floor(MAX_VARS / columnCount)));
}

/** `INSERT … VALUES (?,…),(?,…) [ON CONFLICT …]` for `rowCount` rows. */
export function buildInsert(table: string, columns: readonly string[], rowCount: number, conflict: ConflictMode): string {
  if (rowCount < 1) throw new Error('buildInsert needs at least one row');
  if (columns.length === 0) throw new Error('buildInsert needs at least one column');
  const cols = columns.map(ident);
  const tuple = `(${cols.map(() => '?').join(',')})`;
  const values = new Array<string>(rowCount).fill(tuple).join(',');
  const verb = conflict.kind === 'ignore' ? 'INSERT OR IGNORE' : conflict.kind === 'replace' ? 'INSERT OR REPLACE' : 'INSERT';
  let sql = `${verb} INTO ${ident(table)} (${cols.join(',')}) VALUES ${values}`;
  if (conflict.kind === 'upsert') {
    const target = conflict.target.map(ident);
    const update = (conflict.update ?? cols.filter((c) => !target.includes(c))).map(ident);
    sql +=
      update.length > 0
        ? ` ON CONFLICT(${target.join(',')}) DO UPDATE SET ${update.map((c) => `${c}=excluded.${c}`).join(',')}`
        : ` ON CONFLICT(${target.join(',')}) DO NOTHING`;
    const guard = update.length > 0 ? (conflict.whereChanged ?? []).map(ident) : [];
    if (guard.length > 0) {
      const t = ident(table);
      sql += ` WHERE (${guard.map((c) => `${t}.${c}`).join(',')}) IS NOT (${guard.map((c) => `excluded.${c}`).join(',')})`;
    }
  }
  return sql;
}

/** Flattens records into bind values in column order. */
export function flattenRows<R extends Record<string, BindValue>>(rows: readonly R[], columns: readonly (keyof R & string)[]): BindValue[] {
  const out: BindValue[] = new Array(rows.length * columns.length);
  let i = 0;
  for (const row of rows) {
    for (const c of columns) {
      const v = row[c];
      out[i++] = v === undefined ? null : v;
    }
  }
  return out;
}

/** Splits `items` into chunks of at most `size`. */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  if (size < 1) throw new Error('chunk size must be >= 1');
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Writes `rows` with multi-row statements. Must run inside the caller's transaction/lock. */
export async function insertRows<R extends Record<string, BindValue>>(
  conn: SQLiteDatabase,
  table: string,
  columns: readonly (keyof R & string)[],
  rows: readonly R[],
  conflict: ConflictMode,
): Promise<number> {
  if (rows.length === 0) return 0;
  const per = rowsPerStatement(columns.length);
  let full: string | null = null;
  let changes = 0;
  for (const part of chunk(rows, per)) {
    const sql = part.length === per ? (full ??= buildInsert(table, columns, per, conflict)) : buildInsert(table, columns, part.length, conflict);
    const res = await conn.runAsync(sql, flattenRows(part, columns));
    changes += res.changes;
  }
  return changes;
}

/** `?,?,?` for an IN list. */
export function placeholders(n: number): string {
  return new Array<string>(n).fill('?').join(',');
}

/** Runs `DELETE FROM table WHERE column IN (…)` in chunks. Must run inside the caller's lock. */
export async function deleteWhereIn(conn: SQLiteDatabase, table: string, column: string, values: readonly string[]): Promise<number> {
  let changes = 0;
  for (const part of chunk(values, 900)) {
    const res = await conn.runAsync(`DELETE FROM ${ident(table)} WHERE ${ident(column)} IN (${placeholders(part.length)})`, [...part]);
    changes += res.changes;
  }
  return changes;
}

/** A whitelisted sort: `sql` uses `$DIR` where the primary direction goes; tie-breakers are fixed. */
export interface SortSpec {
  sql: string;
  dir: 'asc' | 'desc';
}

/** Maps a sort key to its fixed SQL fragment (unknown keys fall back), applying an optional direction. */
export function orderBy<K extends string>(sort: K | undefined, map: Record<K, SortSpec>, fallback: K, dir?: 'asc' | 'desc'): string {
  const key = sort && Object.prototype.hasOwnProperty.call(map, sort) ? sort : fallback;
  const spec = map[key];
  return spec.sql.split('$DIR').join((dir ?? spec.dir) === 'desc' ? 'DESC' : 'ASC');
}

/** Normalizes paging input. */
export function paging(limit: number | undefined, offset: number | undefined, defLimit = 5000): { limit: number; offset: number } {
  const l = typeof limit === 'number' && Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : defLimit;
  const o = typeof offset === 'number' && Number.isFinite(offset) && offset > 0 ? Math.floor(offset) : 0;
  return { limit: l, offset: o };
}

/**
 * Whether an ordered page filtered by artist or genre should look the matching rows up through
 * the link-table index and sort them, rather than walk the sort index and probe each row.
 * Walking costs about `total * window / matches` rows and looking up costs `matches` rows plus
 * a sort, so lookup wins for small matches and loses for an artist or genre covering much of
 * the library. The factor 7 is the crossover measured on a 50k-song library at offsets 0 and 1500.
 */
export function lookupBeatsScan(matches: number, total: number, window: number): boolean {
  return matches * matches * 7 <= total * window;
}
