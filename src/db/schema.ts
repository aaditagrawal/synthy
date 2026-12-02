// DDL and migrations for the per-account library database. Pure (no expo imports).
// Conventions: snake_case columns, JSON columns end in `_json`, timestamps from the server are
// normalized ISO-8601 strings (`YYYY-MM-DDTHH:mm:ss.sssZ`, lexicographically sortable), local
// timestamps are epoch milliseconds. Library rows carry `gen` (sync generation, see sync.ts) and
// `search_name`/`search_text` (normalized, see text.ts) for LIKE search.
import { runInTransaction, type SQLiteDatabase } from './core';
import { SEARCH_CACHE_SQL } from './searchCacheSchema';
import { ARTWORK_CACHE_SQL } from '../artwork/repository';

export interface Migration {
  version: number;
  sql: string;
}

const V1 = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT
);

CREATE TABLE IF NOT EXISTS songs (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  sort_title TEXT NOT NULL DEFAULT '',
  album TEXT NOT NULL DEFAULT '',
  album_id TEXT NOT NULL DEFAULT '',
  sort_album TEXT NOT NULL DEFAULT '',
  artist TEXT NOT NULL DEFAULT '',
  artist_id TEXT NOT NULL DEFAULT '',
  display_artist TEXT NOT NULL DEFAULT '',
  sort_artist TEXT NOT NULL DEFAULT '',
  album_artist TEXT NOT NULL DEFAULT '',
  album_artist_id TEXT NOT NULL DEFAULT '',
  track INTEGER,
  disc INTEGER,
  year INTEGER,
  genre TEXT NOT NULL DEFAULT '',
  genres_json TEXT NOT NULL DEFAULT '[]',
  duration INTEGER NOT NULL DEFAULT 0,
  bit_rate INTEGER NOT NULL DEFAULT 0,
  suffix TEXT NOT NULL DEFAULT '',
  content_type TEXT NOT NULL DEFAULT '',
  sampling_rate INTEGER NOT NULL DEFAULT 0,
  bit_depth INTEGER NOT NULL DEFAULT 0,
  channel_count INTEGER NOT NULL DEFAULT 0,
  size INTEGER NOT NULL DEFAULT 0,
  cover_art TEXT NOT NULL DEFAULT '',
  starred_at TEXT,
  user_rating INTEGER NOT NULL DEFAULT 0,
  play_count INTEGER NOT NULL DEFAULT 0,
  played_at TEXT,
  created_at TEXT NOT NULL DEFAULT '',
  explicit INTEGER NOT NULL DEFAULT 0,
  replay_gain_json TEXT,
  bpm INTEGER NOT NULL DEFAULT 0,
  mbid TEXT NOT NULL DEFAULT '',
  artists_json TEXT NOT NULL DEFAULT '[]',
  extra_json TEXT,
  search_name TEXT NOT NULL DEFAULT '',
  search_text TEXT NOT NULL DEFAULT '',
  gen INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS songs_album ON songs (album_id, disc, track);
CREATE INDEX IF NOT EXISTS songs_title ON songs (sort_title, id);
CREATE INDEX IF NOT EXISTS songs_artist ON songs (sort_artist, sort_album, disc, track);
CREATE INDEX IF NOT EXISTS songs_album_name ON songs (sort_album, disc, track);
CREATE INDEX IF NOT EXISTS songs_year ON songs (year, sort_album, disc, track);
CREATE INDEX IF NOT EXISTS songs_created ON songs (created_at);
CREATE INDEX IF NOT EXISTS songs_starred ON songs (starred_at) WHERE starred_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS songs_play_count ON songs (play_count);
CREATE INDEX IF NOT EXISTS songs_played ON songs (played_at) WHERE played_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS songs_artist_id ON songs (artist_id);
CREATE INDEX IF NOT EXISTS songs_gen ON songs (gen);

CREATE TABLE IF NOT EXISTS song_artists (
  song_id TEXT NOT NULL,
  artist_id TEXT NOT NULL,
  role TEXT NOT NULL,
  PRIMARY KEY (song_id, artist_id, role)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS song_artists_artist ON song_artists (artist_id, role);

CREATE TABLE IF NOT EXISTS song_genres (
  song_id TEXT NOT NULL,
  genre TEXT NOT NULL COLLATE NOCASE,
  PRIMARY KEY (song_id, genre)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS song_genres_genre ON song_genres (genre);

CREATE TABLE IF NOT EXISTS albums (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  sort_name TEXT NOT NULL DEFAULT '',
  artist TEXT NOT NULL DEFAULT '',
  artist_id TEXT NOT NULL DEFAULT '',
  display_artist TEXT NOT NULL DEFAULT '',
  sort_artist TEXT NOT NULL DEFAULT '',
  cover_art TEXT NOT NULL DEFAULT '',
  song_count INTEGER NOT NULL DEFAULT 0,
  duration INTEGER NOT NULL DEFAULT 0,
  year INTEGER,
  genre TEXT NOT NULL DEFAULT '',
  genres_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT '',
  starred_at TEXT,
  user_rating INTEGER NOT NULL DEFAULT 0,
  play_count INTEGER NOT NULL DEFAULT 0,
  played_at TEXT,
  release_types_json TEXT NOT NULL DEFAULT '[]',
  is_compilation INTEGER NOT NULL DEFAULT 0,
  explicit INTEGER NOT NULL DEFAULT 0,
  version TEXT NOT NULL DEFAULT '',
  disc_titles_json TEXT NOT NULL DEFAULT '[]',
  record_labels_json TEXT NOT NULL DEFAULT '[]',
  original_release_date TEXT,
  release_date TEXT,
  artists_json TEXT NOT NULL DEFAULT '[]',
  mbid TEXT NOT NULL DEFAULT '',
  search_name TEXT NOT NULL DEFAULT '',
  search_text TEXT NOT NULL DEFAULT '',
  gen INTEGER NOT NULL DEFAULT 0,
  detail_synced_at INTEGER
);
CREATE INDEX IF NOT EXISTS albums_name ON albums (sort_name, id);
CREATE INDEX IF NOT EXISTS albums_artist ON albums (sort_artist, year, sort_name);
CREATE INDEX IF NOT EXISTS albums_year ON albums (year, sort_name);
CREATE INDEX IF NOT EXISTS albums_created ON albums (created_at);
CREATE INDEX IF NOT EXISTS albums_starred ON albums (starred_at) WHERE starred_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS albums_play_count ON albums (play_count);
CREATE INDEX IF NOT EXISTS albums_played ON albums (played_at) WHERE played_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS albums_artist_id ON albums (artist_id);
CREATE INDEX IF NOT EXISTS albums_gen ON albums (gen);

CREATE TABLE IF NOT EXISTS album_artists (
  album_id TEXT NOT NULL,
  artist_id TEXT NOT NULL,
  PRIMARY KEY (album_id, artist_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS album_artists_artist ON album_artists (artist_id);

CREATE TABLE IF NOT EXISTS album_genres (
  album_id TEXT NOT NULL,
  genre TEXT NOT NULL COLLATE NOCASE,
  PRIMARY KEY (album_id, genre)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS album_genres_genre ON album_genres (genre);

CREATE TABLE IF NOT EXISTS artists (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  sort_name TEXT NOT NULL DEFAULT '',
  cover_art TEXT NOT NULL DEFAULT '',
  artist_image_url TEXT NOT NULL DEFAULT '',
  album_count INTEGER NOT NULL DEFAULT 0,
  starred_at TEXT,
  user_rating INTEGER NOT NULL DEFAULT 0,
  roles_json TEXT NOT NULL DEFAULT '[]',
  is_album_artist INTEGER NOT NULL DEFAULT 0,
  mbid TEXT NOT NULL DEFAULT '',
  search_name TEXT NOT NULL DEFAULT '',
  search_text TEXT NOT NULL DEFAULT '',
  gen INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS artists_name ON artists (sort_name, id);
CREATE INDEX IF NOT EXISTS artists_album_artist ON artists (is_album_artist, sort_name);
CREATE INDEX IF NOT EXISTS artists_starred ON artists (starred_at) WHERE starred_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS artists_album_count ON artists (album_count);
CREATE INDEX IF NOT EXISTS artists_gen ON artists (gen);

CREATE TABLE IF NOT EXISTS artist_info (
  artist_id TEXT PRIMARY KEY NOT NULL,
  biography TEXT NOT NULL DEFAULT '',
  mbid TEXT NOT NULL DEFAULT '',
  lastfm_url TEXT NOT NULL DEFAULT '',
  small_image_url TEXT NOT NULL DEFAULT '',
  medium_image_url TEXT NOT NULL DEFAULT '',
  large_image_url TEXT NOT NULL DEFAULT '',
  similar_json TEXT NOT NULL DEFAULT '[]',
  fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS album_info (
  album_id TEXT PRIMARY KEY NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  mbid TEXT NOT NULL DEFAULT '',
  lastfm_url TEXT NOT NULL DEFAULT '',
  small_image_url TEXT NOT NULL DEFAULT '',
  medium_image_url TEXT NOT NULL DEFAULT '',
  large_image_url TEXT NOT NULL DEFAULT '',
  fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS playlists (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  sort_name TEXT NOT NULL DEFAULT '',
  comment TEXT NOT NULL DEFAULT '',
  owner TEXT NOT NULL DEFAULT '',
  is_public INTEGER NOT NULL DEFAULT 0,
  song_count INTEGER NOT NULL DEFAULT 0,
  duration INTEGER NOT NULL DEFAULT 0,
  cover_art TEXT NOT NULL DEFAULT '',
  readonly INTEGER NOT NULL DEFAULT 1,
  valid_until TEXT,
  created_at TEXT NOT NULL DEFAULT '',
  changed_at TEXT NOT NULL DEFAULT '',
  entries_synced_at INTEGER,
  entries_changed_at TEXT,
  search_name TEXT NOT NULL DEFAULT '',
  search_text TEXT NOT NULL DEFAULT '',
  gen INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS playlists_name ON playlists (sort_name, id);
CREATE INDEX IF NOT EXISTS playlists_changed ON playlists (changed_at);
CREATE INDEX IF NOT EXISTS playlists_gen ON playlists (gen);

CREATE TABLE IF NOT EXISTS playlist_entries (
  playlist_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  song_id TEXT NOT NULL,
  PRIMARY KEY (playlist_id, position)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS playlist_entries_song ON playlist_entries (song_id);

CREATE TABLE IF NOT EXISTS genres (
  name TEXT PRIMARY KEY NOT NULL COLLATE NOCASE,
  song_count INTEGER NOT NULL DEFAULT 0,
  album_count INTEGER NOT NULL DEFAULT 0,
  search_name TEXT NOT NULL DEFAULT '',
  gen INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS genres_song_count ON genres (song_count);

CREATE TABLE IF NOT EXISTS starred (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  starred_at TEXT NOT NULL,
  PRIMARY KEY (kind, id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS starred_kind_at ON starred (kind, starred_at);

CREATE TABLE IF NOT EXISTS history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  song_id TEXT NOT NULL,
  played_at INTEGER NOT NULL,
  listened_ms INTEGER NOT NULL DEFAULT 0,
  completed INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  end_reason TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS history_played ON history (played_at);
CREATE INDEX IF NOT EXISTS history_song ON history (song_id, played_at);

CREATE TABLE IF NOT EXISTS downloads (
  song_id TEXT PRIMARY KEY NOT NULL,
  status TEXT NOT NULL,
  quality_key TEXT NOT NULL DEFAULT '',
  file_uri TEXT,
  art_uri TEXT,
  bytes INTEGER NOT NULL DEFAULT 0,
  total_bytes INTEGER,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  pinned_by_json TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS downloads_status ON downloads (status, created_at);

CREATE TABLE IF NOT EXISTS download_pins (
  kind TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (kind, ref_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS outbox (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS outbox_due ON outbox (retry_at, created_at);
CREATE INDEX IF NOT EXISTS outbox_kind ON outbox (kind, created_at);

CREATE TABLE IF NOT EXISTS lyrics_cache (
  song_id TEXT PRIMARY KEY NOT NULL,
  fetched_at INTEGER NOT NULL,
  payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS lyrics_cache_fetched ON lyrics_cache (fetched_at);
`;

// Match the complete ORDER BY expressions, directions and stable tie breakers used by list screens.
// Prefix-only indexes still leave SQLite sorting every tied artist/date/rating into a temp B-tree.
const V2 = `
DROP INDEX songs_artist;
CREATE INDEX songs_artist ON songs(sort_artist, sort_album, COALESCE(disc, 1), COALESCE(track, 1000000), id);
DROP INDEX songs_album_name;
CREATE INDEX songs_album_name ON songs(sort_album, COALESCE(disc, 1), COALESCE(track, 1000000), id);
DROP INDEX songs_album;
CREATE INDEX songs_album ON songs(album_id, COALESCE(disc, 1), COALESCE(track, 1000000), sort_title, id);
DROP INDEX songs_year;
CREATE INDEX songs_year ON songs(COALESCE(year, 0) DESC, sort_album, COALESCE(disc, 1), COALESCE(track, 1000000), id);
DROP INDEX songs_created;
CREATE INDEX songs_created ON songs(created_at DESC, sort_album, COALESCE(disc, 1), COALESCE(track, 1000000), id);
DROP INDEX songs_starred;
CREATE INDEX songs_starred ON songs(starred_at DESC, sort_title, id);
DROP INDEX songs_play_count;
CREATE INDEX songs_play_count ON songs(play_count DESC, sort_title, id);
DROP INDEX songs_played;
CREATE INDEX songs_played ON songs(played_at DESC, sort_title, id);
CREATE INDEX songs_rating ON songs(user_rating DESC, sort_title, id);
CREATE INDEX songs_duration ON songs(duration, sort_title, id);
CREATE INDEX songs_artist_popularity ON songs(play_count DESC, played_at DESC, sort_title, id);
DROP INDEX albums_name;
CREATE INDEX albums_name ON albums(sort_name, sort_artist, id);
DROP INDEX albums_artist;
CREATE INDEX albums_artist ON albums(sort_artist, COALESCE(year, 0), sort_name, id);
DROP INDEX albums_year;
CREATE INDEX albums_year ON albums(COALESCE(year, 0) DESC, sort_name, id);
DROP INDEX albums_created;
CREATE INDEX albums_created ON albums(created_at DESC, sort_name, id);
DROP INDEX albums_starred;
CREATE INDEX albums_starred ON albums(starred_at DESC, sort_name, id);
DROP INDEX albums_play_count;
CREATE INDEX albums_play_count ON albums(play_count DESC, played_at DESC, sort_name, id);
DROP INDEX albums_played;
CREATE INDEX albums_played ON albums(played_at DESC, sort_name, id);
CREATE INDEX albums_rating ON albums(user_rating DESC, sort_name, id);
DROP INDEX artists_starred;
CREATE INDEX artists_starred ON artists(starred_at DESC, sort_name, id);
DROP INDEX artists_album_count;
CREATE INDEX artists_album_count ON artists(album_count DESC, sort_name, id);
CREATE INDEX artists_rating ON artists(user_rating DESC, sort_name, id);
DROP INDEX playlists_changed;
CREATE INDEX playlists_changed ON playlists(changed_at DESC, sort_name, id);
CREATE INDEX playlists_created ON playlists(created_at DESC, sort_name, id);
CREATE INDEX playlists_song_count ON playlists(song_count DESC, sort_name, id);
CREATE INDEX playlists_duration ON playlists(duration DESC, sort_name, id);
DROP INDEX genres_song_count;
CREATE INDEX genres_song_count ON genres(song_count DESC, name);
CREATE INDEX genres_album_count ON genres(album_count DESC, name);
CREATE INDEX genres_name ON genres(search_name, name);
`;

/** Ordered migrations. Append only; never edit a shipped version. */
const V3 = `
ALTER TABLE albums ADD COLUMN min_year INTEGER;
ALTER TABLE albums ADD COLUMN max_year INTEGER;
ALTER TABLE playlists ADD COLUMN local_starred_at TEXT;
ALTER TABLE playlists ADD COLUMN local_user_rating INTEGER NOT NULL DEFAULT 0;
UPDATE albums SET min_year = COALESCE((SELECT MIN(s.year) FROM songs s WHERE s.album_id = albums.id AND s.year > 0), year),
  max_year = COALESCE((SELECT MAX(s.year) FROM songs s WHERE s.album_id = albums.id AND s.year > 0), year);
CREATE INDEX albums_by_year_asc ON albums(COALESCE(NULLIF(original_release_date, ''), CAST(max_year AS TEXT)), COALESCE(release_date, ''), sort_name, id);
CREATE INDEX albums_by_year_desc ON albums(COALESCE(NULLIF(original_release_date, ''), CAST(max_year AS TEXT)) DESC, COALESCE(release_date, '') DESC, sort_name DESC, id DESC);
CREATE INDEX artists_album_artist_name ON artists(is_album_artist, sort_name, id);
CREATE INDEX artists_album_artist_count ON artists(is_album_artist, album_count DESC, sort_name, id);
CREATE INDEX artists_album_artist_starred ON artists(is_album_artist, starred_at DESC, sort_name, id);
CREATE INDEX artists_album_artist_rating ON artists(is_album_artist, user_rating DESC, sort_name, id);
CREATE INDEX albums_reported_year ON albums(year DESC);
`;

// Old rows mix catalog and detail imports; only a fresh full sync can prove membership.
const V4 = `
CREATE TABLE mix_catalog (
  song_id TEXT PRIMARY KEY NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
  music_folder_id TEXT
);
DELETE FROM meta WHERE key = 'lastFullSyncAt';
`;

export const MIGRATIONS: readonly Migration[] = [{ version: 1, sql: V1 }, { version: 2, sql: V2 }, { version: 3, sql: V3 }, { version: 4, sql: V4 }, { version: 5, sql: SEARCH_CACHE_SQL }, { version: 6, sql: ARTWORK_CACHE_SQL }];

export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

/** Connection-level settings. Must run outside a transaction, on every connection. */
export const CONNECTION_PRAGMAS = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA temp_store = MEMORY;
`;

/** Applies pending migrations, each in its own transaction together with its user_version bump. */
export async function migrate(conn: SQLiteDatabase): Promise<number> {
  const row = await conn.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  const from = row?.user_version ?? 0;
  if (from > SCHEMA_VERSION) {
    throw new Error(`The library database was created by a newer Synthy (schema ${from}). Update the app.`);
  }
  for (const m of MIGRATIONS) {
    if (m.version <= from) continue;
    await runInTransaction(conn, async (c) => {
      await c.execAsync(m.sql);
      await c.execAsync(`PRAGMA user_version = ${m.version}`);
    });
  }
  return SCHEMA_VERSION;
}
