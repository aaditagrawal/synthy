// Resolves the playable source for a song (prior-art a.13.10): a READY download first, else a stream at the
// quality the settings pick for the current connection. URLs carry credentials, so they are built here at the
// last moment and only handed to the native player; nothing here is persisted or logged.

import { Platform } from 'react-native';

import type { Account } from '../api/types';
import { coverArtUrl, streamUrl, type StreamQuality } from '../api/urls';
import { artworkCacheSuffix, cachedArtworkUri } from '../artwork/runtime';
import type { SongRow } from '../db/types';
import { downloads, useDownloadsStore } from '../downloads/manager';
import { isOfflineNow, useNetwork } from '../downloads/network';
import { streamIsVerified, verifyStreamEndpoint } from '../downloads/mediaVerification';
import { parseQualityKey } from '../downloads/policy';
import { getAccount } from '../state/session';
import { qualityFor, streamPresetFor, useSettings } from '../state/settings';
import { requestTranscodes, seekModeFor, variantKey } from './quality';
import { cacheMedia, peekMedia } from './mediaCache';
import { isPlaybackCached } from './nativeNetwork';
import type { PlaybackSourceKind, SeekMode } from './types';
import { usePlayerStore } from './store';

export interface ResolvedSource {
  uri: string;
  kind: PlaybackSourceKind;
  /** The rendition requested from the server (`original` for downloads saved as originals or unknown). */
  quality: StreamQuality;
  variant: string;
  seekMode: SeekMode;
  /** Start of the stream in the song's timeline (transcode restarted with `timeOffset`). */
  offsetSec: number;
  /** Every byte is in the native playback cache, so the stream plays without a connection. */
  cached?: boolean;
  /** A nonzero seek into a rendition that may be passed through needs a complete file. */
  stageForSeek?: boolean;
}

/** Ogg Opus is not decodable by AVPlayer; iOS gets MP3 for Opus presets. */
export const OPUS_SUPPORTED = Platform.OS !== 'ios';

/** Quality for streaming right now (cellular uses its own preset). */
export function currentStreamQuality(): StreamQuality {
  const settings = useSettings.getState();
  const net = useNetwork.getState();
  const cellular = net.type === 'cellular' || net.metered === true;
  return qualityFor(streamPresetFor(settings, cellular), { opusSupported: OPUS_SUPPORTED });
}

/** Whether the song can play at all right now (offline, only downloads and fully cached streams). */
export function isPlayable(songId: string): boolean {
  return isSongPlayable({ id: songId, suffix: '', bitRate: 0 });
}

/** isPlayable with the song's format facts, so a cached transcode is found too. */
export function isSongPlayable(song: Pick<SongRow, 'id' | 'suffix' | 'bitRate'>): boolean {
  if (downloads.localFileFor(song.id)) return true;
  return !isOfflineNow() || !!cachedStream(song, getAccount());
}

/**
 * A stream already cached in full plays offline from the same URL identity it was streamed with.
 * Only directly verified streams reach the native cache; private staged files never do.
 */
function cachedStream(song: Pick<SongRow, 'id' | 'suffix' | 'bitRate'>, account: Account | null): ResolvedSource | null {
  if (!account) return null;
  const settings = useSettings.getState();
  for (const preset of new Set([settings.streamQualityWifi, settings.streamQualityCellular])) {
    const quality = qualityFor(preset, { opusSupported: OPUS_SUPPORTED });
    const kind: PlaybackSourceKind = requestTranscodes(song, quality) ? 'transcoded' : 'original';
    const uri = kind === 'original' ? streamUrl(account, song.id, { kind: 'original' }) : streamUrl(account, song.id, quality);
    if (isPlaybackCached(uri)) {
      return { uri, kind, quality, variant: variantKey(kind, quality), seekMode: 'native', offsetSec: 0, cached: true };
    }
  }
  return null;
}

function suffixOfUri(uri: string): string {
  const path = uri.split('?')[0];
  const dot = path.lastIndexOf('.');
  const slash = path.lastIndexOf('/');
  return dot > slash ? path.slice(dot + 1).toLowerCase() : '';
}

/**
 * Builds the source for a song. Returns null when the song cannot be played (Offline mode without a download,
 * or signed out). `timeOffsetSec` restarts a transcode at that position (only meaningful for transcodes).
 */
export function resolveSource(
  song: Pick<SongRow, 'id' | 'suffix' | 'bitRate'>,
  opts: { timeOffsetSec?: number; account?: Account | null } = {},
): ResolvedSource | null {
  const local = downloads.localFileFor(song.id);
  if (local) {
    // A download is either the original file or a transcode; its extension tells which (never guessed).
    const ext = suffixOfUri(local);
    const isOriginal = !ext || ext === song.suffix.toLowerCase();
    const saved = useDownloadsStore.getState();
    const qualityKey = saved.accountId === getAccount()?.id ? saved.entries[song.id]?.qualityKey : undefined;
    const quality: StreamQuality = qualityKey ? parseQualityKey(qualityKey) : isOriginal
      ? { kind: 'original' }
      : { kind: 'transcode', format: ext === 'mp3' ? 'mp3' : ext === 'opus' || ext === 'ogg' ? 'opus' : 'aac', maxBitRate: 0 };
    return { uri: local, kind: 'downloaded', quality, variant: 'file', seekMode: 'native', offsetSec: 0 };
  }
  if (isOfflineNow()) return cachedStream(song, opts.account ?? getAccount());
  const account = opts.account ?? getAccount();
  if (!account) return null;
  const quality = currentStreamQuality();
  const kind: PlaybackSourceKind = requestTranscodes(song, quality) ? 'transcoded' : 'original';
  // Navidrome ignores timeOffset on same-format passthrough. Without a suffix we
  // cannot tell which bytes it will send, so seek in the full requested rendition.
  const stageForSeek = kind === 'transcoded' && (opts.timeOffsetSec ?? 0) > 0 && !song.suffix.trim();
  const seekMode = stageForSeek ? 'native' : seekModeFor(kind, !!account.extensions.transcodeOffset);
  const offsetSec = kind === 'transcoded' && seekMode === 'offset' ? Math.max(0, Math.floor(opts.timeOffsetSec ?? 0)) : 0;
  const uri =
    kind === 'original'
      ? streamUrl(account, song.id, { kind: 'original' })
      : streamUrl(account, song.id, quality, offsetSec > 0 ? { timeOffsetSec: offsetSec } : undefined);
  const src: ResolvedSource = { uri, kind, quality, variant: variantKey(kind, quality), seekMode, offsetSec };
  if (stageForSeek) {
    if (isPlaybackCached(uri)) src.cached = true;
    else src.stageForSeek = true;
  }
  return src;
}

export function sourceCacheKey(songId: string, src: ResolvedSource, accountId: string): string {
  return `${accountId}:song:${songId}:${src.variant}`;
}

const explained = new Set<string>();
/** Query-authenticated playback needs a guarded probe of the stream endpoint. */
export async function prepareSource(songId: string, src: ResolvedSource, account: Account, forcePrivate = false): Promise<ResolvedSource | null> {
  if (src.kind === 'downloaded' || src.cached) return src;
  if (isOfflineNow()) return null;
  const stage = forcePrivate || src.stageForSeek;
  const verified = stage ? false : await verifyStreamEndpoint(account, songId);
  if (verified) return src;
  // The server was unreachable. Staging the whole file over the same connection cannot help;
  // the controller waits for the connection and tries again.
  if (verified === null || isOfflineNow() || getAccount() !== account) return null;
  const noticeKey = `${account.id}\0${account.baseUrl}`;
  if (!stage && !explained.has(noticeKey)) {
    explained.add(noticeKey);
    usePlayerStore.setState({ mediaNotice: 'This server could not verify direct media access. Songs will download privately before playback.' });
  }
  const key = sourceCacheKey(songId, src, account.id);
  const quality: StreamQuality = src.kind === 'original' ? { kind: 'original' } : src.quality;
  const uri = await cacheMedia(key, streamUrl(account, songId, quality), 'audio', account.id);
  return uri ? { ...src, uri, seekMode: 'native', offsetSec: 0 } : null;
}

export function preparedSource(songId: string, src: ResolvedSource, accountId: string): ResolvedSource | null {
  if (src.kind === 'downloaded' || src.cached) return src;
  if (isOfflineNow()) return null;
  const account = getAccount();
  if (!src.stageForSeek && account?.id === accountId && streamIsVerified(account)) return src;
  const uri = peekMedia(sourceCacheKey(songId, src, accountId));
  return uri ? { ...src, uri, seekMode: 'native', offsetSec: 0 } : null;
}

/** Only private files may enter native artwork metadata. */
export function artworkFor(coverArt: string): string | undefined {
  if (!coverArt) return undefined;
  const current = getAccount();
  const refreshed = current ? cachedArtworkUri(current.id, coverArt) : null;
  if (refreshed) return refreshed;
  const local = downloads.localArtFor(coverArt);
  if (local?.startsWith('file://')) return local;
  const account = getAccount();
  return account ? peekMedia(`${account.id}:cover:${coverArt}:${artworkCacheSuffix(account.id, coverArt)}`) : undefined;
}

export async function prepareArtwork(coverArt: string): Promise<string | undefined> {
  const local = artworkFor(coverArt);
  if (local || !coverArt || isOfflineNow()) return local;
  const account = getAccount();
  const revision = account ? artworkCacheSuffix(account.id, coverArt) : '';
  return account ? cacheMedia(`${account.id}:cover:${coverArt}:${revision}`, coverArtUrl(account, coverArt, 600, undefined, revision), 'image', account.id) : undefined;
}
