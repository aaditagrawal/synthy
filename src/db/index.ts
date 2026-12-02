// Public surface of the library database module. App code imports from '@/db' (or the specific
// file). Pure consumers that must run under `bun test` should import from './core' and './repo/*'
// directly, because this barrel pulls in expo-sqlite and React.
export * from './database';
// Other row types are also re-exported by their repository; name only the types unique here.
export type { ArtistRef, ReplayGain, SongExtras, DiscTitleRow, LibraryCounts } from './types';
export { normalizeText, sortKey } from './text';

export * from './repo/albums';
export * from './repo/annotations';
export * from './repo/artists';
export * from './repo/downloads';
export * from './repo/genres';
export * from './repo/history';
export * from './repo/lyrics';
export { getMeta, getSyncMeta, isLibrarySynced, setMeta, type MetaKey, type SyncMeta } from './repo/meta';
export * from './repo/outbox';
export * from './repo/playlists';
export * from './repo/search';
export {
  albumsByGenre,
  libraryCounts,
  likedSongs,
  mostPlayedAlbums,
  randomAlbums,
  recentlyAddedAlbums,
  recentlyPlayedAlbums,
  starredAlbums,
  starredArtists,
  type LikedSort,
} from './repo/shelves';
export * from './repo/songs';

export * from './sync';
export * from './hooks';
