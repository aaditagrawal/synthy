// Test/bench-only adapter: exposes the subset of expo-sqlite's async API used by src/db on top of
// bun:sqlite, so repos, migrations and the sync engine run under `bun test` and `bun scripts/…`.
// Never imported by app code.
import { Database } from 'bun:sqlite';

import type { SQLiteDatabase } from '../core';

type Bind = string | number | bigint | boolean | null | Uint8Array;

function normalizeParams(params: unknown[]): Bind[] | [Record<string, Bind>] {
  const flat = params.length === 1 && Array.isArray(params[0]) ? (params[0] as unknown[]) : params;
  if (flat.length === 1 && flat[0] !== null && typeof flat[0] === 'object' && !(flat[0] instanceof Uint8Array)) {
    const obj: Record<string, Bind> = {};
    for (const [k, v] of Object.entries(flat[0] as Record<string, unknown>)) obj[k] = toBind(v);
    return [obj];
  }
  return flat.map(toBind);
}

function toBind(v: unknown): Bind {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number' || typeof v === 'string' || typeof v === 'bigint') return v;
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  throw new Error(`Unsupported bind value: ${typeof v}`);
}

export interface BunDbStats {
  calls: number;
}

/** Creates an expo-sqlite-shaped connection backed by bun:sqlite (`:memory:` by default). */
export function createBunDb(path = ':memory:'): SQLiteDatabase & { stats: BunDbStats; raw: Database } {
  const d = new Database(path);
  const stats: BunDbStats = { calls: 0 };
  const adapter = {
    raw: d,
    stats,
    databasePath: path,
    async execAsync(source: string): Promise<void> {
      stats.calls++;
      d.exec(source);
    },
    async runAsync(source: string, ...params: unknown[]) {
      stats.calls++;
      const r = d.prepare(source).run(...(normalizeParams(params) as Bind[]));
      return { lastInsertRowId: Number(r.lastInsertRowid), changes: r.changes };
    },
    async getAllAsync<T>(source: string, ...params: unknown[]): Promise<T[]> {
      stats.calls++;
      return d.query(source).all(...(normalizeParams(params) as Bind[])) as T[];
    },
    async getFirstAsync<T>(source: string, ...params: unknown[]): Promise<T | null> {
      stats.calls++;
      return (d.query(source).get(...(normalizeParams(params) as Bind[])) as T | null) ?? null;
    },
    async closeAsync(): Promise<void> {
      d.close();
    },
  };
  return adapter as unknown as SQLiteDatabase & { stats: BunDbStats; raw: Database };
}
