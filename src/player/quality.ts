// Pure playback-quality helpers: does a request transcode, how a seek must work, ReplayGain volume and the
// quality facts shown in the player. No React Native imports.

import type { ReplayGain } from '../api/types';
import type { StreamQuality } from '../api/urls';
import type { PlaybackQualityInfo, PlaybackSourceKind, SeekMode } from './types';

export interface SongFacts {
  suffix: string;
  /** kbps, 0 when unknown. */
  bitRate: number;
  samplingRate: number;
  bitDepth: number;
  contentType?: string;
}

/**
 * Navidrome 0.64 stream resolution: an explicit format is honoured unless it equals the file's suffix and the
 * ceiling is at least the file bitrate, in which case the raw file is served (opensubsonic §3.6).
 */
export function requestTranscodes(song: Pick<SongFacts, 'suffix' | 'bitRate'>, q: StreamQuality): boolean {
  if (q.kind === 'original') return false;
  const suffix = song.suffix.trim().toLowerCase();
  return !(suffix === q.format && q.maxBitRate >= (song.bitRate > 0 ? song.bitRate : 0));
}

/** Seeks: native for local files and raw streams; transcodes restart at `timeOffset` when advertised. */
export function seekModeFor(kind: PlaybackSourceKind, transcodeOffset: boolean): SeekMode {
  if (kind !== 'transcoded') return 'native';
  return transcodeOffset ? 'offset' : 'none';
}

/** Short id of the bytes a slot plays; a change means the native item must be recreated. */
export function variantKey(kind: PlaybackSourceKind, q: StreamQuality): string {
  if (kind === 'downloaded') return 'file';
  if (kind === 'original' || q.kind === 'original') return 'raw';
  return `${q.format}:${q.maxBitRate}`;
}

const CODEC_LABELS: Record<string, string> = {
  flac: 'FLAC',
  mp3: 'MP3',
  opus: 'Opus',
  ogg: 'Ogg Vorbis',
  oga: 'Ogg Vorbis',
  m4a: 'AAC',
  mp4: 'AAC',
  aac: 'AAC',
  alac: 'ALAC',
  wav: 'WAV',
  aiff: 'AIFF',
  aif: 'AIFF',
  wv: 'WavPack',
  ape: "Monkey's Audio",
  dsf: 'DSD',
  dff: 'DSD',
  wma: 'WMA',
};

export function codecLabel(suffixOrFormat: string): string | null {
  const k = suffixOrFormat.trim().toLowerCase();
  if (!k) return null;
  return CODEC_LABELS[k] ?? k.toUpperCase();
}

/**
 * Facts for the quality sheet. Originals and downloads of the original report the file's facts; a transcode
 * reports the requested codec and ceiling and clears the sample rate and bit depth (server decides those).
 * A download saved as a transcode keeps only what the request proves.
 */
export function qualityInfo(
  song: SongFacts,
  kind: PlaybackSourceKind,
  q: StreamQuality,
): PlaybackQualityInfo {
  const transcoded = kind === 'transcoded' || (kind === 'downloaded' && q.kind === 'transcode' && requestTranscodes(song, q));
  if (transcoded && q.kind === 'transcode') {
    return { source: kind, codec: codecLabel(q.format), bitrate: q.maxBitRate > 0 ? q.maxBitRate : null, sampleRate: null, bitDepth: null };
  }
  return {
    source: kind,
    codec: codecLabel(song.suffix),
    bitrate: song.bitRate > 0 ? song.bitRate : null,
    sampleRate: song.samplingRate > 0 ? song.samplingRate : null,
    bitDepth: song.bitDepth > 0 ? song.bitDepth : null,
  };
}

export type ReplayGainMode = 'off' | 'track' | 'album';

/**
 * Linear volume for ReplayGain: 10^(gain/20), limited by the peak (no clipping) and never above 1.0 since the
 * native player cannot boost. Missing tags fall back to the other mode, then to `fallbackGain`, then to 1.0.
 */
export function replayGainVolume(rg: ReplayGain | null | undefined, mode: ReplayGainMode): number {
  if (mode === 'off' || !rg) return 1;
  const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const primary = mode === 'album' ? rg.albumGain : rg.trackGain;
  const secondary = mode === 'album' ? rg.trackGain : rg.albumGain;
  const gain = finite(primary) ? primary : finite(secondary) ? secondary : finite(rg.fallbackGain) ? rg.fallbackGain : null;
  if (gain === null) return 1;
  const peak = mode === 'album' ? (finite(rg.albumPeak) ? rg.albumPeak : rg.trackPeak) : finite(rg.trackPeak) ? rg.trackPeak : rg.albumPeak;
  let v = 10 ** (gain / 20);
  if (finite(peak) && peak > 0) v = Math.min(v, 1 / peak);
  return Math.max(0, Math.min(1, v));
}
