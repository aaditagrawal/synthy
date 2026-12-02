// Connection-local staging keeps network failures and process death away from the active snapshot.
// Pages live in SQLite rather than retaining the entire parsed catalog on the JS heap.
import { transaction, type SQLiteDatabase } from './core';

export class SyncStage {
  private opened = false;
  constructor(private readonly conn: SQLiteDatabase) {}

  async open(): Promise<void> {
    await transaction(async (c) => {
      await c.execAsync(`CREATE TEMP TABLE IF NOT EXISTS beatly_sync_stage (
        seq INTEGER PRIMARY KEY, kind TEXT NOT NULL, payload_json TEXT NOT NULL
      ); CREATE INDEX IF NOT EXISTS temp.beatly_sync_stage_kind ON beatly_sync_stage(kind, seq);
      DELETE FROM temp.beatly_sync_stage`);
    }, this.conn);
    this.opened = true;
  }

  async append<T>(kind: string, page: readonly T[]): Promise<void> {
    if (!page.length) return;
    const payload = JSON.stringify(page);
    await transaction((c) => c.runAsync(
      'INSERT INTO temp.beatly_sync_stage(kind, payload_json) VALUES (?, ?)', [kind, payload],
    ), this.conn);
  }

  /** Call while holding the commit transaction. At most one page is parsed at a time. */
  async *pages<T>(kind: string): AsyncGenerator<T[]> {
    let seq = 0;
    for (;;) {
      const row = await this.conn.getFirstAsync<{ seq: number; payload_json: string }>(
        'SELECT seq, payload_json FROM temp.beatly_sync_stage WHERE kind = ? AND seq > ? ORDER BY seq LIMIT 1',
        [kind, seq],
      );
      if (!row) return;
      seq = row.seq;
      yield JSON.parse(row.payload_json) as T[];
    }
  }

  async close(): Promise<void> {
    if (!this.opened) return;
    // DROP TABLE requires every read cursor on the connection to be idle.
    await transaction((c) => c.execAsync('DELETE FROM temp.beatly_sync_stage'), this.conn);
    this.opened = false;
  }
}
