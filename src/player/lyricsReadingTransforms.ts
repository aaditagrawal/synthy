// Loaded only when reading aids are requested, keeping language tables off the ordinary player path.
import type { JapaneseToken } from 'kuromoji/src/Tokenizer';
import { transliterate } from 'transliteration';
import { toHiragana, toRomaji } from 'wanakana';
import type { LyricsLine } from './lyricsParse';
import type { ReadingLine, ReadingToken } from './lyricsReadings';

export function japaneseReading(text: string, tokenize: (text: string) => JapaneseToken[]): ReadingLine {
  const tokens = tokenize(text);
  // Kuromoji discards spaces. Restore them using the original string so the original lyrics stay exact.
  let cursor = 0;
  const result: ReadingToken[] = [];
  const romanized: string[] = [];
  for (const token of tokens) {
    const at = text.indexOf(token.surface_form, cursor);
    if (at < 0) continue;
    if (at > cursor) result.push({ text: text.slice(cursor, at) });
    const reading = token.reading && token.reading !== '*' ? toHiragana(token.reading) : undefined;
    result.push({ text: token.surface_form, reading: /[\u3400-\u9fff]/u.test(token.surface_form) ? reading : undefined });
    const spoken = token.pronunciation && token.pronunciation !== '*' ? token.pronunciation : reading ?? token.surface_form;
    romanized.push(token.pos === '助詞' && token.surface_form === 'を' ? 'o' : toRomaji(spoken));
    cursor = at + token.surface_form.length;
  }
  if (cursor < text.length) result.push({ text: text.slice(cursor) });
  return { romanized: romanized.join(' '), tokens: result };
}

export function romanizedLine(line: LyricsLine): ReadingLine {
  return { romanized: transliterate(line.text), tokens: [{ text: line.text }] };
}

