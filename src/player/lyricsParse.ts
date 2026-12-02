// Pure lyrics parsing (prior-art a.12, opensubsonic §2.3). No I/O, no React Native.

import type { StructuredLyrics } from '../api/types';

export type LyricsKind = 'main' | 'translation' | 'pronunciation';

export interface LyricsLine {
  /** Raw start in ms as delivered; display time is `startMs - offsetMs`. */
  startMs?: number;
  text: string;
}

export interface LyricsDoc {
  synced: boolean;
  lang: string;
  kind: LyricsKind;
  /** ms; positive = show sooner. */
  offsetMs: number;
  lines: LyricsLine[];
}

export const MAX_DOCS = 16;
export const MAX_LINES = 4096;
export const MAX_TEXT_CHARS = 256 * 1024;

const KIND_ORDER: Record<LyricsKind, number> = { main: 0, translation: 1, pronunciation: 2 };

export function normalizeLang(lang: unknown): string {
  const v = typeof lang === 'string' ? lang.trim() : '';
  if (!v || v === 'null' || v === 'xxx') return 'und';
  return v;
}

function normalizeKind(kind: unknown): LyricsKind {
  return kind === 'translation' || kind === 'pronunciation' ? kind : 'main';
}

const validStart = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/** Shared text budget across all documents of one response. */
class Budget {
  private left = MAX_TEXT_CHARS;
  take(text: string): string | null {
    if (this.left <= 0) return null;
    const t = text.length > this.left ? text.slice(0, this.left) : text;
    this.left -= t.length;
    return t;
  }
}

function sortByStart(lines: LyricsLine[]): LyricsLine[] {
  // Stable sort keeps the delivered order for equal stamps.
  return lines
    .map((l, i) => ({ l, i }))
    .sort((a, b) => (a.l.startMs ?? 0) - (b.l.startMs ?? 0) || a.i - b.i)
    .map((x) => x.l);
}

const hasText = (doc: LyricsDoc) => doc.lines.some((l) => l.text.trim().length > 0);

/** `getLyricsBySongId` → documents. Synced only if `synced` is true and every line has a valid integer start. */
export function parseStructured(list: readonly StructuredLyrics[] | undefined | null): LyricsDoc[] {
  const budget = new Budget();
  const docs: LyricsDoc[] = [];
  for (const entry of (list ?? []).slice(0, MAX_DOCS)) {
    const raw = Array.isArray(entry?.line) ? entry.line.slice(0, MAX_LINES) : [];
    const lines: LyricsLine[] = [];
    for (const l of raw) {
      const text = budget.take(typeof l?.value === 'string' ? l.value : '');
      if (text === null) break;
      lines.push(validStart(l?.start) ? { startMs: l.start, text } : { text });
    }
    const synced = entry?.synced === true && lines.length > 0 && lines.every((l) => l.startMs !== undefined);
    const offset = Number(entry?.offset);
    const doc: LyricsDoc = {
      synced,
      lang: normalizeLang(entry?.lang),
      kind: normalizeKind(entry?.kind),
      offsetMs: Number.isFinite(offset) ? offset : 0,
      lines: synced ? sortByStart(lines) : lines.map((l) => ({ text: l.text })),
    };
    if (hasText(doc)) docs.push(doc);
  }
  // Main layer first (the default even when a translation is synced); otherwise keep delivered order.
  return docs.map((d, i) => ({ d, i })).sort((a, b) => KIND_ORDER[a.d.kind] - KIND_ORDER[b.d.kind] || a.i - b.i).map((x) => x.d);
}

const STAMP = /\[(?:(\d+):)?(\d+):(\d{1,2})(?:[.,](\d{1,3}))?\]/g;
const LEADING_STAMPS = /^(?:\s*\[(?:\d+:)?\d+:\d{1,2}(?:[.,]\d{1,3})?\])+/;
const TAG = /^\s*\[([A-Za-z#]+)\s*:(.*)\]\s*$/;
// Only known LRC header tags are metadata; anything else in brackets (e.g. "[Chorus: Artist]") is lyrics text.
const HEADER_TAGS = new Set(['ar', 'al', 'ti', 'au', 'by', 'length', 're', 'tool', 've', 'id', '#', 'offset', 'la', 'lang', 'language']);

function stampMs(h: string | undefined, m: string, s: string, frac: string | undefined): number {
  const ms = frac ? Number(frac.padEnd(3, '0')) : 0;
  return ((Number(h ?? 0) * 60 + Number(m)) * 60 + Number(s)) * 1000 + ms;
}

/**
 * LRC (or plain) text → one document. Timestamps `[(h:)?m:ss(.fff)?]`, several per line allowed; reads
 * `[offset:]` and `[language:]`/`[la:]`. Untimed blank lines are stanza breaks; any untimed text line makes the
 * whole document plain.
 */
export function parseLrc(text: string, budget: Budget = new Budget()): LyricsDoc | null {
  const rawLines = text.replace(/\r\n?/g, '\n').split('\n');
  let offsetMs = 0;
  let lang = 'und';
  const timed: LyricsLine[] = [];
  const plain: LyricsLine[] = [];
  let untimedText = false;
  for (const rawLine of rawLines) {
    if (timed.length + plain.length >= MAX_LINES) break;
    const tag = TAG.exec(rawLine);
    const key = tag ? tag[1].toLowerCase() : '';
    if (tag && HEADER_TAGS.has(key)) {
      if (key === 'offset') {
        const v = Number(tag[2].trim());
        if (Number.isFinite(v)) offsetMs = v;
      } else if (key === 'language' || key === 'la' || key === 'lang') {
        lang = normalizeLang(tag[2]);
      }
      continue; // other metadata tags ([ar:], [ti:], [by:], …) are not lyrics
    }
    const lead = LEADING_STAMPS.exec(rawLine);
    if (lead) {
      const body = budget.take(rawLine.slice(lead[0].length).trim());
      if (body === null) break;
      plain.push({ text: body });
      for (const m of lead[0].matchAll(STAMP)) timed.push({ startMs: stampMs(m[1], m[2], m[3], m[4]), text: body });
      continue;
    }
    const body = budget.take(rawLine.trim());
    if (body === null) break;
    if (body.length > 0) untimedText = true;
    plain.push({ text: body });
  }
  const synced = timed.length > 0 && !untimedText;
  const lines = synced ? sortByStart(timed) : trimBlankEdges(collapseBlankRuns(plain));
  const doc: LyricsDoc = { synced, lang, kind: 'main', offsetMs: synced ? offsetMs : 0, lines };
  return hasText(doc) ? doc : null;
}

/** Legacy `getLyrics` text (plain, sometimes LRC) → documents. */
export function parseLegacy(text: string | undefined | null): LyricsDoc[] {
  if (!text || !text.trim()) return [];
  const doc = parseLrc(text);
  return doc ? [doc] : [];
}

function collapseBlankRuns(lines: LyricsLine[]): LyricsLine[] {
  const out: LyricsLine[] = [];
  for (const l of lines) {
    if (l.text === '' && out.length > 0 && out[out.length - 1].text === '') continue;
    out.push(l);
  }
  return out;
}

function trimBlankEdges(lines: LyricsLine[]): LyricsLine[] {
  let a = 0;
  let b = lines.length;
  while (a < b && lines[a].text === '') a++;
  while (b > a && lines[b - 1].text === '') b--;
  return lines.slice(a, b);
}

/** Display time of a line in ms (`start − offset`, never negative); undefined for plain documents. */
export function lineTimeMs(doc: LyricsDoc, index: number): number | undefined {
  const start = doc.lines[index]?.startMs;
  if (!doc.synced || start === undefined) return undefined;
  return Math.max(0, start - doc.offsetMs);
}

/** Index of the line active at `positionMs` (binary search), or -1 before the first line / for plain docs. */
export function activeLineIndex(doc: LyricsDoc, positionMs: number): number {
  if (!doc.synced || doc.lines.length === 0) return -1;
  let lo = 0;
  let hi = doc.lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((doc.lines[mid].startMs ?? 0) - doc.offsetMs <= positionMs) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/** The document shown by default: the first main layer (synced or not), else the first document. */
export function defaultDocIndex(docs: readonly LyricsDoc[]): number {
  if (docs.length === 0) return -1;
  const main = docs.findIndex((d) => d.kind === 'main');
  return main >= 0 ? main : 0;
}

export { Budget as LyricsBudget };
