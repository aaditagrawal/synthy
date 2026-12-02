// Pure model for the Now Playing output/quality sheet.
// It describes what Synthy *requested* and what the file *is*; it never claims more than the
// inputs prove (prior-art §0 rules 17/18).

import { codecLabel, fileExtension, formatBitDepth, formatBitrate, formatChannels, formatSampleRate } from './format';

export type QualityPresetKey = 'original' | 'opus160' | 'opus128' | 'mp3_320' | 'mp3_192' | 'mp3_128';

export type ParsedPreset = { kind: 'original' } | { kind: 'transcode'; format: 'opus' | 'mp3' | 'aac'; maxBitRate: number };

/** Settings preset key -> stream request shape (mirrors src/api/urls StreamQuality). Unknown keys fall back to original. */
export function parsePreset(key: string | null | undefined): ParsedPreset {
  const m = /^(opus|mp3|aac)_?(\d{2,4})$/.exec((key ?? '').toLowerCase());
  if (!m) return { kind: 'original' };
  return { kind: 'transcode', format: m[1] as 'opus' | 'mp3' | 'aac', maxBitRate: Number(m[2]) };
}

export function presetLabel(key: string | null | undefined): string {
  const p = parsePreset(key);
  if (p.kind === 'original') return 'Original';
  return `${codecLabel(p.format)} ${p.maxBitRate} kbps`;
}

export interface QualitySong {
  suffix?: string | null;
  contentType?: string | null;
  bitRate?: number | null;
  samplingRate?: number | null;
  bitDepth?: number | null;
  channelCount?: number | null;
  /** Present when the server's player profile forces a transcode for this client. */
  transcodedSuffix?: string | null;
}

/** Facts the player reports about the bytes it is playing (src/player PlaybackQualityInfo). */
export interface PlayedFacts {
  source: 'downloaded' | 'original' | 'transcoded';
  codec: string | null;
  /** kbps; for transcodes the requested ceiling. */
  bitrate: number | null;
  sampleRate: number | null;
  bitDepth: number | null;
}

export interface QualityInput {
  song: QualitySong;
  /** When present, the player's own report wins over inference from settings. */
  played?: PlayedFacts | null;
  /** file:// URI of a READY download, if any. */
  localFile: string | null;
  /** Stream preset for the current network (Wi-Fi vs cellular setting). */
  streamPreset: string | null | undefined;
  network: 'wifi' | 'cellular' | 'ethernet' | 'other' | 'none' | 'unknown';
}

export type SourceKind = 'Downloaded' | 'Original' | 'Transcoded';

export interface QualityRow {
  label: string;
  value: string;
}

export interface QualityInfo {
  source: SourceKind;
  /** One-line summary shown under the sheet title, e.g. "FLAC · 44.1 kHz · 16-bit". */
  headline: string;
  rows: QualityRow[];
  /** Honest caveat lines (e.g. what a transcode means for seeking). */
  notes: string[];
}

function join(parts: (string | null | undefined)[]): string {
  return parts.filter((p): p is string => !!p).join(' · ');
}

function networkLabel(n: QualityInput['network']): string | null {
  switch (n) {
    case 'wifi':
      return 'Wi-Fi';
    case 'cellular':
      return 'Mobile data';
    case 'ethernet':
      return 'Ethernet';
    case 'none':
      return 'Offline';
    default:
      return null;
  }
}

const SOURCE_LABEL: Record<PlayedFacts['source'], SourceKind> = {
  downloaded: 'Downloaded',
  original: 'Original',
  transcoded: 'Transcoded',
};

/** Rows from the player's report of what is actually playing. */
function describePlayed(p: PlayedFacts, song: QualitySong, network: QualityInput['network']): QualityInfo {
  const source = SOURCE_LABEL[p.source];
  const fileFacts = join([
    codecLabel(song.suffix, song.contentType),
    formatBitrate(song.bitRate),
    formatSampleRate(song.samplingRate),
    formatBitDepth(song.bitDepth),
    formatChannels(song.channelCount),
  ]);
  const isTranscode = p.sampleRate == null && p.bitDepth == null && p.codec != null && p.codec !== codecLabel(song.suffix);
  const playing =
    p.source === 'transcoded' || isTranscode
      ? join([p.codec, p.bitrate ? `up to ${p.bitrate} kbps` : null])
      : join([p.codec, formatBitrate(p.bitrate), formatSampleRate(p.sampleRate), formatBitDepth(p.bitDepth)]);
  const rows: QualityRow[] = [{ label: 'Source', value: source }];
  if (playing) rows.push({ label: p.source === 'downloaded' ? 'Saved file' : 'Playing', value: playing });
  if ((p.source === 'transcoded' || isTranscode) && fileFacts) rows.push({ label: 'Original file', value: fileFacts });
  const net = networkLabel(network);
  if (p.source !== 'downloaded' && net) rows.push({ label: 'Streaming over', value: net });
  rows.push({ label: 'Output', value: 'This device' });
  const notes: string[] = [];
  if (p.source === 'downloaded') notes.push('Plays from storage on this device. No network needed.');
  else if (p.source === 'original') notes.push('Streams the original file without transcoding.');
  else {
    notes.push('Navidrome converts the file while it streams. If the source already fits the limit, the server may send it unchanged.');
    notes.push('Seeking can wait until the converted stream is cached on the server.');
  }
  const headline = p.source === 'transcoded' ? join([p.codec, p.bitrate ? `${p.bitrate} kbps` : null, 'Transcoded']) : playing || source;
  return { source, headline, rows, notes };
}

export function describeQuality(input: QualityInput): QualityInfo {
  const { song, localFile } = input;
  if (input.played) return describePlayed(input.played, song, input.network);
  const fileCodec = codecLabel(song.suffix, song.contentType);
  const fileFacts = join([
    fileCodec,
    formatBitrate(song.bitRate),
    formatSampleRate(song.samplingRate),
    formatBitDepth(song.bitDepth),
    formatChannels(song.channelCount),
  ]);
  const rows: QualityRow[] = [];
  const notes: string[] = [];

  if (localFile) {
    const ext = fileExtension(localFile);
    const originalExt = (song.suffix ?? '').toLowerCase();
    const sameAsOriginal = !ext || !originalExt || ext === originalExt;
    rows.push({ label: 'Source', value: 'Downloaded' });
    rows.push({ label: 'Saved file', value: sameAsOriginal ? 'Original quality' : (codecLabel(ext) ?? ext ?? 'Unknown') });
    if (fileFacts) rows.push({ label: 'Original file', value: fileFacts });
    rows.push({ label: 'Output', value: 'This device' });
    notes.push('Plays from storage on this device. No network needed.');
    return {
      source: 'Downloaded',
      headline: sameAsOriginal ? fileFacts || 'Downloaded' : join([codecLabel(ext), 'Downloaded']),
      rows,
      notes,
    };
  }

  const preset = parsePreset(input.streamPreset);
  const net = networkLabel(input.network);
  const serverForced = !!song.transcodedSuffix && song.transcodedSuffix.toLowerCase() !== (song.suffix ?? '').toLowerCase();

  if (preset.kind === 'original' && !serverForced) {
    rows.push({ label: 'Source', value: 'Original' });
    if (fileFacts) rows.push({ label: 'File', value: fileFacts });
    if (net) rows.push({ label: 'Streaming over', value: net });
    rows.push({ label: 'Output', value: 'This device' });
    notes.push('Streams the original file without transcoding.');
    return { source: 'Original', headline: fileFacts || 'Original', rows, notes };
  }

  rows.push({ label: 'Source', value: 'Transcoded' });
  if (preset.kind === 'transcode') {
    rows.push({ label: 'Requested', value: `${codecLabel(preset.format)} up to ${preset.maxBitRate} kbps` });
  } else if (serverForced) {
    rows.push({ label: 'Server format', value: codecLabel(song.transcodedSuffix) ?? String(song.transcodedSuffix) });
  }
  if (fileFacts) rows.push({ label: 'Original file', value: fileFacts });
  if (net) rows.push({ label: 'Streaming over', value: net });
  rows.push({ label: 'Output', value: 'This device' });
  if (serverForced && preset.kind === 'original') {
    notes.push('Your Navidrome player settings transcode this client. Change them in Navidrome to stream originals.');
  } else {
    notes.push(
      'Navidrome converts the file while it streams. If the source already fits the limit, the server may send it unchanged.',
    );
    notes.push('Seeking can wait until the converted stream is cached on the server.');
  }
  const headline =
    preset.kind === 'transcode'
      ? join([codecLabel(preset.format), `${preset.maxBitRate} kbps`, 'Transcoded'])
      : join([codecLabel(song.transcodedSuffix), 'Transcoded']);
  return { source: 'Transcoded', headline, rows, notes };
}
