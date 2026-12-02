// OpenSubsonic response types as Navidrome 0.64.2 actually sends them in JSON mode.
// Arrays may be absent when empty
// (collections arrive as `{}`), so parsers must default them to [].

export type Params = Record<string, string | number | boolean | undefined | null | (string | number)[]>;

export interface ArtistRef {
  id: string;
  name: string;
}

export interface ItemGenre {
  name: string;
}

export interface ItemDate {
  year?: number;
  month?: number;
  day?: number;
}

export interface ReplayGain {
  trackGain?: number;
  albumGain?: number;
  trackPeak?: number;
  albumPeak?: number;
  baseGain?: number;
  fallbackGain?: number;
}

export interface Contributor {
  role: string;
  subRole?: string;
  artist: ArtistRef;
}

export type ExplicitStatus = 'explicit' | 'clean' | '';

/** `Child` with mediaType "song". */
export interface Song {
  id: string;
  parent?: string;
  isDir?: boolean;
  title: string;
  album?: string;
  albumId?: string;
  artist?: string;
  artistId?: string;
  track?: number;
  discNumber?: number;
  year?: number;
  genre?: string;
  genres?: ItemGenre[];
  coverArt?: string;
  size?: number;
  contentType?: string;
  suffix?: string;
  transcodedContentType?: string;
  transcodedSuffix?: string;
  duration?: number; // seconds
  bitRate?: number; // kbps
  bitDepth?: number;
  samplingRate?: number; // Hz
  channelCount?: number;
  path?: string;
  userRating?: number;
  averageRating?: number;
  playCount?: number;
  played?: string;
  created?: string;
  starred?: string;
  type?: string;
  mediaType?: string;
  bookmarkPosition?: number; // ms in Navidrome
  bpm?: number;
  comment?: string;
  sortName?: string;
  musicBrainzId?: string;
  isrc?: string[];
  artists?: ArtistRef[];
  displayArtist?: string;
  albumArtists?: ArtistRef[];
  displayAlbumArtist?: string;
  contributors?: Contributor[];
  displayComposer?: string;
  moods?: string[];
  replayGain?: ReplayGain;
  explicitStatus?: ExplicitStatus;
}

export interface DiscTitle {
  disc: number;
  title: string;
  coverArt?: string;
}

export interface Album {
  id: string;
  name: string;
  artist?: string;
  artistId?: string;
  coverArt?: string;
  songCount: number;
  duration: number;
  playCount?: number;
  created: string;
  starred?: string;
  year?: number;
  genre?: string;
  played?: string;
  userRating?: number;
  averageRating?: number;
  genres?: ItemGenre[];
  musicBrainzId?: string;
  isCompilation?: boolean;
  sortName?: string;
  discTitles?: DiscTitle[];
  originalReleaseDate?: ItemDate;
  releaseDate?: ItemDate;
  releaseTypes?: string[];
  recordLabels?: { name: string }[];
  moods?: string[];
  artists?: ArtistRef[];
  displayArtist?: string;
  explicitStatus?: ExplicitStatus;
  version?: string;
  song?: Song[];
}

export interface Artist {
  id: string;
  name: string;
  coverArt?: string;
  artistImageUrl?: string;
  albumCount?: number;
  starred?: string;
  userRating?: number;
  averageRating?: number;
  musicBrainzId?: string;
  sortName?: string;
  roles?: string[];
  album?: Album[];
}

export interface ArtistIndex {
  name: string;
  artist?: Artist[];
}

export interface ArtistsResponse {
  index?: ArtistIndex[];
  lastModified: number;
  ignoredArticles: string;
}

export interface ArtistInfo2 {
  biography?: string;
  musicBrainzId?: string;
  lastFmUrl?: string;
  smallImageUrl?: string;
  mediumImageUrl?: string;
  largeImageUrl?: string;
  similarArtist?: Artist[];
}

export interface AlbumInfo {
  notes?: string;
  musicBrainzId?: string;
  lastFmUrl?: string;
  smallImageUrl?: string;
  mediumImageUrl?: string;
  largeImageUrl?: string;
}

export interface Genre {
  value: string;
  songCount: number;
  albumCount: number;
}

export interface MusicFolder {
  id: number;
  name: string;
}

export interface Playlist {
  id: string;
  name: string;
  comment?: string;
  owner?: string;
  public?: boolean;
  songCount: number;
  duration: number;
  created: string;
  changed: string;
  coverArt?: string;
  readonly?: boolean;
  validUntil?: string;
  entry?: Song[];
}

export type AlbumListType =
  | 'random'
  | 'newest'
  | 'recent'
  | 'frequent'
  | 'highest'
  | 'alphabeticalByName'
  | 'alphabeticalByArtist'
  | 'starred'
  | 'byYear'
  | 'byGenre';

export interface SearchResult3 {
  artist: Artist[];
  album: Album[];
  song: Song[];
}

export interface Starred2 {
  artist: Artist[];
  album: Album[];
  song: Song[];
}

export interface LyricsLine {
  start?: number; // ms
  value: string;
}

export interface StructuredLyrics {
  displayArtist?: string;
  displayTitle?: string;
  kind?: 'main' | 'translation' | 'pronunciation';
  lang: string;
  synced: boolean;
  offset?: number; // ms; positive = show sooner
  line: LyricsLine[];
}

export interface PlayQueueByIndex {
  entry?: Song[];
  currentIndex?: number;
  position?: number; // ms
  username: string;
  changed: string;
  changedBy: string;
}

export interface PlayQueue {
  entry?: Song[];
  current?: string;
  position?: number; // ms
  username: string;
  changed: string;
  changedBy: string;
}

export interface NowPlayingEntry extends Song {
  username: string;
  minutesAgo: number;
  playerId: number;
  playerName?: string;
  state?: 'starting' | 'playing' | 'paused';
  positionMs?: number;
  playbackRate?: number;
}

export interface Share {
  id: string;
  url: string;
  description?: string;
  username: string;
  created: string;
  expires?: string;
  lastVisited?: string;
  visitCount: number;
  entry?: Song[];
}

export interface ScanStatus {
  scanning: boolean;
  count: number;
  folderCount?: number;
  lastScan?: string;
  error?: string;
  scanType?: 'full' | 'quick';
  elapsedTime?: number; // ns
}

export interface User {
  username: string;
  email?: string;
  scrobblingEnabled: boolean;
  maxBitRate?: number;
  adminRole: boolean;
  settingsRole: boolean;
  downloadRole: boolean;
  uploadRole: boolean;
  playlistRole: boolean;
  coverArtRole: boolean;
  commentRole: boolean;
  podcastRole: boolean;
  streamRole: boolean;
  jukeboxRole: boolean;
  shareRole: boolean;
  videoConversionRole: boolean;
  folder?: number[];
}

export interface InternetRadioStation {
  id: string;
  name: string;
  streamUrl: string;
  homePageUrl?: string;
  coverArt?: string;
}

export interface Bookmark {
  entry: Song;
  position?: number; // ms
  username: string;
  comment: string;
  created: string;
  changed: string;
}

export interface OpenSubsonicExtension {
  name: string;
  versions: number[];
}

export interface StreamDetails {
  protocol?: string;
  container?: string;
  codec?: string;
  audioChannels?: number;
  audioBitrate?: number; // bps
  audioProfile?: string;
  audioSamplerate?: number;
  audioBitdepth?: number;
}

/** OpenSubsonic transcoding v1 ClientInfo, with bitrates in bits per second. */
export interface ClientInfo {
  name: string;
  platform: string;
  maxAudioBitrate?: number;
  maxTranscodingAudioBitrate?: number;
  directPlayProfiles?: { containers: string[]; audioCodecs: string[]; protocols: ('http' | 'hls')[]; maxAudioChannels?: number }[];
  transcodingProfiles?: { container: string; audioCodec: string; protocol: 'http' | 'hls'; maxAudioChannels?: number }[];
  codecProfiles?: { type: 'AudioCodec'; name: string; limitations?: {
    name: 'audioChannels' | 'audioBitrate' | 'audioProfile' | 'audioSamplerate' | 'audioBitdepth';
    comparison: 'Equals' | 'NotEquals' | 'LessThanEqual' | 'GreaterThanEqual';
    values: string[]; required: boolean;
  }[] }[];
}

export interface TranscodeDecision {
  canDirectPlay: boolean;
  canTranscode: boolean;
  transcodeReason?: string[];
  errorReason?: string;
  transcodeParams?: string;
  sourceStream?: StreamDetails;
  transcodeStream?: StreamDetails;
}

export interface JukeboxStatus {
  currentIndex: number;
  playing: boolean;
  gain: number;
  position: number; // s
}

export interface JukeboxPlaylist extends JukeboxStatus {
  entry?: Song[];
}

/** Envelope fields present on every response. */
export interface SubsonicEnvelope {
  status: 'ok' | 'failed';
  version: string;
  type?: string;
  serverVersion?: string;
  openSubsonic?: boolean;
  error?: { code: number; message: string };
}

// ---------------------------------------------------------------------------
// Client-side types (additive; owned by the api module)

/**
 * A signed-in account. `salt`/`token` are the Subsonic token-auth pair (from
 * Navidrome `/auth/login` or md5(password + salt)); the password is never stored.
 */
export interface Account {
  /** First 16 hex chars of sha256(baseUrl + "\0" + username). Stable across password changes. */
  id: string;
  /** Normalized base URL: scheme + host[:port] + optional base path, no trailing slash. */
  baseUrl: string;
  username: string;
  salt: string;
  token: string;
  serverType: string;
  serverVersion: string;
  openSubsonic: boolean;
  /** OpenSubsonic extensions advertised by the server: name -> versions. */
  extensions: Record<string, number[]>;
  isAdmin?: boolean;
  displayName?: string;
}

/** Result of an unauthenticated server probe (`ping` without credentials). */
export interface ProbeResult {
  ok: boolean;
  type?: string;
  serverVersion?: string;
  openSubsonic?: boolean;
  normalizedUrl: string;
  /** User-facing, redacted error text when `ok` is false. */
  error?: string;
}

/** Navidrome `POST /auth/login` response (only the fields Beatly reads). */
export interface NavidromeLoginResponse {
  id?: string;
  name?: string;
  username?: string;
  isAdmin?: boolean;
  subsonicSalt?: string;
  subsonicToken?: string;
  avatar?: string;
}
