// Pure library-tab logic: views, chips, sort cycling, comparators and the alphabetical
// artist index. No React Native imports (bun-testable).

export type LibraryView = 'favorites' | 'library' | 'downloaded';
export type LibraryTab = 'songs' | 'artists' | 'albums' | 'playlists';
export type LibrarySort = 'recent' | 'title' | 'artist' | 'mostPlayed' | 'rating';

export const LIBRARY_TABS: readonly { key: LibraryTab; label: string }[] = [
  { key: 'songs', label: 'Songs' },
  { key: 'artists', label: 'Artists' },
  { key: 'albums', label: 'Albums' },
  { key: 'playlists', label: 'Playlists' },
];

export const LIBRARY_VIEWS: readonly { key: LibraryView; label: string; title: string; header: string }[] = [
  { key: 'favorites', label: 'Favorites', title: 'Favorites', header: 'Your favorites' },
  { key: 'library', label: 'Entire library', title: 'Library', header: 'Your library' },
  { key: 'downloaded', label: 'Downloaded', title: 'Downloaded', header: 'Saved on this device' },
];

export const SORT_ORDER: readonly LibrarySort[] = ['recent', 'title', 'artist', 'mostPlayed', 'rating'];

export function sortLabel(sort: LibrarySort): string {
  switch (sort) {
    case 'recent':
      return 'Recently added';
    case 'title':
      return 'Title';
    case 'artist':
      return 'Artist';
    case 'mostPlayed':
      return 'Most played';
    case 'rating':
      return 'Rating';
  }
}

/**
 * Sorts that make sense per chip. Artists have no "Artist" sort and no added date (so "Recently
 * added" exists only for liked artists); playlists sort by recent change or title.
 */
export function sortsFor(tab: LibraryTab, view: LibraryView = 'favorites'): LibrarySort[] {
  switch (tab) {
    case 'songs':
    case 'albums':
      return SORT_ORDER.slice();
    case 'artists':
      return view === 'favorites' ? ['recent', 'title', 'rating'] : ['title', 'rating'];
    case 'playlists':
      return ['recent', 'title'];
  }
}

export function nextSort(current: LibrarySort, tab: LibraryTab, view: LibraryView = 'favorites'): LibrarySort {
  const options = sortsFor(tab, view);
  const i = options.indexOf(current);
  return options[(i + 1) % options.length] ?? options[0];
}

/** Coerces a sort that the chip does not support to its first option. */
export function effectiveSort(sort: LibrarySort, tab: LibraryTab, view: LibraryView = 'favorites'): LibrarySort {
  const options = sortsFor(tab, view);
  return options.includes(sort) ? sort : options[0];
}

export function viewMeta(view: LibraryView) {
  return LIBRARY_VIEWS.find((v) => v.key === view) ?? LIBRARY_VIEWS[0];
}

// ---------------------------------------------------------------------------
// Repo sort mapping (sorting happens in SQLite on indexed sort columns)

export type SongRepoSort = 'title' | 'artist' | 'added' | 'starred' | 'playCount' | 'rating';
export type AlbumRepoSort = 'name' | 'artist' | 'added' | 'starred' | 'playCount' | 'rating';
export type ArtistRepoSort = 'name' | 'starred' | 'rating';
export type PlaylistRepoSort = 'name' | 'changed';

/** "Recently added" means recently liked in Favorites and recently added to the server elsewhere. */
export function songRepoSort(sort: LibrarySort, view: LibraryView): SongRepoSort {
  switch (sort) {
    case 'recent':
      return view === 'favorites' ? 'starred' : 'added';
    case 'title':
      return 'title';
    case 'artist':
      return 'artist';
    case 'mostPlayed':
      return 'playCount';
    case 'rating':
      return 'rating';
  }
}

export function albumRepoSort(sort: LibrarySort, view: LibraryView): AlbumRepoSort {
  const s = songRepoSort(sort, view);
  return s === 'title' ? 'name' : s;
}

export function artistRepoSort(sort: LibrarySort, view: LibraryView): ArtistRepoSort {
  if (sort === 'rating') return 'rating';
  if (sort === 'recent' && view === 'favorites') return 'starred';
  return 'name';
}

export function playlistRepoSort(sort: LibrarySort): PlaylistRepoSort {
  return sort === 'title' ? 'name' : 'changed';
}

const collator = typeof Intl !== 'undefined' ? new Intl.Collator(undefined, { sensitivity: 'base', numeric: true }) : null;

export function compareText(a: string | null | undefined, b: string | null | undefined): number {
  const x = a ?? '';
  const y = b ?? '';
  if (!x && y) return 1; // blanks last
  if (x && !y) return -1;
  return collator ? collator.compare(x, y) : x.localeCompare(y);
}

// ---------------------------------------------------------------------------
// Alphabetical index for the Entire library artist list

/**
 * Navidrome's default `IgnoredArticles` (the el la los las le les os as o a), followed by exactly
 * one ASCII space and at least one more character. One precompiled test replaces a lowercase copy
 * plus 11 `startsWith` checks per name. Case-insensitive matching is safe here: no non-ASCII
 * character folds to these ASCII letters.
 */
const LEADING_ARTICLE = /^(?:the|el|las?|los|les?|os|as|o|a) (?=[\s\S])/i;

export function stripDiacritics(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/** Name used for alphabetical placement: leading article removed ("The Weeknd" -> "Weeknd"). */
export function artistSortName(name: string): string {
  const trimmed = name.trim();
  const article = LEADING_ARTICLE.exec(trimmed);
  return article ? trimmed.slice(article[0].length).trim() : trimmed;
}

export function indexLetter(name: string): string {
  return letterForSortName(artistSortName(name));
}

function letterForSortName(sortName: string): string {
  const first = stripDiacritics(sortName).charAt(0).toUpperCase();
  return first >= 'A' && first <= 'Z' ? first : '#';
}

export type IndexedItem<T> = { type: 'section'; key: string; letter: string } | { type: 'item'; key: string; item: T };

export interface AlphaSections<T> {
  items: IndexedItem<T>[];
  /** Letter -> index of its section header in `items` (letters present only, A–Z then #). */
  letters: { letter: string; index: number }[];
}

/** Sorts by article-stripped name and inserts letter section headers ('#' for non-letters, last). */
export function buildAlphaSections<T extends { id: string; name: string }>(rows: readonly T[]): AlphaSections<T> {
  const groups = new Map<string, { item: T; sortName: string }[]>();
  for (const row of rows) {
    const sortName = artistSortName(row.name);
    const entry = { item: row, sortName };
    const letter = letterForSortName(sortName);
    const g = groups.get(letter);
    if (g) g.push(entry);
    else groups.set(letter, [entry]);
  }
  const order = [...groups.keys()].sort((a, b) => (a === '#' ? 1 : b === '#' ? -1 : a.localeCompare(b)));
  const items: IndexedItem<T>[] = [];
  const letters: { letter: string; index: number }[] = [];
  for (const letter of order) {
    letters.push({ letter, index: items.length });
    items.push({ type: 'section', key: `section:${letter}`, letter });
    const sorted = groups.get(letter)!.sort((a, b) => compareText(a.sortName, b.sortName));
    for (const { item } of sorted) items.push({ type: 'item', key: item.id, item });
  }
  return { items, letters };
}

/** Maps a touch position on the index rail to the nearest letter entry. */
export function letterAtOffset(letters: readonly { letter: string; index: number }[], offsetY: number, railHeight: number) {
  if (letters.length === 0 || railHeight <= 0) return null;
  const i = Math.min(letters.length - 1, Math.max(0, Math.floor((offsetY / railHeight) * letters.length)));
  return letters[i];
}

// ---------------------------------------------------------------------------
// Counts

export function countLabel(n: number, singular: string, plural = `${singular}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? singular : plural}`;
}

/**
 * Number shown by a bare count label ("342", "1,204"), or null when the text carries words
 * ("12 songs") or is empty. Lets the Liked card hand plain counts to the design-system card.
 */
export function parseCountText(text: string): number | null {
  const t = text.trim();
  if (!/^\d{1,3}([,.   ]?\d{3})*$/.test(t)) return null;
  const n = Number(t.replace(/\D/g, ''));
  return Number.isSafeInteger(n) ? n : null;
}
