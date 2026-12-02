import { describe, expect, test } from 'bun:test';

import type { StructuredLyrics } from '../api/types';
import {
  activeLineIndex,
  defaultDocIndex,
  lineTimeMs,
  MAX_LINES,
  parseLegacy,
  parseLrc,
  parseStructured,
  type LyricsDoc,
} from './lyricsParse';

describe('parseStructured', () => {
  test('synced main layer with offset; xxx language becomes und', () => {
    const docs = parseStructured([
      {
        lang: 'xxx',
        synced: true,
        offset: 200,
        line: [
          { start: 1000, value: 'one' },
          { start: 3000, value: 'two' },
        ],
      },
    ]);
    expect(docs).toHaveLength(1);
    expect(docs[0]).toEqual({
      synced: true,
      lang: 'und',
      kind: 'main',
      offsetMs: 200,
      lines: [
        { startMs: 1000, text: 'one' },
        { startMs: 3000, text: 'two' },
      ],
    });
    expect(lineTimeMs(docs[0], 1)).toBe(2800);
  });

  test('synced=true with a missing start makes the document plain', () => {
    const docs = parseStructured([
      { lang: 'eng', synced: true, line: [{ start: 10, value: 'a' }, { value: 'b' }] },
    ]);
    expect(docs[0].synced).toBe(false);
    expect(docs[0].lines).toEqual([{ text: 'a' }, { text: 'b' }]);
    expect(activeLineIndex(docs[0], 99999)).toBe(-1);
  });

  test('main layer first even when the translation is synced; empty docs dropped', () => {
    const list: StructuredLyrics[] = [
      { kind: 'translation', lang: 'en', synced: true, line: [{ start: 0, value: 'hi' }] },
      { kind: 'main', lang: 'ja', synced: false, line: [{ value: 'konnichiwa' }] },
      { kind: 'pronunciation', lang: 'null', synced: false, line: [{ value: '  ' }] },
    ];
    const docs = parseStructured(list);
    expect(docs.map((d) => d.kind)).toEqual(['main', 'translation']);
    expect(defaultDocIndex(docs)).toBe(0);
  });

  test('handles absent arrays and caps line counts', () => {
    expect(parseStructured(undefined)).toEqual([]);
    expect(parseStructured([{ lang: '', synced: false } as unknown as StructuredLyrics])).toEqual([]);
    const many = Array.from({ length: MAX_LINES + 50 }, (_, i) => ({ start: i * 10, value: `l${i}` }));
    const docs = parseStructured([{ lang: 'en', synced: true, line: many }]);
    expect(docs[0].lines).toHaveLength(MAX_LINES);
  });
});

describe('parseLrc', () => {
  test('timestamps, multi-stamp lines, offset and language tags', () => {
    const doc = parseLrc(
      ['[ti:Song]', '[la:eng]', '[offset:+500]', '[00:01.5]First', '[00:10.00][00:20.25]Chorus', '[1:02:03.004]Late'].join('\n'),
    )!;
    expect(doc.synced).toBe(true);
    expect(doc.lang).toBe('eng');
    expect(doc.offsetMs).toBe(500);
    expect(doc.lines).toEqual([
      { startMs: 1500, text: 'First' },
      { startMs: 10000, text: 'Chorus' },
      { startMs: 20250, text: 'Chorus' },
      { startMs: 3723004, text: 'Late' },
    ]);
  });

  test('any untimed text line makes the whole document plain', () => {
    const doc = parseLrc('[00:01.00]a\nuntimed\n[00:02.00]b')!;
    expect(doc.synced).toBe(false);
    expect(doc.lines.map((l) => l.text)).toEqual(['a', 'untimed', 'b']);
    expect(doc.lines.every((l) => l.startMs === undefined)).toBe(true);
  });

  test('untimed blank lines are stanza breaks and do not break sync', () => {
    const synced = parseLrc('[00:01.00]a\n\n[00:02.00]b')!;
    expect(synced.synced).toBe(true);
    const plain = parseLrc('Verse one\n\n\n\nVerse two\n')!;
    expect(plain.lines.map((l) => l.text)).toEqual(['Verse one', '', 'Verse two']);
  });

  test('bracketed lyric text is not treated as metadata', () => {
    const doc = parseLrc('[Chorus: Someone]\nla la')!;
    expect(doc.lines.map((l) => l.text)).toEqual(['[Chorus: Someone]', 'la la']);
  });

  test('legacy getLyrics: empty means no lyrics', () => {
    expect(parseLegacy('')).toEqual([]);
    expect(parseLegacy('   \n ')).toEqual([]);
    expect(parseLegacy('Hello\nWorld')[0].synced).toBe(false);
  });
});

describe('activeLineIndex', () => {
  const doc: LyricsDoc = {
    synced: true,
    lang: 'und',
    kind: 'main',
    offsetMs: 0,
    lines: [0, 1000, 2000, 5000].map((startMs, i) => ({ startMs, text: `l${i}` })),
  };

  test('binary search picks the last started line', () => {
    expect(activeLineIndex({ ...doc, lines: doc.lines.map((l) => ({ ...l, startMs: (l.startMs ?? 0) + 500 })) }, 100)).toBe(-1);
    expect(activeLineIndex(doc, 0)).toBe(0);
    expect(activeLineIndex(doc, 999)).toBe(0);
    expect(activeLineIndex(doc, 1000)).toBe(1);
    expect(activeLineIndex(doc, 4999)).toBe(2);
    expect(activeLineIndex(doc, 1e9)).toBe(3);
  });

  test('positive offset shows lines sooner', () => {
    expect(activeLineIndex({ ...doc, offsetMs: 300 }, 700)).toBe(1);
  });

  test('matches a linear scan on random documents', () => {
    let seed = 11;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let t = 0; t < 200; t++) {
      let at = 0;
      const lines = Array.from({ length: 1 + Math.floor(rnd() * 50) }, () => ({ startMs: (at += Math.floor(rnd() * 3000)), text: 'x' }));
      const d: LyricsDoc = { ...doc, offsetMs: Math.floor(rnd() * 400) - 200, lines };
      const pos = Math.floor(rnd() * at);
      let linear = -1;
      lines.forEach((l, i) => {
        if (l.startMs - d.offsetMs <= pos) linear = i;
      });
      expect(activeLineIndex(d, pos)).toBe(linear);
    }
  });
});
