// Stable rowid ranges keep insertions/deletions from shifting all later search shards.
// Triggers run in the catalog write's transaction, including full-sync promotion and rollback.
export const SEARCH_SHARD_SIZE = 256;

export const SEARCH_SOURCES = [
  { kind: 'song', table: 'songs', fields: ['title', 'display_artist', 'album'] },
  { kind: 'album', table: 'albums', fields: ['name', 'display_artist'] },
  { kind: 'artist', table: 'artists', fields: ['name'] },
  { kind: 'playlist', table: 'playlists', fields: ['name', 'owner'] },
] as const;

const dirty = (kind: string, row: 'new' | 'old') => `
  INSERT INTO search_shards(kind, bucket, revision) VALUES ('${kind}', CAST((${row}.rowid - 1) / ${SEARCH_SHARD_SIZE} AS INTEGER), 1)
  ON CONFLICT(kind, bucket) DO UPDATE SET revision = revision + 1, payload = NULL, vectors = NULL;
`;

export const SEARCH_CACHE_SQL = `
CREATE TABLE search_shards (
  kind TEXT NOT NULL,
  bucket INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  payload TEXT,
  vectors BLOB,
  PRIMARY KEY(kind, bucket)
) WITHOUT ROWID;
${SEARCH_SOURCES.map(({ kind, table, fields }) => `
  INSERT INTO search_shards(kind, bucket, revision)
    SELECT '${kind}', CAST((rowid - 1) / ${SEARCH_SHARD_SIZE} AS INTEGER), 1 FROM ${table} GROUP BY 2;
  CREATE TRIGGER ${table}_search_insert AFTER INSERT ON ${table} BEGIN ${dirty(kind, 'new')} END;
  CREATE TRIGGER ${table}_search_delete AFTER DELETE ON ${table} BEGIN ${dirty(kind, 'old')} END;
  CREATE TRIGGER ${table}_search_update AFTER UPDATE OF id, ${fields.join(', ')} ON ${table}
    WHEN old.id IS NOT new.id OR ${fields.map(f => `old.${f} IS NOT new.${f}`).join(' OR ')}
    BEGIN ${dirty(kind, 'old')} END;
`).join('\n')}
`;
