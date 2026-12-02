import { describe, expect, test } from 'bun:test';

import {
  codecLabel,
  fileExtension,
  formatBitrate,
  formatBytes,
  formatClock,
  formatDate,
  formatGain,
  formatLongDuration,
  formatSampleRate,
  groupThousands,
} from './format';
import {
  activeIndexAt,
  alignLayer,
  defaultShareSelection,
  lineState,
  MAX_SHARE_LINES,
  inlineLyric,
  langLabel,
  lyricsVariants,
  pickLayers,
  pickLayersWith,
  shareCaption,
  shareTexts,
  toggleShareLine,
  type LyricsDocLike,
} from './lyricsView';
import { describeQuality, parsePreset, presetLabel } from './quality';
import {
  defaultQueuePlaylistName,
  dragTarget,
  formatRate,
  moveItem,
  previous,
  queueSongIds,
  shiftForRow,
  sleepRemaining,
  upcoming,
} from './queueOps';
import { buildSongInfo, groupContributors, mergeFacts } from './songInfo';

describe('format', () => {
  test('clock', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(84.9)).toBe('1:24');
    expect(formatClock(230)).toBe('3:50');
    expect(formatClock(3725)).toBe('1:02:05');
    expect(formatClock(Number.NaN)).toBe('0:00');
    expect(formatClock(-5)).toBe('0:00');
  });
  test('numbers and units', () => {
    expect(groupThousands(1411)).toBe('1,411');
    expect(groupThousands(1234567)).toBe('1,234,567');
    expect(groupThousands(999)).toBe('999');
    expect(formatBitrate(1411)).toBe('1,411 kbps');
    expect(formatBitrate(0)).toBeNull();
    expect(formatSampleRate(44100)).toBe('44.1 kHz');
    expect(formatSampleRate(48000)).toBe('48 kHz');
    expect(formatSampleRate(undefined)).toBeNull();
    expect(formatBytes(35_860_000)).toBe('34.2 MB');
    expect(formatBytes(0)).toBeNull();
    expect(formatGain(-6.2)).toBe('−6.20 dB');
    expect(formatGain(1.5)).toBe('+1.50 dB');
    expect(formatLongDuration(3900)).toBe('1 hr 5 min');
    expect(formatLongDuration(2520)).toBe('42 min');
  });
  test('dates ignore Go zero time', () => {
    expect(formatDate('0001-01-01T00:00:00Z')).toBeNull();
    expect(formatDate('not a date')).toBeNull();
    expect(formatDate('2026-10-25T12:00:00')).toBe('Oct 25, 2026');
  });
  test('codec and extension', () => {
    expect(codecLabel('flac')).toBe('FLAC');
    expect(codecLabel('opus')).toBe('Opus');
    expect(codecLabel('xyz')).toBe('XYZ');
    expect(codecLabel('', 'audio/mpeg')).toBe('MP3');
    expect(codecLabel(undefined, undefined)).toBeNull();
    expect(fileExtension('file:///data/beatly/a/music/abc.flac')).toBe('flac');
    expect(fileExtension('file:///data/beatly/a/music/abc')).toBeNull();
  });
});

describe('quality', () => {
  const song = { suffix: 'flac', contentType: 'audio/flac', bitRate: 1411, samplingRate: 44100, bitDepth: 16, channelCount: 2 };
  test('parsePreset', () => {
    expect(parsePreset('original')).toEqual({ kind: 'original' });
    expect(parsePreset('opus160')).toEqual({ kind: 'transcode', format: 'opus', maxBitRate: 160 });
    expect(parsePreset('mp3_320')).toEqual({ kind: 'transcode', format: 'mp3', maxBitRate: 320 });
    expect(parsePreset('garbage')).toEqual({ kind: 'original' });
    expect(presetLabel('opus128')).toBe('Opus 128 kbps');
  });
  test('downloaded original', () => {
    const q = describeQuality({ song, localFile: 'file:///x/1.flac', streamPreset: 'opus128', network: 'wifi' });
    expect(q.source).toBe('Downloaded');
    expect(q.headline).toContain('FLAC');
    expect(q.rows.find((r) => r.label === 'Saved file')?.value).toBe('Original quality');
  });
  test('downloaded transcode', () => {
    const q = describeQuality({ song, localFile: 'file:///x/1.opus', streamPreset: 'original', network: 'wifi' });
    expect(q.source).toBe('Downloaded');
    expect(q.rows.find((r) => r.label === 'Saved file')?.value).toBe('Opus');
  });
  test('original stream', () => {
    const q = describeQuality({ song, localFile: null, streamPreset: 'original', network: 'cellular' });
    expect(q.source).toBe('Original');
    expect(q.headline).toBe('FLAC · 1,411 kbps · 44.1 kHz · 16-bit · Stereo');
    expect(q.rows.find((r) => r.label === 'Streaming over')?.value).toBe('Mobile data');
  });
  test('transcoded stream never claims output sample rate', () => {
    const q = describeQuality({ song, localFile: null, streamPreset: 'opus160', network: 'wifi' });
    expect(q.source).toBe('Transcoded');
    expect(q.headline).toBe('Opus · 160 kbps · Transcoded');
    expect(q.rows.find((r) => r.label === 'Requested')?.value).toBe('Opus up to 160 kbps');
  });
  test('player report wins and never claims a transcode sample rate', () => {
    const q = describeQuality({
      song,
      localFile: null,
      streamPreset: 'original',
      network: 'wifi',
      played: { source: 'transcoded', codec: 'MP3', bitrate: 256, sampleRate: null, bitDepth: null },
    });
    expect(q.source).toBe('Transcoded');
    expect(q.rows.find((r) => r.label === 'Playing')?.value).toBe('MP3 \u00b7 up to 256 kbps');
    expect(q.rows.find((r) => r.label === 'Original file')?.value).toContain('FLAC');
    const o = describeQuality({
      song,
      localFile: null,
      streamPreset: 'opus128',
      network: 'wifi',
      played: { source: 'original', codec: 'FLAC', bitrate: 1411, sampleRate: 44100, bitDepth: 16 },
    });
    expect(o.source).toBe('Original');
    expect(o.headline).toBe('FLAC \u00b7 1,411 kbps \u00b7 44.1 kHz \u00b7 16-bit');
  });
  test('server-forced transcode', () => {
    const q = describeQuality({ song: { ...song, transcodedSuffix: 'mp3' }, localFile: null, streamPreset: 'original', network: 'wifi' });
    expect(q.source).toBe('Transcoded');
    expect(q.notes[0]).toContain('Navidrome player settings');
  });
});

describe('songInfo', () => {
  test('omits unknown facts and groups contributors', () => {
    const sections = buildSongInfo({
      id: 's1',
      title: 'Starboy',
      artist: 'The Weeknd',
      displayArtist: 'The Weeknd, Daft Punk',
      album: 'Starboy',
      track: 1,
      discNumber: 1,
      year: 2016,
      genres: ['R&B'],
      duration: 230,
      suffix: 'flac',
      bitRate: 1000,
      samplingRate: 44100,
      size: 30_000_000,
      path: 'The Weeknd/Starboy/01 Starboy.flac',
      playCount: 12,
      created: '2026-01-02T12:00:00Z',
      contributors: [
        { role: 'composer', artist: { id: 'a', name: 'Abel' } },
        { role: 'composer', artist: { id: 'b', name: 'Thomas' } },
        { role: 'composer', artist: { id: 'a', name: 'Abel' } },
        { role: 'artist', artist: { id: 'x', name: 'The Weeknd' } },
        { role: 'performer', subRole: 'guitar', artist: { id: 'c', name: 'Guy' } },
      ],
      replayGain: { trackGain: -6.2, trackPeak: 0.98 },
      isrc: ['USUG11601012'],
      musicBrainzId: '',
    });
    const titles = sections.map((s) => s.title);
    expect(titles).toEqual(['Track', 'File', 'Listening', 'Credits', 'Identifiers']);
    const all = sections.flatMap((s) => s.rows);
    expect(all.find((r) => r.label === 'Track')?.value).toBe('Disc 1 · Track 1');
    expect(all.find((r) => r.label === 'Composer')?.value).toBe('Abel, Thomas');
    expect(all.find((r) => r.label === 'Performer (guitar)')?.value).toBe('Guy');
    expect(all.find((r) => r.label === 'Bit depth')).toBeUndefined();
    expect(all.find((r) => r.label === 'MusicBrainz ID')).toBeUndefined();
    expect(all.find((r) => r.label === 'Track gain')?.value).toBe('−6.20 dB · peak 0.980');
    expect(all.find((r) => r.label === 'Play count')?.value).toBe('12');
  });
  test('groupContributors handles empty', () => {
    expect(groupContributors(undefined)).toEqual([]);
  });
  test('mergeFacts prefers supplied server fields', () => {
    const m = mergeFacts({ id: '1', title: 'A', genres: ['Rock'], playCount: 3 }, { id: '1', title: 'A', genres: [], playCount: 4, path: 'p' });
    expect(m?.genres).toEqual(['Rock']);
    expect(m?.playCount).toBe(4);
    expect(m?.path).toBe('p');
    expect(mergeFacts(null, null)).toBeNull();
  });
});

const doc = (over: Partial<LyricsDocLike> = {}): LyricsDocLike => ({
  synced: true,
  lang: 'eng',
  kind: 'main',
  offsetMs: 0,
  lines: [
    { startMs: 1000, text: 'one' },
    { startMs: 2000, text: 'two' },
    { startMs: 3000, text: '' },
    { startMs: 4000, text: 'four' },
  ],
  ...over,
});

describe('lyricsView', () => {
  test('pickLayers prefers synced main and matching aids', () => {
    const plain = doc({ synced: false, lines: [{ text: 'a' }] });
    const tr = doc({ kind: 'translation', lang: 'spa' });
    const pr = doc({ kind: 'pronunciation', synced: false, lines: [{ text: 'x' }] });
    const L = pickLayers([plain, doc(), tr, pr]);
    expect(L.main?.synced).toBe(true);
    expect(L.translation).toBe(tr);
    expect(L.pronunciation).toBe(pr);
    expect(pickLayers([]).main).toBeNull();
  });
  test('every supplied variant is selectable with honest labels (W16)', () => {
    const synced = doc({ lang: 'eng' });
    const plain = doc({ lang: 'eng', synced: false, lines: [{ text: 'a' }] });
    const other = doc({ lang: 'jpn' });
    const blank = doc({ lang: 'fra', lines: [{ text: ' ' }] });
    const trEs = doc({ kind: 'translation', lang: 'spa' });
    const trDe = doc({ kind: 'translation', lang: 'deu' });
    const trUnknown = doc({ kind: 'translation', lang: 'und' });
    const v = lyricsVariants([synced, plain, other, blank, trEs, trDe, trUnknown]);
    expect(v.mains).toEqual([
      { index: 0, label: 'ENG · synced' },
      { index: 1, label: 'ENG · plain' },
      { index: 2, label: 'JPN' },
    ]);
    expect(v.translations.map((t) => t.label)).toEqual(['SPA', 'DEU', 'Translation']);
    expect(v.pronunciations).toEqual([]);
    expect(langLabel('xxx')).toBe('');
  });
  test('pickLayersWith honours choices and ignores stale indexes', () => {
    const a = doc({ lang: 'eng' });
    const b = doc({ lang: 'jpn' });
    const tr = doc({ kind: 'translation', lang: 'spa' });
    expect(pickLayersWith([a, b, tr], { main: 1 }).main).toBe(b);
    expect(pickLayersWith([a, b, tr], { main: 1 }).translation).toBeNull();
    expect(pickLayersWith([a, b, tr], { translation: 2 }).translation).toBe(tr);
    expect(pickLayersWith([a, b, tr], { main: 9, translation: 0 }).main).toBe(a);
    expect(pickLayersWith([a, b, tr], { main: 9, translation: 0 }).translation).toBeNull();
  });
  test('inlineLyric shows only the active synced line', () => {
    expect(inlineLyric(doc(), 500)).toBeNull();
    expect(inlineLyric(doc(), 2500)).toBe('two');
    expect(inlineLyric(doc(), 3500)).toBeNull(); // blank stanza break
    expect(inlineLyric(doc({ synced: false }), 2500)).toBeNull();
    expect(inlineLyric(null, 2500)).toBeNull();
  });
  test('activeIndexAt uses start - offset', () => {
    const d = doc({ offsetMs: 500 });
    expect(activeIndexAt(d, 0)).toBe(-1);
    expect(activeIndexAt(d, 500)).toBe(0);
    expect(activeIndexAt(d, 1600)).toBe(1);
    expect(activeIndexAt(d, 99_000)).toBe(3);
    expect(activeIndexAt(doc({ synced: false }), 2000)).toBe(-1);
  });
  test('alignLayer by time and by index', () => {
    const main = doc();
    const tr = doc({ kind: 'translation', lines: [{ startMs: 1100, text: 'uno' }, { startMs: 4000, text: 'cuatro' }] });
    expect(alignLayer(main, tr)).toEqual(['uno', undefined, undefined, 'cuatro']);
    const plainMain = doc({ synced: false, lines: [{ text: 'a' }, { text: 'b' }] });
    const plainTr = doc({ synced: false, kind: 'translation', lines: [{ text: 'A' }, { text: 'B' }] });
    expect(alignLayer(plainMain, plainTr)).toEqual(['A', 'B']);
    expect(alignLayer(plainMain, doc({ synced: false, lines: [{ text: 'A' }] }))).toEqual([undefined, undefined]);
  });
  test('lineState', () => {
    expect(lineState(0, 1)).toBe('past');
    expect(lineState(1, 1)).toBe('current');
    expect(lineState(2, 1)).toBe('upcoming');
    expect(lineState(0, -1)).toBe('upcoming');
  });
  test('share selection defaults to current + next non-empty', () => {
    const lines = doc().lines;
    expect(defaultShareSelection(lines, 1)).toEqual([1, 3]);
    expect(defaultShareSelection(lines, -1)).toEqual([0, 1]);
    expect(defaultShareSelection(lines, 3)).toEqual([3]);
    expect(defaultShareSelection(lines, 2)).toEqual([3]);
    expect(defaultShareSelection([], 0)).toEqual([]);
  });
  test('toggleShareLine caps and skips empty lines', () => {
    const lines = Array.from({ length: 10 }, (_, i) => ({ text: `l${i}` }));
    let sel: number[] = [];
    for (let i = 0; i < 10; i++) sel = toggleShareLine(sel, i, lines);
    expect(sel.length).toBe(MAX_SHARE_LINES);
    sel = toggleShareLine(sel, 0, lines);
    expect(sel.includes(0)).toBe(false);
    expect(toggleShareLine([], 2, doc().lines)).toEqual([]);
    expect(shareTexts(lines, [3, 1])).toEqual(['l3', 'l1']);
    expect(shareCaption(['a', 'b'], 'T', 'A')).toBe('a\nb\n\nT — A');
  });
});

describe('queueOps', () => {
  const q = ['a', 'b', 'c', 'd', 'e'].map((s, i) => ({ occurrenceId: `o${i}`, songId: s }));
  test('upcoming and previous', () => {
    expect(upcoming(q, 1, 2).map((x) => x.index)).toEqual([2, 3]);
    expect(upcoming(q, 1).length).toBe(3);
    expect(upcoming(q, 4).length).toBe(0);
    expect(previous(q, 2).map((x) => x.item.songId)).toEqual(['a', 'b']);
  });
  test('drag math', () => {
    expect(dragTarget(2, 130, 64, 2, 4)).toBe(4);
    expect(dragTarget(3, -70, 64, 2, 4)).toBe(2);
    expect(dragTarget(3, 10, 64, 2, 4)).toBe(3);
    expect(shiftForRow(3, 2, 4)).toBe(-1);
    expect(shiftForRow(5, 2, 4)).toBe(0);
    expect(shiftForRow(2, 4, 2)).toBe(1);
    expect(shiftForRow(4, 4, 2)).toBe(0);
  });
  test('moveItem', () => {
    expect(moveItem([1, 2, 3, 4], 0, 2)).toEqual([2, 3, 1, 4]);
    expect(moveItem([1, 2, 3, 4], 3, 1)).toEqual([1, 4, 2, 3]);
    expect(moveItem([1, 2], 0, 9)).toEqual([2, 1]);
  });
  test('save ids keep the whole permutation and duplicates', () => {
    const dup = [...q, { occurrenceId: 'o9', songId: 'a' }];
    expect(queueSongIds(dup)).toEqual(['a', 'b', 'c', 'd', 'e', 'a']);
  });
  test('labels', () => {
    expect(formatRate(1)).toBe('1.0×');
    expect(formatRate(1.25)).toBe('1.25×');
    expect(sleepRemaining(null, 0)).toBeNull();
    expect(sleepRemaining(90_000, 0)).toBe('2 min left');
    expect(sleepRemaining(3_600_000 * 1.5, 0)).toBe('1 hr 30 min left');
    expect(defaultQueuePlaylistName(new Date(2026, 9, 25), null)).toBe('Queue · Oct 25');
  });
});
