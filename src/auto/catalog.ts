// Car hosts can ask for an entire collection in one Binder transaction. Read just the columns
// the host displays, and give unpaged clients a browsable continuation for large collections.
import { redact } from '../api/errors';
import { networkAllowed, onNetworkAllowed, onNetworkBlocked } from '../api/networkPolicy';
import { currentAccountId, db, dbEpoch, subscribe, type BindValue } from '../db/core';
import { searchClause } from '../db/repo/search';
import { normalizeText, sortKey } from '../db/text';
import { canEditQueue } from '../player/outputs';
import { usePlayerStore } from '../player/store';
import type { PlayContext } from '../player/types';

export interface CarItem {
  id: string;
  title: string;
  subtitle?: string;
  artworkFile?: string;
  downloadArt?: string;
  /** A local icon for action rows, which have no cover of their own. */
  icon?: Action;
  /** Android Auto section heading; rows sharing a heading must be adjacent. */
  group?: string;
  completion?: number;
  playable: boolean;
  browsable: boolean;
}

export interface CarSelection {
  accountId: string;
  songIds: string[];
  startIndex: number;
  context: PlayContext;
  shuffle: boolean;
}

export interface CarVoice {
  focus?: string;
  title?: string;
  album?: string;
  artist?: string;
  playlist?: string;
  genre?: string;
}

export const isGenericVoice = (query: string, voice?: CarVoice): boolean =>
  !query.trim() && !voice?.title && !voice?.album && !voice?.artist && !voice?.playlist && !voice?.genre;

const PAGE = 80;
// The root holds four entries: Android Auto shows at most four tabs.
const titles = {
  home: 'Home', library: 'Library', songs: 'Songs', albums: 'Albums', artists: 'Artists', genres: 'Genres',
  playlists: 'Playlists', liked: 'Liked songs', downloads: 'Downloads', recent: 'Recently played', queue: 'Up next',
};
type Shelf = keyof typeof titles;
type Group = 'album' | 'artist' | 'playlist' | 'genre';
type IndexedShelf = 'albums' | 'artists';
type Source = 'songs' | 'liked' | 'downloads' | 'recent' | Group | 'search';
// Collections open with Play and Shuffle rows, so a driver can start one in a single tap.
const actions = ['play', 'shuffle'] as const;
type Action = typeof actions[number];
const isAction = (text: string): text is Action => (actions as readonly string[]).includes(text);
const hasActions = (kind: string) => isGroup(kind) || kind === 'songs' || kind === 'liked' || kind === 'downloads';
const UP_NEXT = 50;
const RECENT_ALBUMS = 12;
const RECENT_SONGS = 100;
interface Location {
  kind: string;
  key: string;
  song?: string;
  position?: number;
  bucket?: string;
  action?: Action;
  offset: number;
  end?: number;
}

// UTF-16 bounds apply to the serialized labels as well as their rendering on the head unit.
function label(value: string) {
  const text = redact(value);
  if (text.length <= 256) return text;
  const end = text.charCodeAt(254);
  return text.slice(0, end >= 0xd800 && end <= 0xdbff ? 254 : 255) + '…';
}

const folder = (id: string, title: string, subtitle?: string): CarItem => ({
  id, title: label(title), subtitle: subtitle ? label(subtitle) : undefined, browsable: true, playable: false,
});
const signedOut: CarItem = {
  id: 'sign-in', title: 'Sign in on your phone', browsable: false, playable: false,
};
// Without a connection a list holds only downloads. Explain an empty one instead of showing a blank screen.
const offlineEmpty: CarItem = {
  id: 'offline-empty', title: 'Nothing downloaded here', subtitle: "You're offline. Only downloaded music can play.",
  browsable: false, playable: false,
};
const isGroup = (kind: string): kind is Group => kind === 'album' || kind === 'artist' || kind === 'playlist' || kind === 'genre';
const isSource = (kind: string): kind is Source => isGroup(kind) || ['songs', 'liked', 'downloads', 'recent', 'search'].includes(kind);
const isShelf = (kind: string): kind is Shelf => Object.hasOwn(titles, kind);
const isIndexed = (kind: string): kind is IndexedShelf => kind === 'albums' || kind === 'artists';

function itemId(account: string, kind: string, key = '', song = '', position = '', offset = '') {
  return ['car', account, kind, key, song, position, offset].map(encodeURIComponent).join('/');
}

function location(account: string, raw: string): Location | null {
  if (raw.length > 8192) return null;
  let parts: string[];
  try { parts = raw.split('/').map(decodeURIComponent); } catch { return null; }
  const [prefix, owner, kind, key, song, position, range] = parts;
  if (parts.length !== 7 || prefix !== 'car' || owner !== account ||
      (!isShelf(kind) && !isGroup(kind) && kind !== 'search' && kind !== 'alphabet')) return null;
  if ((isGroup(kind) || kind === 'search' || kind === 'alphabet' || (kind === 'queue' && !!song)) !== !!key ||
      (kind === 'search' && key.length > 256)) return null;
  if (song && !isSource(kind) && kind !== 'queue') return null;
  // Without a song, the position slot names a collection action (Play or Shuffle).
  const action = !song && isAction(position) && hasActions(kind) ? position : undefined;
  const bucket = kind === 'alphabet' && position ? position : undefined;
  if (kind === 'alphabet' && (!isIndexed(key) || (bucket && !/^(?:[a-z]|0|other)$/.test(bucket)))) return null;
  if (position && !action && !bucket && ((kind !== 'playlist' && kind !== 'queue') || !song || !validNumber(position))) return null;
  if (kind === 'queue' && song && !position) return null;
  const [offset, end] = range.split('-');
  if (range && (song || action || !validNumber(offset) || !validNumber(end) || Number(end) <= Number(offset) || range !== offset + '-' + end)) return null;
  return {
    kind, key, song: song || undefined, position: position && !action && !bucket ? Number(position) : undefined, action, bucket,
    offset: Number(offset), end: end ? Number(end) : undefined,
  };
}

function validNumber(text: string) {
  return /^\d{1,10}$/.test(text) && Number(text) <= 2147483647;
}

const pages = new Map<string, { result: Promise<CarItem[]>; expires: number }>();
subscribe(['songs', 'albums', 'artists', 'genres', 'playlists', 'playlist_entries', 'starred', 'artwork_cache', 'downloaded'], () => pages.clear());
onNetworkAllowed(() => pages.clear());
onNetworkBlocked(() => pages.clear());

function cached(key: string, read: () => Promise<CarItem[]>): Promise<CarItem[]> {
  const existing = pages.get(key);
  const now = Date.now();
  if (existing && existing.expires > now) {
    pages.delete(key);
    pages.set(key, existing);
    return existing.result;
  }
  if (existing) pages.delete(key);
  const pending = read().catch((error: unknown) => {
    if (pages.get(key)?.result === pending) pages.delete(key);
    throw error;
  });
  // Reopening a page after the artwork retry interval can request missing files again.
  pages.set(key, { result: pending, expires: now + 30_000 });
  if (pages.size > 24) {
    const oldest = pages.keys().next();
    if (!oldest.done) pages.delete(oldest.value);
  }
  return pending;
}

const ready = "d.status = 'ready'";
const available = `s.id IN (SELECT d.song_id FROM downloads d WHERE ${ready})`;
const table = { album: 'albums', artist: 'artists', playlist: 'playlists', genre: 'genres' };
const subtitle = { album: 'x.display_artist', artist: "''", playlist: 'x.owner', genre: "''" };
const groupId = (kind: Group) => kind === 'genre' ? 'x.name' : 'x.id';
const groupCover = (kind: Group) => kind === 'genre' ? 'NULL' : 'x.cover_art';

function artistTracks(alias: string) {
  return `SELECT id FROM songs WHERE artist_id = ${alias}
    UNION SELECT song_id FROM song_artists WHERE artist_id = ${alias}`;
}

// Apply download membership inside the query, before ordering and LIMIT, even on a retained ID.
function groupAvailable(group: Group): string {
  const downloaded = `FROM downloads d JOIN songs s ON s.id = d.song_id WHERE ${ready}`;
  if (group === 'album') return `x.id IN (SELECT s.album_id ${downloaded})`;
  if (group === 'playlist') return `x.id IN (SELECT e.playlist_id FROM downloads d JOIN playlist_entries e ON e.song_id = d.song_id WHERE ${ready})`;
  if (group === 'genre') return `x.name IN (SELECT g.genre FROM downloads d JOIN song_genres g ON g.song_id = d.song_id WHERE ${ready})`;
  return `x.id IN (SELECT s.artist_id ${downloaded}
    UNION ALL SELECT sa.artist_id FROM downloads d JOIN song_artists sa ON sa.song_id = d.song_id WHERE ${ready})`;
}

interface Row {
  id: string;
  title: string;
  subtitle: string;
  position?: number;
  duration?: number;
  groupKind: Group | 'song';
  coverArt?: string | null;
  artworkFile: string | null;
  downloadArt: string | null;
}

// The car host can only show local files. task.ts fetches covers that are not on the phone yet,
// including cached files Android has since purged, so every cover without saved art is reported.
let missingArtwork: ((coverArts: string[]) => void) | null = null;
export function onMissingCarArtwork(listener: ((coverArts: string[]) => void) | null): void { missingArtwork = listener; }

// Limit and rank first, then look up the two possible files using their primary keys.
// Neither filesystem access nor a network artwork request is needed to assemble a page.
function mediaRows(sql: string, params: BindValue[], reportMissing = true) {
  const epoch = dbEpoch();
  return db().getAllAsync<Row>(`SELECT page.*,
    (SELECT a.file_name FROM artwork_cache a WHERE a.cover_art = page.coverArt) AS artworkFile,
    CASE WHEN page.groupKind = 'song' THEN
      (SELECT d.art_uri FROM downloads d WHERE d.song_id = page.id AND ${ready})
    WHEN page.groupKind = 'album' THEN
      -- Offline albums fall back to a downloaded track's saved cover.
      (SELECT d.art_uri FROM songs s JOIN downloads d ON d.song_id = s.id
        WHERE s.album_id = page.id AND ${ready} AND d.art_uri IS NOT NULL LIMIT 1)
    END AS downloadArt
    FROM (${sql}) AS page`, params).then(found => {
    const missing = found.flatMap(row => row.coverArt && !row.downloadArt ? [row.coverArt] : []);
    if (reportMissing && missing.length && dbEpoch() === epoch) missingArtwork?.(missing);
    return found;
  });
}
const trackColumns = "s.id, s.title, s.display_artist AS subtitle, s.cover_art AS coverArt, 'song' AS groupKind";
const discOrder = 'COALESCE(s.disc, 1), COALESCE(s.track, 1000000), s.sort_title, s.id';

function tracks(loc: Location, offline: boolean) {
  const params: BindValue[] = [];
  const conditions: string[] = [];
  let from = 'songs s';
  let order = 's.sort_title, s.id';
  if (loc.kind === 'album') {
    conditions.push('s.album_id = ?');
    params.push(loc.key);
    order = discOrder;
  } else if (loc.kind === 'artist') {
    conditions.push(`s.id IN (${artistTracks('?')})`);
    params.push(loc.key, loc.key);
    order = `s.sort_album, ${discOrder}`;
  } else if (loc.kind === 'genre') {
    conditions.push('s.id IN (SELECT song_id FROM song_genres WHERE genre = ?)');
    params.push(loc.key);
  } else if (loc.kind === 'playlist') {
    from = 'playlist_entries e JOIN songs s ON s.id = e.song_id';
    conditions.push('e.playlist_id = ?');
    params.push(loc.key);
    order = 'e.position';
  } else if (loc.kind === 'liked') {
    conditions.push('s.starred_at IS NOT NULL');
    order = 's.starred_at DESC, s.sort_title, s.id';
  } else if (loc.kind === 'recent') {
    from = 'recent_history h JOIN songs s ON s.id = h.song_id';
    order = 'h.last DESC, s.id';
  }
  if (offline || loc.kind === 'downloads') conditions.push(available);
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  // Distinct songs by their most recent local listen, newest first.
  const recent = loc.kind === 'recent'
    ? `WITH recent_history AS (SELECT song_id, MAX(played_at) AS last FROM history GROUP BY song_id ORDER BY last DESC LIMIT ${RECENT_SONGS}) ` : '';
  return {
    with: recent, from: `FROM ${from} ${where}`, order, params,
    position: loc.kind === 'playlist' ? ', e.position AS position' : '',
  };
}

function entry(account: string, loc: Location, row: Row): CarItem {
  const item: CarItem = row.groupKind === 'song' ? {
    id: itemId(account, loc.kind, loc.key, row.id, row.position?.toString()),
    title: label(row.title), subtitle: row.subtitle ? label(row.subtitle) : undefined, playable: true, browsable: false,
  } : folder(itemId(account, row.groupKind, row.id), row.title, row.subtitle || undefined);
  if (row.artworkFile && /^[a-f0-9]{32}-[a-f0-9-]{36}\.img$/.test(row.artworkFile)) item.artworkFile = row.artworkFile;
  if (row.downloadArt && row.downloadArt.length <= 259 && /^art\/[A-Za-z0-9_~-]+-600\.jpg$/.test(row.downloadArt)) item.downloadArt = row.downloadArt;
  return item;
}

// Use one SQL window across result kinds. Exact album, artist and playlist matches rank ahead
// of songs that matched only because their artist or album appeared in the query.
type SearchKind = Group | 'song';
const searchKinds: SearchKind[] = ['song', 'album', 'artist', 'playlist', 'genre'];

function searchQuery(query: string, offline: boolean, offset: number, limit: number) {
  const clause = searchClause(query, 'x');
  if (!clause) return null;
  const params: BindValue[] = [];
  const selects = searchKinds.map((kind, index) => {
    const song = kind === 'song';
    const condition = song ? available.replace('s.id', 'x.id') : groupAvailable(kind);
    const rank = kind === 'genre' ? clause.rank.replaceAll('x.search_text', 'x.search_name') : clause.rank;
    const where = kind === 'genre' ? clause.where.replaceAll('x.search_text', 'x.search_name') : clause.where;
    params.push(...clause.rankParams, ...clause.params);
    return `SELECT ${song ? 'x.id' : groupId(kind)} AS id, x.${song ? 'title' : 'name'} AS title,
      ${song ? 'x.display_artist' : subtitle[kind]} AS subtitle, ${song ? 'x.cover_art' : groupCover(kind)} AS coverArt,
      '${kind}' AS groupKind, ${rank} AS rank, ${index} AS priority, length(x.search_name) AS nameLength
      FROM ${song ? 'songs' : table[kind]} x WHERE (${where}) ${offline ? 'AND ' + condition : ''}`;
  });
  return { sql: `${selects.join(' UNION ALL ')} ORDER BY rank, priority, nameLength, title, id LIMIT ? OFFSET ?`,
    params: [...params, limit, offset] };
}

/** Resolve the entity Android recognized, even when its words also match another entity's name. */
async function voiceId(account: string, query: string, voice: CarVoice, offline: boolean): Promise<string | undefined> {
  const { title, album, artist, playlist, genre } = voice;
  const focus = (voice.focus === undefined
    ? (title ? 'song' : album ? 'album' : artist ? 'artist' : playlist ? 'playlist' : genre ? 'genre' : undefined)
    : searchKinds.find(kind => kind === voice.focus));
  if (!focus) return;
  const name = { song: title, album, artist, playlist, genre }[focus] || query;
  const clause = searchClause(name, 'x');
  if (!clause) return;
  const song = focus === 'song';
  const ownName = !!{ song: title, album, artist, playlist, genre }[focus];
  const filters: string[] = [];
  const args: BindValue[] = [];
  if (artist && (song || focus === 'album')) {
    // Include credited artists on collaborations, along with the primary artist's sort key.
    const credits = song ? 'song_artists' : 'album_artists';
    const key = song ? 'song_id' : 'album_id';
    filters.push(`(x.sort_artist = ? OR x.artist_id IN (SELECT id FROM artists WHERE search_name = ?)
      OR x.id IN (SELECT c.${key} FROM ${credits} c JOIN artists a ON a.id = c.artist_id WHERE a.search_name = ?))`);
    args.push(sortKey(artist), normalizeText(artist), normalizeText(artist));
  }
  if (song && album) {
    filters.push('(x.sort_album = ? OR x.album_id IN (SELECT id FROM albums WHERE search_name = ?))');
    args.push(sortKey(album), normalizeText(album));
  }
  if (offline) filters.push(song ? available.replace('s.id', 'x.id') : groupAvailable(focus));
  const from = `SELECT ${song ? 'x.id' : groupId(focus)} AS id FROM ${song ? 'songs' : table[focus]} x WHERE`;
  const constrained = filters.length ? ' AND ' + filters.join(' AND ') : '';
  // Most structured requests name an exact title. Seek the existing sort index first, then
  // look for variations and titles with custom sort tags only when it misses.
  const sort = song ? 'sort_title' : focus === 'genre' ? 'search_name' : 'sort_name';
  const exact = normalizeText(name);
  const [fast] = await db().getAllAsync<{ id: string }>(
    `${from} x.${sort} = ? AND x.search_name = ?${constrained} ORDER BY id LIMIT 1`,
    [focus === 'genre' ? exact : sortKey(name), exact, ...args],
  );
  const match = fast ?? (await db().getAllAsync<{ id: string }>(
    `${from} ${ownName || focus === 'genre' ? clause.where.replaceAll('x.search_text', 'x.search_name') : clause.where}${constrained}
      ORDER BY ${clause.rank.replaceAll('x.search_text', 'x.search_name')}, length(x.search_name), id LIMIT 1`,
    [...clause.params, ...args, ...clause.rankParams],
  ))[0];
  return match && (song ? itemId(account, 'search', label(name), match.id) : itemId(account, focus, match.id));
}

const actionItem = (id: string, kind: Action, title: string = kind === 'play' ? 'Play' : 'Shuffle'): CarItem => ({
  id, title: label(title), icon: kind, playable: true, browsable: false,
});

// Windows a short fixed head (Liked songs, shortcuts) ahead of a SQL-paged list.
async function after(head: CarItem[], offset: number, limit: number, read: (offset: number, limit: number) => Promise<CarItem[]>) {
  const first = head.slice(offset, offset + limit);
  const rest = limit - first.length;
  return rest > 0 ? first.concat(await read(Math.max(0, offset - head.length), rest)) : first;
}

// Shortcuts first, then the albums played most recently on this phone.
async function home(account: string, loc: Location, offline: boolean, offset: number, limit: number) {
  const head: CarItem[] = [];
  const only = offline ? `AND ${available}` : '';
  const [shortcuts] = await db().getAllAsync<{ liked: number; songs: number; recent: number }>(`SELECT
    EXISTS(SELECT 1 FROM songs s WHERE s.starred_at IS NOT NULL ${only}) AS liked,
    EXISTS(SELECT 1 FROM songs s WHERE 1 ${only}) AS songs,
    EXISTS(SELECT 1 FROM history h CROSS JOIN songs s ON s.id = h.song_id WHERE 1 ${only}) AS recent`, []);
  if (shortcuts?.liked) {
    head.push(actionItem(itemId(account, 'liked', '', '', 'shuffle'), 'shuffle', 'Shuffle liked songs'));
  }
  if (shortcuts?.songs) {
    head.push(actionItem(itemId(account, offline ? 'downloads' : 'songs', '', '', 'shuffle'), 'shuffle',
      offline ? 'Shuffle downloads' : 'Shuffle all songs'));
  }
  const player = usePlayerStore.getState();
  if (canEditQueue() && player.index >= 0 && player.queue.length) head.push(folder(itemId(account, 'queue'), titles.queue, player.current?.title));
  if (shortcuts?.recent) {
    head.push(folder(itemId(account, 'recent'), titles.recent));
  } else {
    return head.slice(offset, offset + limit);
  }
  return after(head, offset, limit, async (start, count) => {
    if (start >= RECENT_ALBUMS) return [];
    const found = await mediaRows(`SELECT x.id, x.name AS title, ${subtitle.album} AS subtitle, x.cover_art AS coverArt, 'album' AS groupKind
      FROM (SELECT s.album_id, MAX(h.played_at) AS last FROM history h CROSS JOIN songs s ON s.id = h.song_id
        WHERE s.album_id <> '' ${only} GROUP BY s.album_id) r
      JOIN albums x ON x.id = r.album_id ORDER BY r.last DESC, x.id LIMIT ? OFFSET ?`, [Math.min(count, RECENT_ALBUMS - start), start]);
    return found.map(row => ({ ...entry(account, loc, row), group: 'Recent albums' }));
  });
}

// The current song and what plays after it, in traversal order. Selecting a row skips to it.
async function upNext(account: string, loc: Location, offset: number, limit: number): Promise<CarItem[]> {
  const { queue, index } = usePlayerStore.getState();
  if (index < 0 || !canEditQueue()) return [];
  const window = queue.slice(index, index + UP_NEXT + 1).map((item, i) => ({ item, position: index + i }))
    .slice(offset, offset + limit);
  if (!window.length) return [];
  const ids = [...new Set(window.map(w => w.item.songId))];
  const found = new Map((await mediaRows(`SELECT ${trackColumns} FROM songs s WHERE s.id IN (${ids.map(() => '?').join(', ')})`, ids))
    .map(row => [row.id, row]));
  if (!canEditQueue() || usePlayerStore.getState().queue !== queue) return [];
  return window.flatMap(({ item, position }) => {
    const row: Row | undefined = found.get(item.songId) ?? (item.label ? {
      id: item.songId, title: item.label, subtitle: item.detail ?? '', groupKind: 'song', artworkFile: null, downloadArt: null,
    } : undefined);
    if (!row) return [];
    const now = position === index ? (row.subtitle ? `Now playing · ${row.subtitle}` : 'Now playing') : row.subtitle;
    return [entry(account, { ...loc, key: item.occurrenceId }, { ...row, subtitle: now, position })];
  });
}

const bucketTitle = (key: string) => key === '0' ? '0–9' : key === 'other' ? 'Other' : key.toUpperCase();

// Match the same sort keys and indexes as the full listing. Keep albums and artists' media IDs
// independent of the folder used to reach them so focus and retained selections stay stable.
async function collections(account: string, loc: Location, offline: boolean, offset: number, limit: number) {
  const kind = loc.kind === 'alphabet' ? loc.key : loc.kind;
  const group = kind === 'albums' ? 'album' : kind === 'artists' ? 'artist' : kind === 'genres' ? 'genre' : 'playlist';
  const filters = offline ? [groupAvailable(group)] : [];
  const args: BindValue[] = [];
  const sort = group === 'genre' ? 'x.search_name' : 'x.sort_name';
  const from = () => `FROM ${table[group]} x ${filters.length ? 'WHERE ' + filters.join(' AND ') : ''}`;
  if (loc.kind === 'alphabet' && !loc.bucket) {
    const initials = await db().getAllAsync<{ initial: string }>(
      `SELECT DISTINCT substr(x.sort_name, 1, 1) AS initial ${from()}`, []);
    const keys = new Set(initials.map(({ initial }) => /^[a-z]$/.test(initial) ? initial : /^[0-9]$/.test(initial) ? '0' : 'other'));
    const ordered = [...keys].sort((a, b) => a === 'other' ? 1 : b === 'other' ? -1 : a.localeCompare(b));
    return ordered.slice(offset, offset + limit).map(key => folder(itemId(account, 'alphabet', kind, '', key), bucketTitle(key)));
  }
  if (loc.bucket === 'other') {
    filters.push("(x.sort_name < '0' OR (x.sort_name >= ':' AND x.sort_name < 'a') OR x.sort_name >= '{')");
  } else if (loc.bucket) {
    filters.push('x.sort_name >= ? AND x.sort_name < ?');
    args.push(loc.bucket, loc.bucket === '0' ? ':' : String.fromCharCode(loc.bucket.charCodeAt(0) + 1));
  }
  const order = `${sort}, ${group === 'album' ? 'x.sort_artist,' : ''} ${groupId(group)}`;
  const read = async (start: number, count: number) => (await mediaRows(
    `SELECT ${groupId(group)} AS id, x.name AS title, ${subtitle[group]} AS subtitle, ${groupCover(group)} AS coverArt,
      '${group}' AS groupKind ${from()} ORDER BY ${order} LIMIT ? OFFSET ?`, [...args, count, start]))
    .map(row => entry(account, loc, row));
  if (group === 'playlist') return after([folder(itemId(account, 'liked'), titles.liked)], offset, limit, read);
  if (loc.kind !== 'alphabet' && isIndexed(kind)) {
    const shortcut = folder(itemId(account, 'alphabet', kind), 'Jump to letter');
    if (offset === 0 && limit > PAGE) {
      const items = await read(0, limit);
      return items.length > PAGE ? [shortcut, ...items.slice(0, limit - 1)] : items;
    }
    const large = await db().getAllAsync(`SELECT 1 ${from()} ORDER BY ${order} LIMIT 1 OFFSET ?`, [PAGE]);
    if (large.length) {
      return after([shortcut], offset, limit, read);
    }
  }
  return read(offset, limit);
}

async function rows(account: string, loc: Location, offline: boolean, offset: number, limit: number): Promise<CarItem[]> {
  const { kind } = loc;
  if (kind === 'root' || kind === 'library') {
    // Offline mode already narrows every list to downloads, so Downloads can sit under Library.
    const shelves: Shelf[] = kind === 'root' ? ['home', 'playlists', 'liked', 'library'] : ['albums', 'artists', 'songs', 'downloads', 'genres'];
    return shelves.slice(offset, offset + limit).map(s => folder(itemId(account, s), titles[s]));
  }
  if (kind === 'home') return home(account, loc, offline, offset, limit);
  if (kind === 'queue') return upNext(account, loc, offset, limit);
  if (kind === 'search') {
    const query = searchQuery(loc.key, offline, offset, limit);
    return query ? (await mediaRows(query.sql, query.params)).map(row => entry(account, loc, row)) : [];
  }
  if (isIndexed(kind) || kind === 'playlists' || kind === 'genres' || kind === 'alphabet') {
    return collections(account, loc, offline, offset, limit);
  }
  const sql = tracks(loc, offline);
  const read = async (start: number, count: number) => (await mediaRows(`${sql.with}SELECT ${trackColumns}${sql.position} ${sql.from}
    ORDER BY ${sql.order} LIMIT ? OFFSET ?`, [...sql.params, count, start])).map(row => entry(account, loc, row));
  if (!hasActions(kind)) return read(offset, limit);
  const head = actions.map(a => actionItem(itemId(account, kind, loc.key, '', a), a));
  const first = head.slice(offset, offset + limit);
  const rest = limit - first.length;
  // An empty collection has nothing to play or shuffle.
  const tail = await read(Math.max(0, offset - head.length), Math.max(1, rest));
  return tail.length ? first.concat(tail.slice(0, rest)) : [];
}

export async function browse(parentId: string, offset: number, limit: number): Promise<CarItem[]> {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit <= 0) return [];
  const account = currentAccountId();
  if (!account) return parentId === 'root' && offset === 0 ? [signedOut] : [];
  const loc: Location | null = parentId === 'root' ? { kind: 'root', key: '', offset: 0, song: undefined } : location(account, parentId);
  if (!loc || loc.song || loc.action) return [];
  const start = offset + loc.offset;
  const end = Math.min(start + limit, loc.end ?? 2147483647);
  if (start >= end) return [];
  const epoch = dbEpoch();
  const offline = !networkAllowed();
  // Home, Up next and Recently played follow playback and history, which change every song.
  const live = loc.kind === 'home' || loc.kind === 'queue' || loc.kind === 'recent';
  const read = live ? (_: string, load: () => Promise<CarItem[]>) => load() : cached;
  const items = await read(JSON.stringify([epoch, offline, parentId, offset, limit]), async () => {
    const result = await rows(account, loc, offline, start, Math.min(end - start, PAGE + 1));
    // Keep large labels/IDs within a conservative share of Binder's 1 MiB buffer.
    // The continuation ends at the host's page boundary, so opening it cannot repeat page N+1.
    let chars = 0;
    for (let i = 0; i < result.length; i++) {
      const item = result[i];
      chars += item.id.length + item.title.length + (item.subtitle?.length ?? 0)
        + (item.artworkFile?.length ?? 0) + (item.downloadArt?.length ?? 0);
      if (i > 0 && (chars > 64000 || (i === PAGE - 1 && result.length > PAGE))) {
        result.splice(i, result.length - i, folder(itemId(account, loc.kind, loc.key, '', loc.bucket, (start + i) + '-' + end), 'More'));
        break;
      }
    }
    return result;
  });
  if (epoch !== dbEpoch() || offline !== !networkAllowed()) return [];
  return offline && !items.length && offset === 0 && !loc.offset && loc.kind !== 'search' ? [offlineEmpty] : items;
}

function searchId(account: string, query: string) {
  // Bound spoken input, including a transcript that ends mid-surrogate pair.
  const key = label(query.trim());
  if (!key) return null;
  try { return itemId(account, 'search', key); } catch { return null; }
}

export async function search(query: string, offset: number, limit: number): Promise<CarItem[]> {
  const account = currentAccountId();
  if (!account || !Number.isSafeInteger(offset) || offset < 0 || offset >= PAGE || !Number.isSafeInteger(limit) || limit <= 0) return [];
  const parent = searchId(account, query);
  if (!parent) return [];
  // Media3 announces this list's size before the host picks a page size. Keep 'More' in the
  // same slot for every page size, including hosts that request precisely the announced count.
  const items = await browse(parent, 0, 2147483647);
  return offset === 0 && limit >= items.length ? items : items.slice(offset, offset + limit);
}

export async function getItem(id: string): Promise<CarItem | null> {
  if (id === 'root') return folder(id, 'Synthy');
  const account = currentAccountId();
  if (!account) return id === signedOut.id ? signedOut : null;
  if (id === offlineEmpty.id) return networkAllowed() ? null : offlineEmpty;
  const loc = location(account, id);
  if (!loc) return null;
  if (loc.offset) return folder(id, 'More');
  const epoch = dbEpoch();
  const offline = !networkAllowed();
  let result: CarItem | null;
  if (loc.action) {
    result = actionItem(id, loc.action);
  } else if (loc.kind === 'queue' && loc.song) {
    const current = queueTarget(id) !== null;
    const [row] = current ? await mediaRows(`SELECT ${trackColumns} FROM songs s WHERE s.id = ?`, [loc.song]) : [];
    result = row && queueTarget(id) !== null ? { ...entry(account, loc, row), id } : null;
  } else if (loc.song) {
    const [row] = await mediaRows(`SELECT ${trackColumns} FROM songs s
      WHERE s.id = ? ${offline ? 'AND ' + available : ''}`, [loc.song]);
    result = row ? { ...entry(account, loc, row), id } : null;
  } else if (isGroup(loc.kind)) {
    const group = loc.kind;
    const [row] = await mediaRows(`SELECT ${groupId(group)} AS id, x.name AS title, ${subtitle[group]} AS subtitle,
      ${groupCover(group)} AS coverArt, '${group}' AS groupKind FROM ${table[group]} x
      WHERE ${groupId(group)} = ? ${offline ? 'AND ' + groupAvailable(group) : ''}`, [loc.key]);
    result = row ? entry(account, loc, row) : null;
  } else if (loc.kind === 'alphabet') {
    result = folder(id, loc.bucket ? bucketTitle(loc.bucket) : 'Jump to letter');
  } else {
    result = isShelf(loc.kind) ? folder(id, titles[loc.kind]) : null;
  }
  return dbEpoch() === epoch && offline === !networkAllowed() ? result : null;
}

export async function resumeItem(accountId: string, songId: string, positionSec: number): Promise<CarItem | null> {
  if (currentAccountId() !== accountId) return null;
  const epoch = dbEpoch();
  const offline = !networkAllowed();
  const [row] = await mediaRows(`SELECT ${trackColumns}, s.duration FROM songs s
    WHERE s.id = ? ${offline ? 'AND ' + available : ''}`, [songId], false);
  if (!row || dbEpoch() !== epoch || offline !== !networkAllowed()) return null;
  return {
    ...entry(accountId, { kind: 'songs', key: '', offset: 0 }, row),
    id: resumeMediaId(accountId),
    completion: row.duration && positionSec > 0 ? Math.min(1, positionSec / row.duration) : undefined,
  };
}

export const resumeMediaId = (accountId: string) => itemId(accountId, 'resume');

export async function resolvePlayback(request: { mediaId?: string; query?: string; voice?: CarVoice }): Promise<CarSelection | null> {
  const accountId = currentAccountId();
  if (!accountId) return null;
  const epoch = dbEpoch();
  const offline = !networkAllowed();
  let id = request.mediaId;
  let matchedSong = false;
  if (!id && request.query !== undefined) {
    const query = label(request.query.trim());
    if (isGenericVoice(query, request.voice)) {
      id = itemId(accountId, offline ? 'downloads' : 'songs', '', '', 'shuffle');
    } else if (request.voice) {
      id = await voiceId(accountId, query, request.voice, offline);
      matchedSong = !!id;
    }
    if (!id && query && !request.voice?.focus) {
      const best = searchQuery(query, offline, 0, 1);
      if (best) {
        const [match] = await db().getAllAsync<Pick<Row, 'id' | 'groupKind'>>(best.sql, best.params);
        if (match) {
          matchedSong = match.groupKind === 'song';
          id = match.groupKind === 'song' ? itemId(accountId, 'search', query, match.id) : itemId(accountId, match.groupKind, match.id);
        }
      }
    }
  }
  const loc = id && location(accountId, id);
  if (!loc || !isSource(loc.kind) || loc.offset || epoch !== dbEpoch()) return null;
  const shuffle = loc.action === 'shuffle';
  let context: PlayContext;
  if (isGroup(loc.kind)) {
    const parent = await getItem(itemId(accountId, loc.kind, loc.key));
    if (!parent || epoch !== dbEpoch()) return null;
    context = { kind: loc.kind, id: loc.key, title: parent.title };
  } else {
    context = loc.kind === 'search' ? { kind: 'search', title: label(loc.key) } :
      { kind: loc.kind === 'songs' || loc.kind === 'recent' ? 'library' : loc.kind, title: titles[loc.kind] };
  }
  let songIds: string[];
  let startIndex = 0;
  if (loc.kind === 'search') {
    if (!loc.song || !id || (!matchedSong && !await getItem(id))) return null;
    songIds = [loc.song];
  } else {
    const sql = tracks(loc, offline);
    const queue = await db().getAllAsync<{ id: string; position?: number }>(
      `${sql.with}SELECT s.id${sql.position} ${sql.from} ORDER BY ${sql.order}`, sql.params);
    songIds = queue.map(r => r.id);
    if (loc.song) {
      startIndex = queue.findIndex(r => r.id === loc.song && (loc.position === undefined || r.position === loc.position));
    }
  }
  return songIds.length && startIndex >= 0 && dbEpoch() === epoch && offline === !networkAllowed()
    ? { accountId, context, songIds, startIndex, shuffle } : null;
}

/** The queue index an Up next row refers to, while that row still names the same song. */
export function queueTarget(mediaId: string): number | null {
  if (!canEditQueue()) return null;
  const account = currentAccountId();
  const loc = account ? location(account, mediaId) : null;
  if (loc?.kind !== 'queue' || !loc.song || loc.position === undefined) return null;
  const item = usePlayerStore.getState().queue[loc.position];
  return item?.songId === loc.song && item.occurrenceId === loc.key ? loc.position : null;
}
