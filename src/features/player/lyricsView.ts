// Pure lyrics presentation logic: layer selection, translation alignment, line states and
// share-card selection. Structural types mirror `LyricsDoc` from src/player/lyrics.ts.

export interface LyricsLineLike {
  startMs?: number;
  text: string;
}

export interface LyricsDocLike {
  synced: boolean;
  lang: string;
  kind: 'main' | 'translation' | 'pronunciation';
  offsetMs: number;
  lines: LyricsLineLike[];
}

export type AuxKind = 'translation' | 'pronunciation';

export interface LyricsLayers<D extends LyricsDocLike = LyricsDocLike> {
  main: D | null;
  translation: D | null;
  pronunciation: D | null;
}

function hasText(d: LyricsDocLike): boolean {
  return d.lines.some((l) => l.text.trim().length > 0);
}

/** Picks the main document (synced preferred) and the best supplied reading aids. */
export function pickLayers<D extends LyricsDocLike>(docs: D[]): LyricsLayers<D> {
  const usable = docs.filter(hasText);
  const mains = usable.filter((d) => d.kind === 'main');
  const main = mains.find((d) => d.synced) ?? mains[0] ?? null;
  const pick = (kind: AuxKind): D | null => {
    const list = usable.filter((d) => d.kind === kind);
    if (!list.length) return null;
    if (main) return list.find((d) => d.synced === main.synced) ?? list[0];
    return list[0];
  };
  // A document without a main layer still shows something honest: treat the first doc as main.
  const fallbackMain = main ?? usable[0] ?? null;
  return {
    main: fallbackMain,
    translation: fallbackMain && fallbackMain.kind === 'translation' ? null : pick('translation'),
    pronunciation: fallbackMain && fallbackMain.kind === 'pronunciation' ? null : pick('pronunciation'),
  };
}

// ---- Supplied language / version variants (W16) ----

/** Indexes into the docs array chosen by the listener; missing entries fall back to pickLayers. */
export interface LayerChoice {
  main?: number;
  translation?: number | null;
  pronunciation?: number | null;
}

export interface LyricsVariant {
  /** Index into the docs array. */
  index: number;
  label: string;
}

export interface LyricsVariants {
  mains: LyricsVariant[];
  translations: LyricsVariant[];
  pronunciations: LyricsVariant[];
}

/** Short, honest label for a supplied language code ("und"/"xxx" mean the server did not say). */
export function langLabel(lang: string): string {
  const v = lang.trim();
  if (!v || v === 'und' || v === 'xxx' || v === 'zxx') return '';
  return v.toUpperCase();
}

function labelFor(d: LyricsDocLike, list: LyricsDocLike[], fallback: string): string {
  const lang = langLabel(d.lang);
  // Synced/plain is shown only when it is what tells two supplied versions apart.
  const sameLang = list.filter((o) => langLabel(o.lang) === lang);
  const mixedSync = sameLang.some((o) => o.synced) && sameLang.some((o) => !o.synced);
  const parts = [lang || fallback];
  if (mixedSync) parts.push(d.synced ? 'synced' : 'plain');
  return parts.join(' · ');
}

/** Every supplied variant per kind (only kinds with text); labels never invent a language. */
export function lyricsVariants<D extends LyricsDocLike>(docs: D[]): LyricsVariants {
  const by = (kind: LyricsDocLike['kind'], fallback: string): LyricsVariant[] => {
    const list = docs.map((d, index) => ({ d, index })).filter((x) => x.d.kind === kind && hasText(x.d));
    const seen = new Map<string, number>();
    return list.map(({ d, index }) => {
      let label = labelFor(d, list.map((x) => x.d), fallback);
      const n = (seen.get(label) ?? 0) + 1;
      seen.set(label, n);
      if (n > 1) label = `${label} ${n}`;
      return { index, label };
    });
  };
  return { mains: by('main', 'Original'), translations: by('translation', 'Translation'), pronunciations: by('pronunciation', 'Pronunciation') };
}

/**
 * Layers honouring the listener's choice of supplied variants. An invalid or stale index (the
 * docs changed) falls back to the automatic pick; aids are only shown when chosen.
 */
export function pickLayersWith<D extends LyricsDocLike>(docs: D[], choice: LayerChoice): LyricsLayers<D> {
  const auto = pickLayers(docs);
  const valid = (i: number | null | undefined, kind: LyricsDocLike['kind']): D | null => {
    if (i == null || i < 0 || i >= docs.length) return null;
    const d = docs[i];
    return d.kind === kind && hasText(d) ? d : null;
  };
  const main = valid(choice.main, 'main') ?? auto.main;
  return {
    main,
    translation: choice.translation === undefined ? null : valid(choice.translation, 'translation'),
    pronunciation: choice.pronunciation === undefined ? null : valid(choice.pronunciation, 'pronunciation'),
  };
}

/** The line to show inline on Now Playing: the active synced line's text, or null. */
export function inlineLyric(doc: LyricsDocLike | null, positionMs: number): string | null {
  if (!doc || !doc.synced) return null;
  const i = activeIndexAt(doc, positionMs);
  const text = i >= 0 ? doc.lines[i].text.trim() : '';
  return text || null;
}

/** Display time of a line in ms (start − offset), or undefined when unsynced. */
export function lineTimeMs(doc: LyricsDocLike, i: number): number | undefined {
  const s = doc.lines[i]?.startMs;
  if (s == null || !Number.isFinite(s)) return undefined;
  return Math.max(0, s - (doc.offsetMs || 0));
}

/**
 * Aligns an auxiliary layer to the main lines. Synced docs match by display time (±250 ms),
 * otherwise by index when line counts agree. Unmatched lines get undefined (nothing invented).
 */
export function alignLayer(main: LyricsDocLike, aux: LyricsDocLike | null): (string | undefined)[] {
  const out: (string | undefined)[] = main.lines.map(() => undefined);
  if (!aux) return out;
  if (main.synced && aux.synced) {
    const auxTimes = aux.lines.map((_, i) => lineTimeMs(aux, i));
    let j = 0;
    for (let i = 0; i < main.lines.length; i++) {
      const t = lineTimeMs(main, i);
      if (t == null) continue;
      while (j < aux.lines.length && (auxTimes[j] ?? -Infinity) < t - 250) j++;
      const at = auxTimes[j];
      if (j < aux.lines.length && at != null && Math.abs(at - t) <= 250) {
        const txt = aux.lines[j].text.trim();
        if (txt) out[i] = txt;
      }
    }
    return out;
  }
  if (aux.lines.length === main.lines.length) {
    for (let i = 0; i < main.lines.length; i++) {
      const txt = aux.lines[i].text.trim();
      if (txt && main.lines[i].text.trim()) out[i] = txt;
    }
  }
  return out;
}

export type LineState = 'past' | 'current' | 'upcoming';

export function lineState(i: number, active: number): LineState {
  if (active < 0) return 'upcoming';
  if (i < active) return 'past';
  if (i === active) return 'current';
  return 'upcoming';
}

/**
 * Index of the line active at `positionMs` (binary search over display times).
 * Returns -1 before the first timed line or for unsynced docs.
 */
export function activeIndexAt(doc: LyricsDocLike, positionMs: number): number {
  if (!doc.synced || doc.lines.length === 0) return -1;
  let lo = 0;
  let hi = doc.lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = lineTimeMs(doc, mid);
    if (t == null) return -1;
    if (t <= positionMs) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

// ---- Share Lyrics selection ----

export const MAX_SHARE_LINES = 6;

/** Default selection: the active line and the next non-empty one; before playback starts, the first two lines. */
export function defaultShareSelection(lines: LyricsLineLike[], active: number): number[] {
  const nonEmpty = (i: number) => i >= 0 && i < lines.length && lines[i].text.trim().length > 0;
  const out: number[] = [];
  let start = active >= 0 ? active : 0;
  while (start < lines.length && !nonEmpty(start)) start++;
  if (start >= lines.length) {
    // Active line is past the end of text: fall back to the last non-empty line.
    for (let i = lines.length - 1; i >= 0; i--) if (nonEmpty(i)) return [i];
    return [];
  }
  out.push(start);
  for (let i = start + 1; i < lines.length && out.length < 2; i++) if (nonEmpty(i)) out.push(i);
  return out;
}

/** Toggles a line in the selection (kept sorted). Adding beyond MAX_SHARE_LINES is refused. */
export function toggleShareLine(selection: number[], index: number, lines: LyricsLineLike[]): number[] {
  if (index < 0 || index >= lines.length || !lines[index].text.trim()) return selection;
  if (selection.includes(index)) return selection.filter((i) => i !== index);
  if (selection.length >= MAX_SHARE_LINES) return selection;
  return [...selection, index].sort((a, b) => a - b);
}

export function shareTexts(lines: LyricsLineLike[], selection: number[]): string[] {
  return selection
    .filter((i) => i >= 0 && i < lines.length)
    .map((i) => lines[i].text.trim())
    .filter((t) => t.length > 0);
}

/** Plain text fallback when an image cannot be produced: quoted lines plus attribution. */
export function shareCaption(texts: string[], title: string, artist: string | null | undefined): string {
  const body = texts.join('\n');
  const by = artist ? `${title} — ${artist}` : title;
  return `${body}\n\n${by}`;
}
