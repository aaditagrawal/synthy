import { expect, test } from 'bun:test';
import { generateReadings, hasJapanese, hasNonLatin } from './lyricsReadings';
import { japaneseReading, romanizedLine } from './lyricsReadingTransforms';
import type { LyricsDoc } from './lyricsParse';

test('Japanese reading preserves exact source text and uses particle pronunciation', () => {
  const result = japaneseReading('私は 君', () => [
    { surface_form: '私', reading: 'ワタシ', pronunciation: 'ワタシ' },
    { surface_form: 'は', reading: 'ハ', pronunciation: 'ワ' },
    { surface_form: '君', reading: 'キミ', pronunciation: 'キミ' },
  ]);
  expect(result.tokens.map(t => t.text).join('')).toBe('私は 君');
  expect(result.tokens[0].reading).toBe('わたし');
  expect(result.tokens[1].reading).toBeUndefined();
  expect(result.romanized).toBe('watashi wa kimi');
});

test('detects Japanese by language or kana, without misclassifying Chinese as Japanese', () => {
  expect(hasJapanese({ lang: 'ja', lines: [{ text: '世界' }] })).toBe(true);
  expect(hasJapanese({ lang: 'und', lines: [{ text: '世界へ' }] })).toBe(true);
  expect(hasJapanese({ lang: 'zh', lines: [{ text: '世界' }] })).toBe(false);
  expect(hasNonLatin('Hello, déjà vu!')).toBe(false);
  expect(hasNonLatin('안녕')).toBe(true);
});

test('romanization keeps original text and lyric timing intact', async () => {
  const doc: LyricsDoc = { lang: 'ru', kind: 'main', synced: true, offsetMs: 100, lines: [{ text: 'Привет мир', startMs: 2000 }] };
  const before = JSON.stringify(doc);
  expect((await generateReadings(doc))[0].romanized).toBe('Privet mir');
  expect(JSON.stringify(doc)).toBe(before);
  expect(romanizedLine({ text: '안녕' }).tokens).toEqual([{ text: '안녕' }]);
});

test('cancelled reading does not continue generating', async () => {
  const signal = AbortSignal.abort();
  await expect(generateReadings({ lang: 'ru', kind: 'main', synced: false, offsetMs: 0, lines: [{ text: 'Привет' }] }, signal)).rejects.toMatchObject({ name: 'AbortError' });
});

test('oversized Japanese lines are rejected before importing the native dictionary loader', async () => {
  // This process has no mocks for Expo native modules. Importing the loader would fail the test.
  const text = 'あ'.repeat(1025);
  const doc: LyricsDoc = { lang: 'ja', kind: 'main', synced: false, offsetMs: 0, lines: [{ text }] };
  await expect(generateReadings(doc)).rejects.toThrow('A lyric line is too long to generate Japanese readings. The original lyrics are still available.');
  expect(doc.lines[0].text).toBe(text);
});
