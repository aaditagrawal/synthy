// Pure player types shared by the queue model, the controller and the UI. No React Native imports here so
// bun tests can load every pure module that depends on these.

/** A queue slot. Repeated songs are distinct occurrences (prior-art a.13.1). */
export interface QueueItem {
  occurrenceId: string;
  songId: string;
  /** Optional id of the context the item was added from (album id, playlist id, …). */
  contextId?: string;
  source?: 'server' | 'library';
  provenance?: import('../mixes/radio').RecommendationProvenance;
  label?: string;
  detail?: string;
}

export type RepeatMode = 'off' | 'all' | 'one';

export type PlayContextKind =
  | 'album'
  | 'playlist'
  | 'artist'
  | 'liked'
  | 'library'
  | 'search'
  | 'mix'
  | 'radio'
  | 'genre'
  | 'downloads'
  | 'queue';

/** Shown as "Playing from <title>". */
export interface PlayContext {
  kind: PlayContextKind;
  id?: string;
  title: string;
}

/** Where the bytes of the current item come from. */
export type PlaybackSourceKind = 'downloaded' | 'original' | 'transcoded';

/** How a seek is executed for the current item. */
export type SeekMode =
  /** Native seek (local file or raw stream with Range support). */
  | 'native'
  /** Transcoded stream: restart the transcode at `timeOffset` (OpenSubsonic transcodeOffset). */
  | 'offset'
  /** Transcoded stream on a server without transcodeOffset: not seekable. */
  | 'none';

export interface PlaybackQualityInfo {
  source: PlaybackSourceKind;
  /** Codec / container label for the bytes actually played (e.g. "FLAC", "Opus", "MP3"). */
  codec: string | null;
  /** kbps; for transcodes this is the requested ceiling, for originals the file bitrate. */
  bitrate: number | null;
  /** Hz; cleared for transcodes because the output rate is decided by the server. */
  sampleRate: number | null;
  bitDepth: number | null;
}

export interface SleepTimerState {
  endsAt: number | null;
  endOfTrack: boolean;
}

/** A remote (server-saved) play queue that is newer than the local one. */
export interface RemoteQueueOffer {
  songIds: string[];
  index: number;
  positionSec: number;
  changedBy: string;
  changedAt: string;
}

/** Live (internet radio) stream state; the queue is paused while a station plays. */
export interface LiveStream {
  id: string;
  name: string;
  homePageUrl?: string;
}
