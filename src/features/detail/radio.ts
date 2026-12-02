// Internet radio: pure helpers for the /radio screen (no react-native / expo imports, bun-tested).
// Station data comes from Navidrome `getInternetRadioStations` (opensubsonic §3.10): it is not part of
// the SQLite catalog, so the last successful list is kept in memory per account.
//
// Writes are admin-only on Navidrome and follow the checked-write pattern (prior-art a.10): preflight
// where a stale edit could clobber someone else's change, send, then re-read and confirm.

import { NO_CODE, SubsonicError, friendlyMessage } from '@/api/errors';
import type { InternetRadioStation } from '@/api/types';

// ---------------------------------------------------------------------------
// URLs

const SCHEME_RE = /^([a-z][a-z0-9+.-]*):\/\//i;
const HTTP_URL_RE = /^https?:\/\/[^\s/?#]+[^\s]*$/i;
const BARE_HOST_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?([/?#]\S*)?$/i;

/** True for an absolute http(s) URL with a host and no whitespace (what the player accepts). */
export function isPlayableStreamUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  return HTTP_URL_RE.test(url.trim());
}

/**
 * Display host of a stream URL ("ice1.somafm.com", "radio.lan:8000"). User info is dropped so stream
 * credentials never reach the screen; default ports and a leading "www." are omitted. '' when unparseable.
 */
export function stationHost(url: string | null | undefined): string {
  const raw = (url ?? '').trim();
  const m = SCHEME_RE.exec(raw);
  if (!m) return '';
  const scheme = m[1]!.toLowerCase();
  let authority = raw.slice(m[0].length).split(/[/?#]/, 1)[0] ?? '';
  const at = authority.lastIndexOf('@');
  if (at >= 0) authority = authority.slice(at + 1);
  authority = authority.toLowerCase();
  if ((scheme === 'http' && authority.endsWith(':80')) || (scheme === 'https' && authority.endsWith(':443'))) {
    authority = authority.slice(0, authority.lastIndexOf(':'));
  }
  if (authority.startsWith('www.')) authority = authority.slice(4);
  return authority;
}

/**
 * Homepage URL safe to open in the in-app browser: http(s) only. A bare host ("somafm.com") gets
 * https://; other schemes (javascript:, file:, intent:) and junk return null.
 */
export function normalizeHomepage(url: string | null | undefined): string | null {
  const raw = (url ?? '').trim();
  if (!raw || /\s/.test(raw)) return null;
  const m = SCHEME_RE.exec(raw) ?? /^([a-z][a-z0-9+.-]*):/i.exec(raw);
  if (m) {
    const scheme = m[1]!.toLowerCase();
    // "host:port/path" parses like a scheme; treat it as a bare host.
    if (scheme !== 'http' && scheme !== 'https') return BARE_HOST_RE.test(raw) ? `https://${raw}` : null;
    return HTTP_URL_RE.test(raw) ? raw : null;
  }
  return BARE_HOST_RE.test(raw) ? `https://${raw}` : null;
}

// ---------------------------------------------------------------------------
// List

/** Name order (case- and accent-insensitive, numeric aware), id as the tiebreak. Returns a new array. */
export function sortStations(list: readonly InternetRadioStation[]): InternetRadioStation[] {
  return [...list].sort(
    (a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/** Station subtitle: the stream host, or honest fallback copy when the address cannot be read. */
export function stationSubtitle(s: Pick<InternetRadioStation, 'streamUrl'>): string {
  return stationHost(s.streamUrl) || (isPlayableStreamUrl(s.streamUrl) ? 'Internet radio' : 'No playable stream address');
}

export function stationCountLabel(n: number): string {
  return n === 1 ? '1 station' : `${n.toLocaleString('en-US')} stations`;
}

// ---------------------------------------------------------------------------
// Playback state (derived from the player store; confirmed state only, prior-art f.2)

export type RadioStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

export interface LiveSnapshot {
  liveStream: { id: string } | null;
  isPlaying: boolean;
  playIntent: boolean;
  error: string | null;
}

/**
 * Status of `stationId` (or of whatever station is live when omitted). Audible audio wins over a stored
 * error: the player keeps its last error until the next start, and a stream that recovered is playing.
 */
export function radioStatus(s: LiveSnapshot, stationId?: string): RadioStatus {
  const live = s.liveStream;
  if (!live || (stationId !== undefined && live.id !== stationId)) return 'idle';
  if (s.isPlaying) return 'playing';
  if (s.error) return 'error';
  if (s.playIntent) return 'loading';
  return 'paused';
}

export function radioStatusLabel(status: RadioStatus): string {
  switch (status) {
    case 'playing':
      return 'Playing';
    case 'loading':
      return 'Connecting…';
    case 'paused':
      return 'Paused';
    case 'error':
      return 'Could not play';
    case 'idle':
      return '';
  }
}

export type StationPress = 'toggle' | 'play' | 'offline' | 'noStream';

/**
 * What tapping a station does: the live, healthy station pauses/resumes; a live station that failed is
 * started again; any other station starts (needs a connection and a playable address).
 */
export function stationPressAction(
  s: LiveSnapshot,
  station: { id: string; streamUrl: string },
  offline: boolean,
): StationPress {
  const status = radioStatus(s, station.id);
  if (status !== 'idle' && status !== 'error') return 'toggle';
  if (!isPlayableStreamUrl(station.streamUrl)) return 'noStream';
  if (offline) return 'offline';
  return 'play';
}

// ---------------------------------------------------------------------------
// Memory cache (stations are not stored in SQLite)

interface CacheEntry {
  stations: InternetRadioStation[];
  fetchedAt: number;
}

const cache = new Map<string, CacheEntry>();

export const stationCache = {
  get(accountId: string): CacheEntry | undefined {
    return cache.get(accountId);
  },
  set(accountId: string, stations: readonly InternetRadioStation[], now = Date.now()): InternetRadioStation[] {
    const sorted = sortStations(stations);
    cache.set(accountId, { stations: sorted, fetchedAt: now });
    return sorted;
  },
  clear(accountId?: string): void {
    if (accountId === undefined) cache.clear();
    else cache.delete(accountId);
  },
};

// ---------------------------------------------------------------------------
// Admin form

export interface StationDraft {
  name: string;
  streamUrl: string;
  homepageUrl: string;
}

/** Validated values ready for create/update (homepage normalized, omitted when empty). */
export interface StationValues {
  name: string;
  streamUrl: string;
  homepageUrl?: string;
}

export type DraftErrors = Partial<Record<keyof StationDraft, string>>;

export const NAME_MAX = 200;

export function draftFrom(s?: InternetRadioStation | null): StationDraft {
  return { name: s?.name ?? '', streamUrl: s?.streamUrl ?? '', homepageUrl: s?.homePageUrl ?? '' };
}

export function validateDraft(d: StationDraft): { ok: true; value: StationValues } | { ok: false; errors: DraftErrors } {
  const errors: DraftErrors = {};
  const name = d.name.trim();
  const streamUrl = d.streamUrl.trim();
  const homepageRaw = d.homepageUrl.trim();
  if (!name) errors.name = 'Enter a name.';
  else if (name.length > NAME_MAX) errors.name = `Use ${NAME_MAX} characters or fewer.`;
  if (!streamUrl) errors.streamUrl = 'Enter the stream address.';
  else if (!isPlayableStreamUrl(streamUrl)) errors.streamUrl = 'Use an address that starts with http:// or https://.';
  let homepageUrl: string | undefined;
  if (homepageRaw) {
    const normalized = normalizeHomepage(homepageRaw);
    if (normalized) homepageUrl = normalized;
    else errors.homepageUrl = 'Use a web address, or leave this empty.';
  }
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: homepageUrl ? { name, streamUrl, homepageUrl } : { name, streamUrl } };
}

/** The station already has exactly these values. */
export function matchesValues(s: InternetRadioStation, v: StationValues): boolean {
  return s.name === v.name && s.streamUrl.trim() === v.streamUrl && (s.homePageUrl ?? '') === (v.homepageUrl ?? '');
}

/** Same server revision (what the user started editing is still what the server has). */
export function sameRevision(a: InternetRadioStation, b: InternetRadioStation): boolean {
  return a.name === b.name && a.streamUrl === b.streamUrl && (a.homePageUrl ?? '') === (b.homePageUrl ?? '');
}

/** The station a create added: a new id carrying the submitted values. */
export function findCreated(
  before: readonly InternetRadioStation[],
  after: readonly InternetRadioStation[],
  v: StationValues,
): InternetRadioStation | null {
  const known = new Set(before.map((s) => s.id));
  return after.find((s) => !known.has(s.id) && matchesValues(s, v)) ?? null;
}

// ---------------------------------------------------------------------------
// Checked writes

export class RadioWriteError extends Error {
  /** True when the write may have reached the server (the list should be refreshed). */
  readonly sent: boolean;
  constructor(message: string, sent: boolean) {
    super(message);
    this.name = 'RadioWriteError';
    this.sent = sent;
  }
}

export const RADIO_COPY = {
  unconfirmed: 'The server did not confirm this change. Refresh to see the server version.',
  confirmFailed: 'The change was sent, but the server could not be reached to confirm it. Refresh to check.',
  changed: 'This station changed in Navidrome. Refresh it before editing. Nothing was sent.',
  gone: 'This station is no longer on the server. Nothing was sent.',
  unknownOutcome: 'The server could not be reached to check whether this change was saved. Refresh to check.',
  duplicate: 'A station with this name and stream address already exists. Nothing was sent.',
  adminOnly: 'Only Navidrome admins can change radio stations.',
  offline: 'Radio needs a connection.',
  noStream: 'This station has no playable stream address.',
} as const;

export function radioWriteErrorText(e: unknown): string {
  if (e instanceof RadioWriteError) return e.message;
  if (e instanceof SubsonicError && e.kind === 'forbidden') return RADIO_COPY.adminOnly;
  return friendlyMessage(e);
}

/** The client calls a station write needs (SubsonicClient satisfies it via a thin adapter). */
export interface RadioApi {
  list(): Promise<InternetRadioStation[]>;
  create(streamUrl: string, name: string, homepageUrl?: string): Promise<void>;
  update(id: string, streamUrl: string, name: string, homepageUrl?: string): Promise<void>;
  remove(id: string): Promise<void>;
}

async function reread(api: RadioApi): Promise<InternetRadioStation[]> {
  try {
    return await api.list();
  } catch {
    throw new RadioWriteError(RADIO_COPY.confirmFailed, true);
  }
}

export interface WriteResult {
  stations: InternetRadioStation[];
  station: InternetRadioStation | null;
}

/**
 * The server answered and refused the write (a Subsonic error code, or an HTTP 4xx other than 408/429),
 * so nothing changed. Timeouts, network failures, 5xx and unreadable answers are ambiguous: the write may
 * have been applied before the failure.
 */
export function isDefinitiveRejection(e: unknown): boolean {
  if (!(e instanceof SubsonicError)) return false;
  if (e.timedOut) return false;
  if (e.code !== NO_CODE) return true;
  const h = e.httpStatus;
  return h !== undefined && h >= 400 && h < 500 && h !== 408 && h !== 429;
}

/**
 * A write call failed. When the failure is ambiguous, re-read: if the server shows the intended result,
 * the write landed and counts as done; if it clearly did not, the original error stands; if the server
 * cannot be read, the outcome is unknown and the caller should refresh.
 */
async function settleFailedWrite(
  api: RadioApi,
  e: unknown,
  confirm: (after: InternetRadioStation[]) => WriteResult | null,
): Promise<WriteResult> {
  if (isDefinitiveRejection(e)) throw e;
  let after: InternetRadioStation[];
  try {
    after = await api.list();
  } catch {
    throw new RadioWriteError(RADIO_COPY.unknownOutcome, true);
  }
  const done = confirm(after);
  if (done) return done;
  throw e;
}

/** Same name and stream address (what a duplicate add would look like). */
function sameStation(s: InternetRadioStation, v: StationValues): boolean {
  return s.name === v.name && s.streamUrl.trim() === v.streamUrl;
}

/**
 * Create, then confirm a new station with exactly these values appeared. Refuses an exact duplicate (same
 * name and stream address), which is also what a retry after an unconfirmed add would otherwise create.
 */
export async function createStation(api: RadioApi, v: StationValues): Promise<WriteResult> {
  const before = await api.list();
  if (before.some((s) => sameStation(s, v))) throw new RadioWriteError(RADIO_COPY.duplicate, false);
  const confirm = (after: InternetRadioStation[]): WriteResult | null => {
    const station = findCreated(before, after, v);
    return station ? { stations: after, station } : null;
  };
  try {
    await api.create(v.streamUrl, v.name, v.homepageUrl);
  } catch (e) {
    return settleFailedWrite(api, e, confirm);
  }
  const after = await reread(api);
  const done = confirm(after);
  if (!done) throw new RadioWriteError(RADIO_COPY.unconfirmed, true);
  return done;
}

/**
 * Preflight (the server still has the revision the user edited), update, then confirm. The homepage is
 * always sent: Navidrome clears it when the parameter is omitted, which is what an emptied field means.
 */
export async function updateStation(api: RadioApi, original: InternetRadioStation, v: StationValues): Promise<WriteResult> {
  const current = await api.list();
  const server = current.find((s) => s.id === original.id);
  if (!server) throw new RadioWriteError(RADIO_COPY.gone, false);
  if (!sameRevision(server, original)) throw new RadioWriteError(RADIO_COPY.changed, false);
  if (matchesValues(server, v)) return { stations: current, station: server };
  const confirm = (after: InternetRadioStation[]): WriteResult | null => {
    const station = after.find((s) => s.id === original.id);
    return station && matchesValues(station, v) ? { stations: after, station } : null;
  };
  try {
    await api.update(original.id, v.streamUrl, v.name, v.homepageUrl);
  } catch (e) {
    return settleFailedWrite(api, e, confirm);
  }
  const after = await reread(api);
  const done = confirm(after);
  if (!done) throw new RadioWriteError(RADIO_COPY.unconfirmed, true);
  return done;
}

/**
 * Delete, then confirm the id is gone. A failed delete of a station that is already gone (removed from
 * another device; Navidrome answers "data not found") counts as done once the server list confirms it.
 */
export async function deleteStation(api: RadioApi, id: string): Promise<WriteResult> {
  try {
    await api.remove(id);
  } catch (e) {
    let current: InternetRadioStation[];
    try {
      current = await api.list();
    } catch {
      throw e;
    }
    if (!current.some((s) => s.id === id)) return { stations: current, station: null };
    throw e;
  }
  const after = await reread(api);
  if (after.some((s) => s.id === id)) throw new RadioWriteError(RADIO_COPY.unconfirmed, true);
  return { stations: after, station: null };
}
