// SubsonicClient: signed requests, envelope checks, timeouts, in-flight GET dedupe and
// typed endpoints. Every typed endpoint unwraps its payload key and defaults absent
// arrays to [] (Navidrome sends empty collections as `{}`).

import { SubsonicError, TOO_LARGE, httpError, registerSecret } from './errors';
import type {
  Account,
  Album,
  AlbumInfo,
  AlbumListType,
  Artist,
  ArtistIndex,
  ArtistInfo2,
  ArtistsResponse,
  Bookmark,
  ClientInfo,
  Genre,
  InternetRadioStation,
  JukeboxPlaylist,
  JukeboxStatus,
  MusicFolder,
  NowPlayingEntry,
  OpenSubsonicExtension,
  Params,
  PlayQueue,
  PlayQueueByIndex,
  Playlist,
  ScanStatus,
  SearchResult3,
  Share,
  Song,
  Starred2,
  StructuredLyrics,
  User,
  TranscodeDecision,
} from './types';
import {
  CLIENT_NAME,
  appendParams,
  authPairs,
  coverArtUrl,
  downloadUrl,
  encodePairs,
  restEndpoint,
  streamUrl,
  transcodeStreamUrl,
  type CoverSize,
  type StreamQuality,
} from './urls';
import { assertNetworkAllowed, onNetworkBlocked } from './networkPolicy';
import { platformFetch } from './platformFetch';
import { guardedFetch } from './transport';
import {
  abortError,
  checkEnvelope,
  DEFAULT_TIMEOUT_MS,
  fetchEnvelope,
  fetchText,
  parseEnvelope,
  readEnvelope,
  type ResponseObject,
} from './response';
import { completePlaylist } from './playlistValidation';
import { parseTranscodeDecision } from './transcoding';

export {
  abortError,
  checkEnvelope,
  DEFAULT_TIMEOUT_MS,
  fetchEnvelope,
  fetchText,
  parseEnvelope,
  type FetchOptions,
  type ResponseObject,
} from './response';
export type { Account } from './types';

/** Timeout for large sync pages (search3 with hundreds of songs, getPlaylist of big lists). */
export const SYNC_TIMEOUT_MS = 60_000;
/** Longest GET URL we will send when formPost is not available. */
export const MAX_GET_URL = 8192;

export interface CallInit {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Share an identical in-flight read (default true, with independent caller cancellation). */
  dedupe?: boolean;
}

export interface ClientOptions {
  clientName?: string;
  fetchImpl?: typeof fetch;
  defaultTimeoutMs?: number;
}

export type PlaybackState = 'starting' | 'playing' | 'paused' | 'stopped';

export interface PlaybackReport {
  mediaId: string;
  positionMs: number;
  state: PlaybackState;
  playbackRate?: number;
  ignoreScrobble?: boolean;
}

export interface StarTargets {
  id?: string[];
  albumId?: string[];
  artistId?: string[];
}

export interface PlaylistChanges {
  name?: string;
  comment?: string;
  public?: boolean;
  songIdsToAdd?: string[];
  songIndexesToRemove?: number[];
}

export type JukeboxAction =
  | 'get'
  | 'status'
  | 'set'
  | 'start'
  | 'stop'
  | 'skip'
  | 'add'
  | 'clear'
  | 'remove'
  | 'shuffle'
  | 'setGain';

const arr = <T>(v: T[] | null | undefined): T[] => (Array.isArray(v) ? v : []);

const READ_PREFIXES = ['get', 'search', 'ping'];
function isReadMethod(method: string): boolean {
  return READ_PREFIXES.some((p) => method.startsWith(p));
}

export class SubsonicClient {
  readonly account: Account;
  readonly clientName: string;
  private readonly fetchImpl: typeof fetch;
  private readonly defaultTimeoutMs: number;
  private readonly inflight = new Map<string, { promise: Promise<ResponseObject>; controller: AbortController; readers: number }>();

  constructor(account: Account, opts: ClientOptions = {}) {
    this.account = account;
    this.clientName = opts.clientName ?? CLIENT_NAME;
    this.fetchImpl = opts.fetchImpl ?? platformFetch;
    this.defaultTimeoutMs = opts.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    registerSecret(account.token);
    registerSecret(account.salt);
    registerSecret(`${account.token}:${account.salt}`);
  }

  /** True when the server advertises the OpenSubsonic extension (optionally a specific version). */
  has(ext: string, version?: number): boolean {
    const versions = this.account.extensions[ext];
    if (!versions) return false;
    return version === undefined ? true : versions.includes(version);
  }

  // -------------------------------------------------------------------------
  // Generic transport

  /** Returns the `subsonic-response` object (status already checked); the payload key sits on it. */
  async get<T = ResponseObject>(method: string, params?: Params, init?: CallInit): Promise<T> {
    assertNetworkAllowed();
    const query = encodePairs(appendParams([], params));
    if (!isReadMethod(method) || init?.dedupe === false) return this.send('GET', method, params, init) as Promise<T>;
    if (init?.signal?.aborted) throw abortError();
    const key = `${method}?${query}|${init?.timeoutMs ?? this.defaultTimeoutMs}`;
    let shared = this.inflight.get(key);
    if (!shared) {
      const controller = new AbortController();
      const promise = this.send('GET', method, params, { ...init, signal: controller.signal }).finally(() => {
        if (this.inflight.get(key)?.controller === controller) this.inflight.delete(key);
      });
      shared = { promise, controller, readers: 0 };
      this.inflight.set(key, shared);
    }
    const entry = shared;
    entry.readers++;
    const signal = init?.signal;
    if (!signal) return entry.promise.finally(() => { entry.readers--; }) as Promise<T>;
    return new Promise<T>((resolve, reject) => {
      const cancel = () => {
        if (--entry.readers === 0) {
          if (this.inflight.get(key) === entry) this.inflight.delete(key);
          entry.controller.abort();
        }
        reject(abortError());
      };
      if (signal.aborted) cancel();
      else signal.addEventListener('abort', cancel, { once: true });
      entry.promise.then(value => resolve(value as T), reject).finally(() => {
        signal.removeEventListener('abort', cancel);
        if (!signal.aborted) entry.readers--;
      });
    });
  }

  /**
   * Sends a write or a long parameter list. Uses `application/x-www-form-urlencoded` POST when
   * `formPost` is advertised; otherwise a GET, refusing URLs longer than MAX_GET_URL.
   */
  async post<T = ResponseObject>(method: string, params?: Params, init?: CallInit): Promise<T> {
    assertNetworkAllowed();
    // Verification after a write must start after the mutation, even when a screen has an older read in flight.
    this.inflight.clear();
    try {
      if (this.has('formPost')) return await this.send('POST', method, params, init) as T;
      const url = this.url(method, params);
      if (url.length > MAX_GET_URL) throw new SubsonicError(TOO_LARGE, { kind: 'invalid', method });
      return await this.send('GET', method, params, init) as T;
    } finally {
      this.inflight.clear();
    }
  }

  /** Signed REST URL (credentials included: never persist or log it). */
  url(method: string, params?: Params): string {
    const pairs = appendParams(authPairs(this.account, this.clientName), params);
    return `${restEndpoint(this.account.baseUrl, method)}?${encodePairs(pairs)}`;
  }

  streamUrl(songId: string, q: StreamQuality, opts?: { timeOffsetSec?: number }): string {
    return streamUrl(this.account, songId, q, { ...opts, clientName: this.clientName });
  }

  downloadUrl(songId: string, q: StreamQuality): string {
    return downloadUrl(this.account, songId, q, this.clientName);
  }

  coverArtUrl(coverArtId: string, size: CoverSize): string {
    return coverArtUrl(this.account, coverArtId, size, this.clientName);
  }

  async getTranscodeDecision(mediaId: string, clientInfo: ClientInfo, init?: CallInit): Promise<TranscodeDecision> {
    const method = 'getTranscodeDecision';
    const env = checkEnvelope(await fetchEnvelope(this.fetchImpl, this.url(method, { mediaId, mediaType: 'song' }), {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(clientInfo),
    }, { method, timeoutMs: init?.timeoutMs ?? this.defaultTimeoutMs, signal: init?.signal }), method);
    return parseTranscodeDecision(env.transcodeDecision);
  }

  getTranscodeStreamUrl(mediaId: string, transcodeParams: string, opts?: { offsetSec?: number }): string {
    registerSecret(transcodeParams);
    return transcodeStreamUrl(this.account, mediaId, transcodeParams, { ...opts, clientName: this.clientName });
  }

  /** A 410 is TranscodeExpiredError, recovery='renegotiate'; callers obtain a fresh decision. */
  async getTranscodeStream(mediaId: string, transcodeParams: string, opts: CallInit & { offsetSec?: number } = {}): Promise<Response> {
    assertNetworkAllowed();
    if (opts.signal?.aborted) throw abortError();
    const controller = new AbortController();
    const abort = () => controller.abort();
    const unsubscribe = onNetworkBlocked(abort);
    opts.signal?.addEventListener('abort', abort);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; abort(); }, opts.timeoutMs ?? this.defaultTimeoutMs);
    try {
      const res = await guardedFetch(this.getTranscodeStreamUrl(mediaId, transcodeParams, opts), { signal: controller.signal }, this.fetchImpl);
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        throw httpError(res.status, 'getTranscodeStream', res.headers.get('retry-after'));
      }
      const contentType = res.headers.get('content-type') ?? '';
      if (contentType.includes('json')) {
        const env = parseEnvelope(await res.text());
        if (env) checkEnvelope(env, 'getTranscodeStream');
      }
      if (!/^(audio\/|application\/(?:octet-stream|ogg))/i.test(contentType)) {
        await res.body?.cancel().catch(() => undefined);
        throw new SubsonicError('Invalid transcode stream response', { kind: 'invalid', method: 'getTranscodeStream' });
      }
      return res;
    } catch (e) {
      if (e instanceof SubsonicError) throw e;
      assertNetworkAllowed();
      if (opts.signal?.aborted) throw abortError();
      throw new SubsonicError(timedOut ? 'Request timed out' : 'Network request failed', {
        kind: 'network', method: 'getTranscodeStream', timedOut,
      });
    } finally {
      clearTimeout(timer); unsubscribe(); opts.signal?.removeEventListener('abort', abort);
    }
  }

  private async send(
    httpMethod: 'GET' | 'POST',
    method: string,
    params: Params | undefined,
    init: CallInit | undefined,
  ): Promise<ResponseObject> {
    const pairs = appendParams(authPairs(this.account, this.clientName), params);
    const endpoint = restEndpoint(this.account.baseUrl, method);
    const body = encodePairs(pairs);
    const opts = { method, timeoutMs: init?.timeoutMs ?? this.defaultTimeoutMs, signal: init?.signal };
    const env =
      httpMethod === 'POST'
        ? await fetchEnvelope(
            this.fetchImpl,
            endpoint,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
              body,
            },
            opts,
          )
        : await fetchEnvelope(this.fetchImpl, `${endpoint}?${body}`, { headers: { Accept: 'application/json' } }, opts);
    return checkEnvelope(env, method);
  }

  private async payload<T>(method: string, key: string, params?: Params, init?: CallInit): Promise<T | undefined> {
    const env = await this.get<ResponseObject>(method, params, init);
    return env[key] as T | undefined;
  }

  // -------------------------------------------------------------------------
  // System

  ping(init?: CallInit): Promise<ResponseObject> {
    return this.get<ResponseObject>('ping', undefined, init);
  }

  async getOpenSubsonicExtensions(init?: CallInit): Promise<OpenSubsonicExtension[]> {
    return arr(await this.payload<OpenSubsonicExtension[]>('getOpenSubsonicExtensions', 'openSubsonicExtensions', undefined, init));
  }

  async getScanStatus(init?: CallInit): Promise<ScanStatus> {
    const s = await this.payload<ScanStatus>('getScanStatus', 'scanStatus', undefined, init);
    return s ?? { scanning: false, count: 0 };
  }

  async startScan(full = false, init?: CallInit): Promise<ScanStatus> {
    const env = await this.post<ResponseObject>('startScan', { fullScan: full || undefined }, init);
    return (env.scanStatus as ScanStatus | undefined) ?? { scanning: true, count: 0 };
  }

  /** Conditional GET for cached, display-only projections. Authoritative reads keep their own path. */
  async displayMetadata(method: 'getMusicFolders' | 'getAlbumList2', params: Params,
    previous: { etag: string | null; modified: string | null } | null, signal: AbortSignal) {
    const headers: Record<string, string> = { Accept: 'application/json', 'Cache-Control': 'no-cache' };
    if (previous?.etag) headers['If-None-Match'] = previous.etag;
    else if (previous?.modified) headers['If-Modified-Since'] = previous.modified;
    const conditional = !!(previous?.etag || previous?.modified);
    const { res, text } = await fetchText(this.fetchImpl, this.url(method, params), { headers }, {
      method, signal, conditional, timeoutMs: this.defaultTimeoutMs,
    });
    const unchanged = conditional && res.status === 304;
    const etag = res.headers.get('etag') ?? (unchanged ? previous?.etag ?? null : null);
    const modified = res.headers.get('last-modified') ?? (unchanged ? previous?.modified ?? null : null);
    const policy = res.headers.get('cache-control');
    if (unchanged) return { envelope: null, etag, modified, policy };
    return { envelope: checkEnvelope(readEnvelope(res, text, method), method), etag, modified, policy };
  }

  async getMusicFolders(init?: CallInit): Promise<MusicFolder[]> {
    const r = await this.payload<{ musicFolder?: MusicFolder[] }>('getMusicFolders', 'musicFolders', undefined, init);
    return arr(r?.musicFolder);
  }

  async getUser(init?: CallInit): Promise<User> {
    const u = await this.payload<User>('getUser', 'user', { username: this.account.username }, init);
    if (!u) throw new SubsonicError('The server omitted the user.', { kind: 'invalid', method: 'getUser' });
    return u;
  }

  // -------------------------------------------------------------------------
  // Browsing

  async getArtists(musicFolderId?: number | null, init?: CallInit): Promise<ArtistsResponse & { index: ArtistIndex[] }> {
    const r = await this.payload<ArtistsResponse>('getArtists', 'artists', { musicFolderId }, init);
    return {
      lastModified: r?.lastModified ?? 0,
      ignoredArticles: r?.ignoredArticles ?? '',
      index: arr(r?.index).map((i) => ({ name: i.name, artist: arr(i.artist) })),
    };
  }

  async getArtist(id: string, init?: CallInit): Promise<Artist & { album: Album[] }> {
    const a = await this.payload<Artist>('getArtist', 'artist', { id }, init);
    if (!a) throw notFound('getArtist');
    return { ...a, album: arr(a.album) };
  }

  async getArtistInfo2(id: string, count?: number, init?: CallInit): Promise<ArtistInfo2 & { similarArtist: Artist[] }> {
    const info = await this.payload<ArtistInfo2>('getArtistInfo2', 'artistInfo2', { id, count }, init);
    return { ...info, similarArtist: arr(info?.similarArtist) };
  }

  async getAlbum(id: string, init?: CallInit): Promise<Album & { song: Song[] }> {
    const a = await this.payload<Album>('getAlbum', 'album', { id }, init);
    if (!a) throw notFound('getAlbum');
    return { ...a, song: arr(a.song) };
  }

  async getSong(id: string, init?: CallInit): Promise<Song> {
    const s = await this.payload<Song>('getSong', 'song', { id }, init);
    if (!s) throw notFound('getSong');
    return s;
  }

  async getAlbumInfo2(id: string, init?: CallInit): Promise<AlbumInfo> {
    return (await this.payload<AlbumInfo>('getAlbumInfo2', 'albumInfo', { id }, init)) ?? {};
  }

  async getSimilarSongs(id: string, count?: number, init?: CallInit): Promise<Song[]> {
    const r = await this.payload<{ song?: Song[] }>('getSimilarSongs', 'similarSongs', { id, count }, init);
    return arr(r?.song);
  }

  async getSimilarSongs2(id: string, count?: number, init?: CallInit): Promise<Song[]> {
    const r = await this.payload<{ song?: Song[] }>('getSimilarSongs2', 'similarSongs2', { id, count }, init);
    return arr(r?.song);
  }

  /** Uses `id` when topSongsByArtistId is advertised (ND falls back to the name). Often empty on ND. */
  async getTopSongs(artistName: string, artistId?: string, count?: number, init?: CallInit): Promise<Song[]> {
    const id = artistId && this.has('topSongsByArtistId') ? artistId : undefined;
    const r = await this.payload<{ song?: Song[] }>('getTopSongs', 'topSongs', { artist: artistName, id, count }, init);
    return arr(r?.song);
  }

  // -------------------------------------------------------------------------
  // Lists

  async getAlbumList2(
    type: AlbumListType,
    opts: {
      size?: number;
      offset?: number;
      fromYear?: number;
      toYear?: number;
      genre?: string;
      musicFolderId?: number | null;
    } = {},
    init?: CallInit,
  ): Promise<Album[]> {
    const r = await this.payload<{ album?: Album[] }>(
      'getAlbumList2',
      'albumList2',
      {
        type,
        size: opts.size,
        offset: opts.offset,
        fromYear: opts.fromYear,
        toYear: opts.toYear,
        genre: opts.genre,
        musicFolderId: opts.musicFolderId,
      },
      init,
    );
    return arr(r?.album);
  }

  async getRandomSongs(
    opts: { size?: number; genre?: string; fromYear?: number; toYear?: number; musicFolderId?: number | null } = {},
    init?: CallInit,
  ): Promise<Song[]> {
    const r = await this.payload<{ song?: Song[] }>(
      'getRandomSongs',
      'randomSongs',
      { size: opts.size, genre: opts.genre, fromYear: opts.fromYear, toYear: opts.toYear, musicFolderId: opts.musicFolderId },
      // Random results must never be shared between callers.
      { ...init, dedupe: false },
    );
    return arr(r?.song);
  }

  async getSongsByGenre(
    genre: string,
    count?: number,
    offset?: number,
    musicFolderId?: number | null,
    init?: CallInit,
  ): Promise<Song[]> {
    const r = await this.payload<{ song?: Song[] }>(
      'getSongsByGenre',
      'songsByGenre',
      { genre, count, offset, musicFolderId },
      init,
    );
    return arr(r?.song);
  }

  async getStarred2(musicFolderId?: number | null, init?: CallInit): Promise<Starred2> {
    const r = await this.payload<Partial<Starred2>>('getStarred2', 'starred2', { musicFolderId }, init);
    return { artist: arr(r?.artist), album: arr(r?.album), song: arr(r?.song) };
  }

  async getNowPlaying(init?: CallInit): Promise<NowPlayingEntry[]> {
    const r = await this.payload<{ entry?: NowPlayingEntry[] }>('getNowPlaying', 'nowPlaying', undefined, init);
    return arr(r?.entry);
  }

  async getGenres(init?: CallInit): Promise<Genre[]> {
    const r = await this.payload<{ genre?: Genre[] }>('getGenres', 'genres', undefined, init);
    return arr(r?.genre);
  }

  // -------------------------------------------------------------------------
  // Search

  /** `query: ""` returns the whole library in stable order (sync paging). Count 0 skips a kind. */
  async search3(
    query: string,
    opts: {
      artistCount?: number;
      artistOffset?: number;
      albumCount?: number;
      albumOffset?: number;
      songCount?: number;
      songOffset?: number;
      musicFolderId?: number | null;
    } = {},
    init?: CallInit,
  ): Promise<SearchResult3> {
    const big = (opts.songCount ?? 0) + (opts.albumCount ?? 0) + (opts.artistCount ?? 0) > 300;
    const r = await this.payload<Partial<SearchResult3>>(
      'search3',
      'searchResult3',
      {
        query,
        artistCount: opts.artistCount,
        artistOffset: opts.artistOffset,
        albumCount: opts.albumCount,
        albumOffset: opts.albumOffset,
        songCount: opts.songCount,
        songOffset: opts.songOffset,
        musicFolderId: opts.musicFolderId,
      },
      { signal: init?.signal, timeoutMs: init?.timeoutMs ?? (big ? SYNC_TIMEOUT_MS : undefined) },
    );
    if (!r) throw new SubsonicError('The server omitted searchResult3.', { kind: 'invalid', method: 'search3' });
    return { artist: arr(r.artist), album: arr(r.album), song: arr(r.song) };
  }

  // -------------------------------------------------------------------------
  // Playlists

  async getPlaylists(init?: CallInit): Promise<Playlist[]> {
    const r = await this.payload<{ playlist?: Playlist[] }>('getPlaylists', 'playlists', undefined, init);
    return arr(r?.playlist);
  }

  async getPlaylist(id: string, init?: CallInit): Promise<Playlist & { entry: Song[] }> {
    const p = await this.payload<Playlist>('getPlaylist', 'playlist', { id }, {
      signal: init?.signal,
      timeoutMs: init?.timeoutMs ?? SYNC_TIMEOUT_MS,
    });
    if (!p) throw notFound('getPlaylist');
    if (!completePlaylist(p, id)) throw new SubsonicError('Incomplete playlist response', { kind: 'invalid', method: 'getPlaylist' });
    return { ...p, entry: arr(p.entry) };
  }

  async createPlaylist(name: string, songIds: string[], init?: CallInit): Promise<Playlist & { entry: Song[] }> {
    const env = await this.post<ResponseObject>('createPlaylist', { name, songId: songIds }, init);
    const p = env.playlist as Playlist | undefined;
    if (p) {
      if (!completePlaylist(p, p.id)) throw new SubsonicError('Incomplete playlist response', { kind: 'invalid', method: 'createPlaylist' });
      return { ...p, entry: arr(p.entry) };
    }
    // Pre-1.14 servers return an empty body; find the new playlist by name.
    const all = await this.getPlaylists(init);
    const created = all.filter((x) => x.name === name).sort((a, b) => b.created.localeCompare(a.created))[0];
    if (!created) throw notFound('createPlaylist');
    return this.getPlaylist(created.id, init);
  }

  /** Replaces the whole track list (createPlaylist with playlistId). Duplicates are kept. */
  async replacePlaylistSongs(playlistId: string, songIds: string[], init?: CallInit): Promise<Playlist & { entry: Song[] }> {
    const env = await this.post<ResponseObject>('createPlaylist', { playlistId, songId: songIds }, init);
    const p = env.playlist as Playlist | undefined;
    if (p) {
      if (!completePlaylist(p, playlistId)) throw new SubsonicError('Incomplete playlist response', { kind: 'invalid', method: 'createPlaylist' });
      return { ...p, entry: arr(p.entry) };
    }
    return this.getPlaylist(playlistId, init);
  }

  /** ND applies removals to the original indices first, then appends additions. */
  async updatePlaylist(playlistId: string, changes: PlaylistChanges, init?: CallInit): Promise<void> {
    await this.post('updatePlaylist', {
      playlistId,
      name: changes.name,
      comment: changes.comment,
      public: changes.public,
      songIdToAdd: changes.songIdsToAdd?.length ? changes.songIdsToAdd : undefined,
      songIndexToRemove: changes.songIndexesToRemove?.length ? changes.songIndexesToRemove : undefined,
    }, init);
  }

  async deletePlaylist(id: string, init?: CallInit): Promise<void> {
    await this.post('deletePlaylist', { id }, init);
  }

  // -------------------------------------------------------------------------
  // Annotation

  async star(ids: StarTargets, init?: CallInit): Promise<void> {
    if (!hasTargets(ids)) return;
    await this.post('star', starParams(ids), init);
  }

  async unstar(ids: StarTargets, init?: CallInit): Promise<void> {
    if (!hasTargets(ids)) return;
    await this.post('unstar', starParams(ids), init);
  }

  /** ND does not range-check ratings, so clamp to 0–5 (0 clears). */
  async setRating(id: string, rating: number, init?: CallInit): Promise<void> {
    const r = Math.min(5, Math.max(0, Math.round(Number.isFinite(rating) ? rating : 0)));
    await this.post('setRating', { id, rating: r }, init);
  }

  /** Batch scrobble: `id` and `time` (epoch ms) are sent as repeated pairs. */
  async scrobble(entries: { id: string; time: number }[], submission: boolean, init?: CallInit): Promise<void> {
    if (!entries.length) return;
    await this.post('scrobble', {
      id: entries.map((e) => e.id),
      time: entries.map((e) => Math.round(e.time)),
      submission,
    }, init);
  }

  async reportPlayback(p: PlaybackReport, init?: CallInit): Promise<void> {
    const rate = p.playbackRate !== undefined && Number.isFinite(p.playbackRate) && p.playbackRate > 0 ? p.playbackRate : 1;
    await this.post('reportPlayback', {
      mediaId: p.mediaId,
      mediaType: 'song',
      positionMs: Math.max(0, Math.round(p.positionMs)),
      state: p.state,
      playbackRate: rate,
      ignoreScrobble: p.ignoreScrobble ? true : undefined,
    }, init);
  }

  // -------------------------------------------------------------------------
  // Lyrics

  /** Requests enhanced (multi-layer) lyrics when songLyrics v2 is advertised. */
  async getLyricsBySongId(id: string, init?: CallInit): Promise<StructuredLyrics[]> {
    const enhanced = this.has('songLyrics', 2) ? true : undefined;
    const r = await this.payload<{ structuredLyrics?: StructuredLyrics[] }>(
      'getLyricsBySongId',
      'lyricsList',
      { id, enhanced },
      init,
    );
    return arr(r?.structuredLyrics).map((l) => ({ ...l, line: arr(l.line) }));
  }

  /** Legacy plain-text lyrics ("" when none). */
  async getLyrics(artist: string, title: string, init?: CallInit): Promise<string> {
    const r = await this.payload<{ value?: string }>('getLyrics', 'lyrics', { artist, title }, init);
    return r?.value ?? '';
  }

  // -------------------------------------------------------------------------
  // Play queue

  /** Returns null when the server has no saved queue. `currentIndex` is clamped into range. */
  async getPlayQueueByIndex(init?: CallInit): Promise<(PlayQueueByIndex & { entry: Song[]; currentIndex: number }) | null> {
    const q = await this.payload<PlayQueueByIndex>('getPlayQueueByIndex', 'playQueueByIndex', undefined, init);
    const entry = arr(q?.entry);
    if (!q || !entry.length) return null;
    const currentIndex = Math.min(entry.length - 1, Math.max(0, q.currentIndex ?? 0));
    return { ...q, entry, currentIndex, position: q.position ?? 0 };
  }

  /** Empty `ids` clears the saved queue (currentIndex must not be sent then). */
  async savePlayQueueByIndex(ids: string[], currentIndex: number, positionMs: number, init?: CallInit): Promise<void> {
    if (!ids.length) {
      await this.post('savePlayQueueByIndex', undefined, init);
      return;
    }
    const index = Math.min(ids.length - 1, Math.max(0, Math.floor(currentIndex)));
    await this.post('savePlayQueueByIndex', {
      id: ids,
      currentIndex: index,
      position: Math.max(0, Math.round(positionMs)),
    }, init);
  }

  async getPlayQueue(init?: CallInit): Promise<(PlayQueue & { entry: Song[] }) | null> {
    const q = await this.payload<PlayQueue>('getPlayQueue', 'playQueue', undefined, init);
    const entry = arr(q?.entry);
    if (!q || !entry.length) return null;
    return { ...q, entry, position: q.position ?? 0 };
  }

  async savePlayQueue(ids: string[], current: string | undefined, positionMs: number, init?: CallInit): Promise<void> {
    if (!ids.length) {
      await this.post('savePlayQueue', undefined, init);
      return;
    }
    await this.post('savePlayQueue', {
      id: ids,
      current: current ?? ids[0],
      position: Math.max(0, Math.round(positionMs)),
    }, init);
  }

  // -------------------------------------------------------------------------
  // Bookmarks (positions in ms on Navidrome)

  async getBookmarks(init?: CallInit): Promise<Bookmark[]> {
    const r = await this.payload<{ bookmark?: Bookmark[] }>('getBookmarks', 'bookmarks', undefined, init);
    return arr(r?.bookmark);
  }

  async createBookmark(id: string, positionMs: number, comment?: string, init?: CallInit): Promise<void> {
    await this.post('createBookmark', { id, position: Math.max(0, Math.round(positionMs)), comment }, init);
  }

  async deleteBookmark(id: string, init?: CallInit): Promise<void> {
    await this.post('deleteBookmark', { id }, init);
  }

  // -------------------------------------------------------------------------
  // Shares

  async getShares(init?: CallInit): Promise<Share[]> {
    const r = await this.payload<{ share?: Share[] }>('getShares', 'shares', undefined, init);
    return arr(r?.share).map((s) => ({ ...s, entry: arr(s.entry) }));
  }

  /** `expiresMs` is an absolute epoch-ms time; ND defaults to now + 1 year when omitted. */
  async createShare(ids: string[], description?: string, expiresMs?: number, init?: CallInit): Promise<Share> {
    const env = await this.post<ResponseObject>('createShare', {
      id: ids,
      description: description || undefined,
      expires: expiresMs !== undefined ? Math.round(expiresMs) : undefined,
    }, init);
    const share = arr((env.shares as { share?: Share[] } | undefined)?.share)[0];
    if (!share) throw new SubsonicError('The server did not return the share.', { kind: 'invalid', method: 'createShare' });
    return { ...share, entry: arr(share.entry) };
  }

  /** Note: ND ignores `expires=0` (it cannot clear an expiration). */
  async updateShare(id: string, description?: string, expiresMs?: number, init?: CallInit): Promise<void> {
    await this.post('updateShare', {
      id,
      description,
      expires: expiresMs !== undefined ? Math.round(expiresMs) : undefined,
    }, init);
  }

  async deleteShare(id: string, init?: CallInit): Promise<void> {
    await this.post('deleteShare', { id }, init);
  }

  // -------------------------------------------------------------------------
  // Internet radio (writes are admin-only on ND)

  async getInternetRadioStations(init?: CallInit): Promise<InternetRadioStation[]> {
    const r = await this.payload<{ internetRadioStation?: InternetRadioStation[] }>(
      'getInternetRadioStations',
      'internetRadioStations',
      undefined,
      init,
    );
    return arr(r?.internetRadioStation);
  }

  async createInternetRadioStation(streamUrl: string, name: string, homepageUrl?: string, init?: CallInit): Promise<void> {
    await this.post('createInternetRadioStation', { streamUrl, name, homepageUrl }, init);
  }

  /** ND clears the homepage when `homepageUrl` is omitted, so pass the current value to keep it. */
  async updateInternetRadioStation(
    id: string,
    streamUrl: string,
    name: string,
    homepageUrl?: string,
    init?: CallInit,
  ): Promise<void> {
    await this.post('updateInternetRadioStation', { id, streamUrl, name, homepageUrl }, init);
  }

  async deleteInternetRadioStation(id: string, init?: CallInit): Promise<void> {
    await this.post('deleteInternetRadioStation', { id }, init);
  }

  // -------------------------------------------------------------------------
  // Jukebox (501 on ND unless enabled)

  async jukeboxControl(
    action: JukeboxAction,
    params: { index?: number; offset?: number; id?: string[]; gain?: number } = {},
    init?: CallInit,
  ): Promise<JukeboxStatus | (JukeboxPlaylist & { entry: Song[] })> {
    const env = await this.post<ResponseObject>('jukeboxControl', {
      action,
      index: params.index,
      offset: params.offset,
      id: params.id,
      gain: params.gain,
    }, init);
    const playlist = env.jukeboxPlaylist as JukeboxPlaylist | undefined;
    if (playlist) return { ...playlist, entry: arr(playlist.entry) };
    const status = env.jukeboxStatus as JukeboxStatus | undefined;
    if (!status) throw new SubsonicError('The server omitted the jukebox status.', { kind: 'invalid', method: 'jukeboxControl' });
    return status;
  }
}

/** Converts the extensions list to `name -> versions`. */
export function extensionsMap(list: OpenSubsonicExtension[]): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const ext of list) {
    if (ext && typeof ext.name === 'string') out[ext.name] = arr(ext.versions).filter((v) => typeof v === 'number');
  }
  return out;
}

function notFound(method: string): SubsonicError {
  return new SubsonicError('Not found', { code: 70, kind: 'notFound', method });
}

function hasTargets(t: StarTargets): boolean {
  return Boolean(t.id?.length || t.albumId?.length || t.artistId?.length);
}

function starParams(t: StarTargets): Params {
  return {
    id: t.id?.length ? t.id : undefined,
    albumId: t.albumId?.length ? t.albumId : undefined,
    artistId: t.artistId?.length ? t.artistId : undefined,
  };
}
