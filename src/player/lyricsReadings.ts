import type { LyricsDoc } from './lyricsParse';

export interface ReadingToken { text: string; reading?: string }
export interface ReadingLine { romanized: string; tokens: ReadingToken[] }
export const hasNonLatin = (text: string) => /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}\s]/u.test(text);
export const hasJapanese = (doc: Pick<LyricsDoc, 'lang' | 'lines'>) => /^(ja|jpn)(-|$)/i.test(doc.lang) || doc.lines.some(l => /[\u3040-\u30ff]/u.test(l.text));

/** Generate in batches so a large lyric document does not monopolize the JS thread. */
export async function generateReadings(doc: LyricsDoc, signal?: AbortSignal): Promise<ReadingLine[]> {
  const japanese = hasJapanese(doc);
  // Kuromoji builds an index of each remaining suffix. Bound its quadratic work on malformed lines.
  if (japanese && doc.lines.some(line => line.text.length > 1024)) {
    throw new Error('A lyric line is too long to generate Japanese readings. The original lyrics are still available.');
  }
  if (signal?.aborted) { const error = new Error('Reading cancelled.'); error.name = 'AbortError'; throw error; }
  const { japaneseReading, romanizedLine } = await import('./lyricsReadingTransforms');
  const tokenizer = japanese ? await import('./japaneseDictionary').then(m => m.loadJapaneseTokenizer(signal)) : null;
  const lines: ReadingLine[] = [];
  for (let index = 0; index < doc.lines.length; index++) {
    if (signal?.aborted) { const error = new Error('Reading cancelled.'); error.name = 'AbortError'; throw error; }
    const line = doc.lines[index];
    lines.push(tokenizer ? japaneseReading(line.text, text => tokenizer.tokenize(text)) : romanizedLine(line));
    if (index % 8 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  return lines;
}
