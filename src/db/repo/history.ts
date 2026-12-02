// Local listening history (prior-art b.2): at most 2,000 events, no titles or URLs stored.
import { db, invalidate, withWriteLock } from '../core';
import { ALBUM_SELECT, rowToAlbum, rowToSong, SONG_SELECT, type AlbumDbRow, type SongDbRow } from '../mappers';
import type { AlbumRow, HistoryEntryRow, SongRow } from '../types';
import { listAlbums } from './albums';

export type { HistoryEntryRow } from '../types';

export const HISTORY_CAP = 2_000;
/** A listen "counts" for shelves/stats when completed or heard for at least 30 s (prior-art b.11). */
export const HEARD_MS = 30_000;

export type EndReason = 'transition' | 'skip' | 'ended' | 'replaced' | 'error' | '';

export interface ListenInput {
  songId: string;
  /** Epoch ms of first audibility. */
  playedAt: number;
  listenedMs: number;
  completed: boolean;
  skipped: boolean;
  endReason: EndReason;
}

/** Same shape as `ListenEvent` in src/mixes. */
export interface ListenEventRow {
  trackId: string;
  playedAt: number;
  completed: boolean;
  skipped: boolean;
  listenedMs: number;
  endReason: EndReason;
}

interface HistoryDbRow {
  id: number;
  song_id: string;
  played_at: number;
  listened_ms: number;
  completed: number;
  skipped: number;
  end_reason: string;
}

function toEntry(r: HistoryDbRow): HistoryEntryRow {
  return {
    id: r.id,
    songId: r.song_id,
    playedAt: r.played_at,
    listenedMs: r.listened_ms,
    completed: r.completed === 1,
    skipped: r.skipped === 1,
    endReason: r.end_reason,
  };
}

/** Appends one finalized occurrence and trims the log to the newest 2,000 events. */
export async function recordListen(e: ListenInput): Promise<void> {
  if (!e.songId || !Number.isFinite(e.playedAt)) return;
  await withWriteLock(async (conn) => {
    await conn.runAsync(
      'INSERT INTO history (song_id, played_at, listened_ms, completed, skipped, end_reason) VALUES (?,?,?,?,?,?)',
      [e.songId, Math.round(e.playedAt), Math.max(0, Math.round(e.listenedMs)), e.completed ? 1 : 0, e.skipped ? 1 : 0, e.endReason],
    );
    await conn.runAsync(
      'DELETE FROM history WHERE id NOT IN (SELECT id FROM history ORDER BY played_at DESC, id DESC LIMIT ?)',
      [HISTORY_CAP],
    );
  });
  invalidate('history');
}

/** History as mix-engine events, oldest first. */
export async function listenEvents(): Promise<ListenEventRow[]> {
  const rows = await db().getAllAsync<HistoryDbRow>('SELECT * FROM history ORDER BY played_at ASC, id ASC');
  return rows.map((r) => ({
    trackId: r.song_id,
    playedAt: r.played_at,
    completed: r.completed === 1,
    skipped: r.skipped === 1,
    listenedMs: r.listened_ms,
    endReason: (r.end_reason as EndReason) ?? '',
  }));
}

/** Newest-first raw history entries with their songs (songs no longer in the library are skipped). */
export async function recentHistory(limit = 100, offset = 0): Promise<(HistoryEntryRow & { song: SongRow })[]> {
  const rows = await db().getAllAsync<
    SongDbRow & { h_id: number; h_song_id: string; h_played_at: number; h_listened_ms: number; h_completed: number; h_skipped: number; h_end_reason: string }
  >(
    `SELECT h.id AS h_id, h.song_id AS h_song_id, h.played_at AS h_played_at, h.listened_ms AS h_listened_ms,
       h.completed AS h_completed, h.skipped AS h_skipped, h.end_reason AS h_end_reason, ${SONG_SELECT}
     FROM history h JOIN songs s ON s.id = h.song_id
     ORDER BY h.played_at DESC, h.id DESC LIMIT ? OFFSET ?`,
    [limit, offset],
  );
  return rows.map((r) => ({
    ...toEntry({
      id: r.h_id,
      song_id: r.h_song_id,
      played_at: r.h_played_at,
      listened_ms: r.h_listened_ms,
      completed: r.h_completed,
      skipped: r.h_skipped,
      end_reason: r.h_end_reason,
    }),
    song: rowToSong(r),
  }));
}

/** Distinct songs by most recent listen. */
export async function recentSongs(limit = 20): Promise<SongRow[]> {
  const rows = await db().getAllAsync<SongDbRow>(
    `SELECT ${SONG_SELECT} FROM (SELECT song_id, MAX(played_at) AS last FROM history GROUP BY song_id) h
     JOIN songs s ON s.id = h.song_id ORDER BY h.last DESC, s.id ASC LIMIT ?`,
    [limit],
  );
  return rows.map(rowToSong);
}

/** Distinct albums by most recent local listen. */
export async function recentAlbumsFromHistory(limit = 12): Promise<AlbumRow[]> {
  const rows = await db().getAllAsync<AlbumDbRow>(
    `SELECT ${ALBUM_SELECT} FROM (
       SELECT s.album_id AS album_id, MAX(h.played_at) AS last FROM history h JOIN songs s ON s.id = h.song_id
       WHERE s.album_id <> '' GROUP BY s.album_id
     ) x JOIN albums a ON a.id = x.album_id ORDER BY x.last DESC, a.id ASC LIMIT ?`,
    [limit],
  );
  return rows.map(rowToAlbum);
}

export interface TrendingAlbumRow extends AlbumRow {
  /** Qualifying local listens in the window (0 for albums filled from server play counts). */
  recentPlays: number;
}

/**
 * Albums trending in local history over the last `days` (qualifying listens: completed or ≥ 30 s),
 * ranked by listens then recency. With `fill`, tops up from the server's most played albums.
 */
export async function trendingAlbums(
  opts: { days?: number; limit?: number; fill?: boolean; now?: number } = {},
): Promise<TrendingAlbumRow[]> {
  const days = opts.days ?? 14;
  const limit = opts.limit ?? 10;
  const since = (opts.now ?? Date.now()) - days * 86_400_000;
  const rows = await db().getAllAsync<AlbumDbRow & { plays: number }>(
    `SELECT ${ALBUM_SELECT}, x.plays AS plays FROM (
       SELECT s.album_id AS album_id, COUNT(*) AS plays, MAX(h.played_at) AS last
       FROM history h JOIN songs s ON s.id = h.song_id
       WHERE h.played_at >= ? AND (h.completed = 1 OR h.listened_ms >= ?) AND s.album_id <> ''
       GROUP BY s.album_id
     ) x JOIN albums a ON a.id = x.album_id
     ORDER BY x.plays DESC, x.last DESC, a.id ASC LIMIT ?`,
    [since, HEARD_MS, limit],
  );
  const out: TrendingAlbumRow[] = rows.map((r) => ({ ...rowToAlbum(r), recentPlays: r.plays }));
  if ((opts.fill ?? true) && out.length < limit) {
    const have = new Set(out.map((a) => a.id));
    const extra = await listAlbums({ sort: 'playCount', playedOnly: true, limit: limit + out.length });
    for (const a of extra) {
      if (out.length >= limit) break;
      if (a.playCount <= 0 || have.has(a.id)) continue;
      have.add(a.id);
      out.push({ ...a, recentPlays: 0 });
    }
  }
  return out;
}

export interface CountedName {
  id: string;
  name: string;
  plays: number;
  coverArt: string;
}

export interface ListeningStats {
  /** Window start (epoch ms), or null for all retained history. */
  since: number | null;
  listens: number;
  /** Total audible time. */
  listenedMs: number;
  completed: number;
  skipped: number;
  distinctSongs: number;
  topArtists: CountedName[];
  topAlbums: CountedName[];
  topSongs: CountedName[];
}

/** Aggregates over retained local history (last `days` when given). */
export async function listeningStats(opts: { days?: number; top?: number; now?: number } = {}): Promise<ListeningStats> {
  const conn = db();
  const since = opts.days ? (opts.now ?? Date.now()) - opts.days * 86_400_000 : null;
  const top = opts.top ?? 5;
  const window = since !== null ? 'WHERE h.played_at >= ?' : '';
  const wp = since !== null ? [since] : [];
  const totals = await conn.getFirstAsync<{ n: number; ms: number | null; c: number | null; sk: number | null; ds: number }>(
    `SELECT COUNT(*) AS n, SUM(h.listened_ms) AS ms, SUM(h.completed) AS c, SUM(h.skipped) AS sk,
       COUNT(DISTINCT h.song_id) AS ds FROM history h ${window}`,
    wp,
  );
  const heard = `${window ? `${window} AND` : 'WHERE'} (h.completed = 1 OR h.listened_ms >= ${HEARD_MS})`;
  const topSongs = await conn.getAllAsync<CountedName>(
    `SELECT s.id AS id, s.title AS name, COUNT(*) AS plays, s.cover_art AS coverArt
     FROM history h JOIN songs s ON s.id = h.song_id ${heard}
     GROUP BY s.id ORDER BY plays DESC, MAX(h.played_at) DESC LIMIT ?`,
    [...wp, top],
  );
  const topAlbums = await conn.getAllAsync<CountedName>(
    `SELECT a.id AS id, a.name AS name, COUNT(*) AS plays, a.cover_art AS coverArt
     FROM history h JOIN songs s ON s.id = h.song_id JOIN albums a ON a.id = s.album_id ${heard}
     GROUP BY a.id ORDER BY plays DESC, MAX(h.played_at) DESC LIMIT ?`,
    [...wp, top],
  );
  const topArtists = await conn.getAllAsync<CountedName>(
    `SELECT ar.id AS id, ar.name AS name, COUNT(*) AS plays, ar.cover_art AS coverArt
     FROM history h JOIN songs s ON s.id = h.song_id JOIN artists ar ON ar.id = s.artist_id ${heard}
     GROUP BY ar.id ORDER BY plays DESC, MAX(h.played_at) DESC LIMIT ?`,
    [...wp, top],
  );
  return {
    since,
    listens: totals?.n ?? 0,
    listenedMs: totals?.ms ?? 0,
    completed: totals?.c ?? 0,
    skipped: totals?.sk ?? 0,
    distinctSongs: totals?.ds ?? 0,
    topArtists,
    topAlbums,
    topSongs,
  };
}

export async function historyCount(): Promise<number> {
  const r = await db().getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM history');
  return r?.n ?? 0;
}

export async function clearHistory(): Promise<void> {
  await withWriteLock((conn) => conn.runAsync('DELETE FROM history'));
  invalidate('history');
}
