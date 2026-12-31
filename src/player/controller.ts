// PlaybackController: the JS queue (queue.ts) is the source of truth; an expo-audio 58 AudioPlaylist mirrors a
// window around the current occurrence (window.ts). Every native status event re-reads the synchronous native
// index, maps the native slot back to its occurrence and refills the window. Commands update the model first,
// then either move the native player inside the mirror (gapless, no reload) or rebuild the window.
//
// Facts this file relies on (expo-audio 58 native sources):
// - playlist mutations are synchronous on both platforms; status/trackChanged events arrive asynchronously;
// - iOS insert()/remove(i <= current) restart the current item → only edits after the current item on iOS;
// - Android ExoPlayer stays IDLE after an error and expo-audio never re-prepares → recreate the playlist.

import { createAudioPlayer, createAudioPlaylist, setAudioModeAsync } from 'expo-audio';
import type { AudioMetadata, AudioPlayer, AudioPlaylist, AudioPlaylistStatus, AudioStatus } from 'expo-audio';
import { AppState, Platform, type AppStateStatus } from 'react-native';

import { friendlyMessage, isAbortError, isTransient, redact } from '../api/errors';
import { CLIENT_NAME } from '../api/urls';
import { platformFetch } from '../api/platformFetch';
import { canSkipNext, Devices, queueFields, type Live, type LocalQueue } from './devices';
import { bindDevices, canEditQueue, canReportPlayback, presentDevices, sendTransport, sharedPlayback, sharedSeekPosition } from './outputs';
import { OfflineError } from '../api/networkPolicy';
import { guardedFetch } from '../api/transport';
import type { Account, Song } from '../api/types';
import { currentAccountId, dbEpoch, hasDb, subscribe as subscribeTables, whenDbReady } from '../db/core';
import { setStarredLocal } from '../db/repo/annotations';
import { listSongIds } from '../db/repo/songs';
import type { SongRow } from '../db/types';
import { downloads } from '../downloads/manager';
import { isOfflineNow, useNetwork } from '../downloads/network';
import { apiSongToMixTrack, catalogMap, songRowToMixTrack } from '../mixes/adapters';
import { radioFromServer, type RadioItem, type RadioSeed, type SimilarArtistRef } from '../mixes/radio';
import type { MixTrack } from '../mixes/types';
import { getAccount, getClientOrNull, useSession } from '../state/session';
import { useSettings } from '../state/settings';
import { kv } from '../state/storage';
import { showToast } from '../state/ui';
import { loadListenEvents } from './history';
import { MixCatalogCache } from './mixCatalog';
import { similarArtistsFor } from './radioArtists';
import { parsePlayback, parseServerTime, playbackStorageKey, remoteIsNewer, serializePlayback, type PersistedPlaySession, type RestoredPlayback } from './persist';
import { qualityInfo, replayGainVolume } from './quality';
import * as Q from './queue';
import { SongRowCache, songRowFromApi } from './rows';
import type { EndReason } from './scrobbleRules';
import { Scrobbler } from './scrobbler';
import { SLEEP_OFF, sleepDue, sleepFadeFactor, sleepTimerFor } from './sleepTimer';
import { artworkFor, prepareArtwork, prepareSource, preparedSource, sourceCacheKey, isPlayable, isSongPlayable, resolveSource, type ResolvedSource } from './source';
import { useArtworkStore } from '../artwork/runtime';
import { cancelPendingMedia, clearMedia, retainMedia } from './mediaCache';
import { prefetchPlayback, setCarNotice } from './nativeNetwork';
import { usePlayerStore, useProgressStore, type PlayerState } from './store';
import type { LiveStream, PlayContext, PlaybackQualityInfo, QueueItem, RemoteQueueOffer, SleepTimerState } from './types';
import { applyOps, desiredWindow, endedNaturally, planReconcile, type PlannedSlot, type WindowOp } from './window';
import { shouldPrefetch, PrefixPreloader } from './preload';
import { addSession, listSessions, sessionPlayback } from './sessions';

const UPDATE_INTERVAL_MS = 250;
const PERSIST_EVERY_MS = 15_000;
const PERSIST_DEBOUNCE_MS = 400;
const SYNC_DEBOUNCE_MS = 10_000;
const SYNC_POSITION_EVERY_MS = 30_000;
const PREVIOUS_RESTART_SEC = 3;
const IOS_BEHIND_LIMIT = 24;
const MAX_CONSECUTIVE_ERRORS = 3;
const RETRIES_PER_ITEM = 2;
const STALL_MS = 20_000;
/** Retry delays while the server is unreachable; a reconnect retries at once. */
const NETWORK_RETRY_MS = [2_000, 5_000, 10_000, 20_000, 30_000];
/** Media3 demotes the playback service after ten idle minutes, so stop waiting before that. */
const NETWORK_WAIT_LIMIT_MS = 8 * 60_000;
const NETWORK_WAIT_NOTICE = 'Connection lost. Playback resumes when it returns.';
const CAR_WAIT_NOTICE = 'Waiting for a connection…';
const CAR_GAVE_UP = "Can't reach your server. Downloaded music still plays.";
/** Fully cache this many upcoming streamed items so a dead zone does not interrupt them. */
const PREFETCH_AHEAD = 3;
const EXTERNAL_PAUSE_GRACE_MS = 1_200;
const OFFSET_SEEK_DEBOUNCE_MS = 60;
const AUTOPLAY_COUNT = 30;
const RADIO_COUNT = 50;
/** Longest a radio waits for a stale similar-artist list to refresh (the cached copy is used meanwhile). */
const RADIO_ARTIST_WAIT_MS = 1_500;
const MAX_GET_QUEUE_IDS = 250;
const MIN_RATE = 0.5;
const MAX_RATE = 2;
/** Behind-the-current edits restart the current item on iOS (and are unverified on web). */
const EDIT_BEHIND = Platform.OS === 'android';

interface NativeSlot extends PlannedSlot {
  /** Unique per native item. */
  key: string;
  uri: string;
  kind: ResolvedSource['kind'];
  quality: ResolvedSource['quality'];
  seekMode: ResolvedSource['seekMode'];
  offsetSec: number;
}

interface LiveSession {
  player: AudioPlayer;
  sub: { remove(): void };
  station: LiveStream;
  intent: boolean;
  audible: boolean;
  buffering: boolean;
}

export interface StationInput {
  id: string;
  name: string;
  streamUrl: string;
  homePageUrl?: string;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const sessionsKey = (accountId: string) => `beatly.player.sessions.v1.${accountId}`;

class PlaybackController {
  // native mirror
  private pl: AudioPlaylist | null = null;
  private plSubs: { remove(): void }[] = [];
  private mirror: NativeSlot[] = [];
  private nativeCur = -1;
  /** The native playlist mirrors the current model item (false after restore until Play, or while rebuilding). */
  private loaded = false;
  private nativeBroken = false;
  private lockScreenActive = false;
  private lockMetaKey = '';
  private carTimelineKey = '';
  private slotSeq = 0;
  private work: Promise<void> = Promise.resolve();
  private rebuildSeq = 0;
  private rebuildPending = false;
  private cancelRebuild: (() => void) | null = null;
  private reconcileQueued = false;

  // model
  private model: Q.QueueModel = Q.EMPTY_QUEUE;
  private context: PlayContext | null = null;
  private autoplay: QueueItem[] = [];
  private autoplayFor: string | null = null;
  private autoplayGen = 0;
  private radioFill: Q.QueueModel | null = null;
  private readonly rows = new SongRowCache();
  private readonly newId = Q.createIdGen();
  private readonly scrobbler = new Scrobbler();
  private readonly preloader = new PrefixPreloader(guardedFetch);
  private preparingNext = '';
  private readonly catalog = new MixCatalogCache();

  // playback state
  private intent = false;
  private ended = false;
  private gen = 0;
  private positionSec = 0;
  private pendingSeekSec: number | null = null;
  private seekAt = 0;
  private offsetSeekTimer: ReturnType<typeof setTimeout> | null = null;
  private commandAt = 0;
  private audible = false;
  /** A ready decoder can still be waiting for its first Play. Remember actual playback across buffering. */
  private heardSlot = '';
  private buffering = false;
  private nativeDurationSec = 0;
  private notAudibleSince = 0;
  private consecutiveErrors = 0;
  private retries = new Map<string, number>();
  /** Set while the current item waits for the server to become reachable again. */
  private netWait: { occurrenceId: string; since: number; attempt: number; timer: ReturnType<typeof setTimeout> | null } | null = null;
  private carNotice: '' | 'waiting' | 'fatal' = '';
  private prefetchKey = '';
  private sleep: SleepTimerState = SLEEP_OFF;
  private volume = -1;
  private rate = 1;
  private live: LiveSession | null = null;
  private qualityKey = '';
  private qualityValue: PlaybackQualityInfo | null = null;

  // persistence / sync
  private accountId: string | null = null;
  private changedAt = 0;
  private remoteSavedAt = 0;
  private clearRemotePending = false;
  private lastPersistAt = 0;
  private lastPositionSyncAt = 0;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private syncTimer: ReturnType<typeof setTimeout> | null = null;
  private syncWork: Promise<void> = Promise.resolve();
  private initPromise: Promise<void> | null = null;
  private likeDbEpoch = 0;
  private accountReady: Promise<void> = Promise.resolve();
  private subscriptionsInstalled = false;
  private sleepTimeout: ReturnType<typeof setTimeout> | null = null;

  private deviceIdentity = '';
  private deviceGain = 1;
  private deviceMuted = false;
  private deviceItems: QueueItem[] | null = null;
  private deviceIds = '';
  private pauseVersion = 0;
  private beforeMove: (RestoredPlayback & { move: string; ended: boolean; finishListen(): void }) | null = null;

  setDevices(enabled: boolean) {
    const account = getAccount();
    if (!account) return;
    const key = 'devices:v1:' + account.id;
    if (enabled) kv.setSync(key, '1');
    else kv.removeSync(key);
    this.refreshDevices(true);
  }

  private refreshDevices(force = false) {
    const account = getAccount();
    const eligible = account && account.id === this.accountId && kv.getSync('devices:v1:' + account.id) === '1'
      && !useSettings.getState().offlineMode;
    const identity = eligible ? JSON.stringify([account.id, account.baseUrl, account.token, account.salt]) : '';
    if (!force && this.deviceIdentity === identity) return;
    this.deviceIdentity = identity;
    bindDevices(null);
    if (!eligible) return;
    const client = new Devices({
      base: account.baseUrl, username: account.username, token: account.token, salt: account.salt,
      name: 'Synthy', app: Platform.OS === 'ios' ? 'iOS' : Platform.OS === 'web' ? 'Web' : 'Android',
    }, {
      snapshot: () => this.deviceSnapshot(),
      volume: () => Math.round(this.deviceGain * 100),
      setVolume: level => { this.deviceGain = level / 100; this.applyVolume(); },
      coarseSeek: () => this.mirror[this.nativeCur]?.seekMode === 'offset',
      muteForSync: muted => {
        if (sharedPlayback() !== client) return;
        this.deviceMuted = muted;
        this.applyVolume();
      },
      available: () => !this.live && !this.intent && !isOfflineNow(),
      load: async (q, current) => {
        const songIds = q.queue.split(',');
        const id = songIds[q.index];
        if (!id || !current()) throw Error('No selection');
        const paused = this.pauseVersion;
        const active = () => current() && sharedPlayback() === client && getAccount()?.id === account.id;
        await this.ensurePlaybackRow(id, q.position / 1000);
        if (!active()) return;
        if (paused !== this.pauseVersion || this.live || !this.isOutput(client)) throw Error('Receiver stopped');
        const row = this.rows.get(id);
        if (!row) throw Error('Track unavailable');
        const position = sharedSeekPosition(q.position / 1000, client.live?.duration ?? q.duration) ?? q.position;
        // A destination may need to verify or stage the whole file. Keep the paused
        // local queue intact until that work completes and the move is still valid.
        const room = client.live;
        if (room?.move && room.target === room.me && !room.outputs.includes(room.me)) {
          const src = resolveSource(row, { account, timeOffsetSec: position / 1000 });
          if (!src) throw Error('Track unavailable');
          const ready = preparedSource(id, src, account.id) ?? await prepareSource(id, src, account);
          if (!active()) return;
          if (!ready || this.live || this.intent || paused !== this.pauseVersion) throw Error('Receiver stopped');
          // The decoder may be ready ahead of the server. Keep the immutable
          // phone queue and its resume record until membership is confirmed.
          this.persistNow();
          this.beforeMove = {
            ...this.playbackState(), move: room.move, ended: this.ended,
            finishListen: this.scrobbler.holdForMove(),
          };
        }
        this.loadQueue({ songIds, index: q.index, positionSec: position / 1000, changedAt: '', changedBy: 'Devices' }, q);
        const selected = Q.current(this.model);
        await this.requestRebuild();
        if (active() && (paused !== this.pauseVersion || !this.loaded || Q.current(this.model) !== selected)) {
          throw Error('Could not load the shared track');
        }
      },
      run: playing => {
        if (sharedPlayback() !== client) return;
        if (!playing) this.pauseHere();
        else if (this.isOutput(client)) this.playHere();
      },
      seek: ms => {
        if (sharedPlayback() === client && this.isOutput(client)) return this.seekHere(ms / 1000, true);
      },
      rate: rate => { if (this.pl) this.pl.playbackRate = rate; },
      present: view => {
        if (sharedPlayback() !== client) return;
        this.finishMove(view.live);
        if (presentDevices(view)) this.gen++;
      },
    }, platformFetch);
    bindDevices(client, {
      // A remote Pause also supersedes a pending album, mix or radio lookup.
      onCommand: () => { this.gen++; },
      onFailure: message => showToast({ message, kind: 'error', durationMs: 5000 }),
    });
  }

  private isOutput(client: Devices): boolean {
    const s = client.live;
    return !!s && (s.outputs.includes(s.me) || (!!s.move && s.target === s.me));
  }

  private finishMove(room: Live | null) {
    const saved = this.beforeMove;
    if (!saved || (room && room.move === saved.move && room.target === room.me)) return;
    this.beforeMove = null;
    if (getAccount()?.id !== this.accountId) return;
    if (room?.outputs.includes(room.me)) {
      saved.finishListen();
      this.snapshotQueue(saved);
    } else {
      this.gen++;
      this.intent = false;
      this.unloadNative();
      this.scrobbler.reset();
      this.model = saved.model;
      this.context = saved.context;
      this.rate = saved.rate;
      this.ended = saved.ended;
      this.positionSec = saved.positionSec;
      this.changedAt = saved.changedAt;
      this.beginCurrent(saved.session);
      useProgressStore.setState({ positionSec: this.positionSec, bufferedSec: 0 });
    }
    this.persistNow();
  }

  private deviceSnapshot(): LocalQueue | null {
    const cur = Q.current(this.model);
    if (!cur || this.live) return null;
    const row = this.currentRow();
    if (this.deviceItems !== this.model.items) {
      this.deviceItems = this.model.items;
      this.deviceIds = this.model.items.map(i => i.songId).join(',');
    }
    const pl = this.pl;
    const slot = this.mirror[this.nativeCur];
    const prepared = !!pl && this.loaded && pl.isLoaded && !pl.isBuffering && !this.nativeBroken &&
      !this.rebuildPending && this.pendingSeekSec === null && slot?.occurrenceId === cur.occurrenceId;
    const playing = prepared ? pl.playing : this.audible;
    // A delayed focus grant can leave a new decoder ready but silent for
    // one poll. Do not classify that as an unplug before the first sound.
    const starting = this.intent && !playing && this.heardSlot !== slot?.key &&
      Date.now() - this.commandAt <= EXTERNAL_PAUSE_GRACE_MS;
    const ready = prepared && !starting;
    const seconds = ready ? pl.currentTime + (slot?.offsetSec ?? 0) : this.positionSec;
    return {
      queue: this.deviceIds, index: this.model.index, title: row?.title ?? '', artist: row?.displayArtist || row?.artist || '',
      playing, position: Math.round(seconds * 1000),
      duration: Math.round(this.durationSec() * 1000), rate: this.rate, repeat: this.model.repeat, ready,
      counted: this.scrobbler.snapshot()?.queued ?? false,
    };
  }

  private remoteCommand(op: 'play' | 'pause' | 'next' | 'previous') {
    const client = sharedPlayback();
    if (this.live || !client?.managed || (!client.controller && (op === 'next' || op === 'previous'))) return false;
    const room = client.live;
    if (!room || (op === 'next' && !canSkipNext(room))) return true;
    void sendTransport(client, op);
    return true;
  }

  constructor() {
    this.scrobbler.onChange = () => this.persistSoon();
  }

  // =========================================================================================
  // Lifecycle

  init(): Promise<void> {
    this.initPromise ??= this.doInit();
    return this.initPromise.then(async () => {
      const account = getAccount();
      if ((account?.id ?? null) !== this.accountId) await this.onAccountChanged(account);
      await this.accountReady;
      const epoch = dbEpoch();
      if (epoch !== this.likeDbEpoch) {
        this.likeDbEpoch = epoch;
        usePlayerStore.setState({ likePending: false, likeError: null });
      }
    });
  }

  private async doInit(): Promise<void> {
    this.installSubscriptions();
    try {
      await setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: 'doNotMix' });
    } catch {
      // Audio session configuration is best-effort (web, simulators).
    }
    this.rate = clamp(useSettings.getState().playbackRate || 1, MIN_RATE, MAX_RATE);
    const account = getAccount();
    if ((account?.id ?? null) !== this.accountId) await this.onAccountChanged(account);
    await this.accountReady;
    this.publish({ ready: true });
    if (this.accountId) {
      void whenDbReady().then(() => this.scrobbler.flush());
      if (useSettings.getState().syncPlayQueue && !isOfflineNow()) void this.fetchRemoteQueue().catch(() => null);
    }
  }

  private installSubscriptions(): void {
    if (this.subscriptionsInstalled) return;
    this.subscriptionsInstalled = true;

    useArtworkStore.subscribe(() => this.updateLockScreen());

    useSession.subscribe((s, prev) => {
      if (s.account !== prev.account) {
        this.cancelPreloading();
        this.cancelPrefetch();
        if (s.account?.id === prev.account?.id) this.refreshDevices();
      }
      if (s.account?.id !== prev.account?.id || s.account?.baseUrl !== prev.account?.baseUrl) void this.onAccountChanged(s.account);
    });

    useSettings.subscribe((s, prev) => {
      if (s.offlineMode && !prev.offlineMode) this.enforceOffline();
      if (s.offlineMode !== prev.offlineMode) this.refreshDevices();
      if (!s.offlineMode && prev.offlineMode) {
        void this.scrobbler.flush();
        this.syncQueueSoon(1_000);
      }
      if (s.replayGain !== prev.replayGain) this.applyVolume();
      if (
        s.streamQualityWifi !== prev.streamQualityWifi ||
        s.streamQualityCellular !== prev.streamQualityCellular ||
        s.preloadNext !== prev.preloadNext || s.gapless !== prev.gapless ||
        s.offlineMode !== prev.offlineMode
      ) {
        this.cancelPreloading();
        this.reconcileSoon();
        this.updatePreload();
      }
      if (s.autoplaySimilar !== prev.autoplaySimilar) this.checkAutoplay();
      if (s.sendPlayReports !== prev.sendPlayReports) {
        if (!s.sendPlayReports) this.scrobbler.disableReports();
        void this.scrobbler.flush();
      }
      if (s.playbackRate !== prev.playbackRate && Math.abs(s.playbackRate - this.rate) > 0.001) this.setRate(s.playbackRate);
      if (s.syncPlayQueue && !prev.syncPlayQueue) this.syncQueueSoon(1_000);
    });

    useNetwork.subscribe((s, prev) => {
      if (!s.online && prev.online) this.onConnectionLost();
      if (s.online && !prev.online) {
        void this.scrobbler.flush();
        this.syncQueueSoon(2_000);
        this.retryAfterNetwork();
      } else if (s.online && s.type !== prev.type) {
        this.retryAfterNetwork();
      }
      if (s.type !== prev.type || s.metered !== prev.metered || s.online !== prev.online) {
        this.cancelPreloading(); this.reconcileSoon(); this.updatePreload();
      }
    });

    AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state === 'background' || state === 'inactive') {
        this.persistNow();
        void this.syncQueueNow();
      } else if (state === 'active') {
        void this.scrobbler.flush();
      }
    });

    subscribeTables(['songs', 'starred'], () => void this.refreshRows());
    subscribeTables(['downloads'], () => this.reconcileSoon());
    subscribeTables(['artwork_cache'], () => this.updateLockScreen());
  }

  /** Cancel pending selections and remove every remote source synchronously on an offline transition. */
  private enforceOffline(): void {
    this.cancelPreloading();
    this.gen++;
    this.invalidateAutoplay();
    if (this.live) this.stopLive();
    const slot = this.mirror[this.nativeCur];
    if (slot?.kind === 'downloaded') { this.reconcileSoon(); return; }
    this.pl?.pause();
    const id = Q.current(this.model)?.songId;
    const local = id ? this.playable(id) : false;
    if (!local) this.intent = false;
    this.scrobbler.stateChanged(false, this.positionSec);
    this.unloadNative();
    if (local) void this.requestRebuild();
    this.publish();
    this.persistSoon();
  }

  /**
   * A dropped connection is not Offline mode. Keep the native item so it plays its buffer and
   * retries its own loads; a failure after that waits for the connection (onNativeError).
   */
  private onConnectionLost(): void {
    if (useSettings.getState().offlineMode) return;
    this.cancelPreloading();
    if (this.live) this.stopLive();
    this.publish();
  }

  /** Mobile data can report "connected" without reaching the server. Server errors count as reachable. */
  private async serverReachable(): Promise<boolean> {
    if (isOfflineNow()) return false;
    const client = getClientOrNull();
    if (!client) return true;
    try {
      await client.ping({ timeoutMs: 6_000 });
      return true;
    } catch (e) {
      return !(e instanceof OfflineError) && !isAbortError(e) && !isTransient(e);
    }
  }

  /** Keep the play intent and the current occurrence, and retry it with backoff until audio returns. */
  private waitForNetwork(occurrenceId: string): void {
    const now = Date.now();
    let wait = this.netWait;
    if (wait?.occurrenceId !== occurrenceId) {
      this.clearNetWait(false);
      wait = { occurrenceId, since: now, attempt: 0, timer: null };
      this.netWait = wait;
    }
    if (wait.timer) clearTimeout(wait.timer);
    if (now - wait.since > NETWORK_WAIT_LIMIT_MS) {
      this.clearNetWait(false);
      this.intent = false;
      this.buffering = false;
      this.showCarNotice('fatal');
      this.publish({ error: 'Songs could not be played. Check your connection to Navidrome.', mediaNotice: null });
      return;
    }
    if (wait.attempt === 0) this.showCarNotice('waiting');
    // The failure was the connection, not the source: retry the stream rather than a private file.
    this.retries.delete(occurrenceId);
    this.intent = true;
    this.loaded = false;
    this.buffering = true;
    const delay = NETWORK_RETRY_MS[Math.min(wait.attempt++, NETWORK_RETRY_MS.length - 1)];
    const current = wait;
    wait.timer = setTimeout(() => {
      current.timer = null;
      if (this.netWait === current) this.retryAfterNetwork();
    }, delay);
    this.publish({ error: null, mediaNotice: NETWORK_WAIT_NOTICE });
  }

  private retryAfterNetwork(): void {
    const wait = this.netWait;
    if (!wait) return;
    const cur = Q.current(this.model);
    if (!cur || cur.occurrenceId !== wait.occurrenceId || !this.intent || this.live || useSettings.getState().offlineMode) {
      this.clearNetWait();
      return;
    }
    if (this.loaded || this.rebuildPending) return;
    if (isOfflineNow()) {
      this.waitForNetwork(wait.occurrenceId);
      return;
    }
    void this.requestRebuild();
  }

  private playable(songId: string): boolean {
    return isSongPlayable(this.rows.get(songId) ?? { id: songId, suffix: '', bitRate: 0 });
  }

  /** One car notice per wait; a fatal one stays on the car's Now Playing until playback recovers. */
  private showCarNotice(kind: '' | 'waiting' | 'fatal'): void {
    // Each state is announced once; a long outage must not repeat the notice on the car screen.
    if (kind === this.carNotice) return;
    this.carNotice = kind;
    setCarNotice(kind === 'fatal' ? CAR_GAVE_UP : kind === 'waiting' ? CAR_WAIT_NOTICE : '', kind === 'fatal');
  }

  /**
   * Without a connection, move on to the next queue item that plays offline (downloaded or fully
   * cached) instead of stopping. Skipped items stay in the queue, so going back still finds them.
   */
  private skipToPlayable(): boolean {
    const cur = Q.current(this.model);
    if (!cur || !this.intent || this.live || !isOfflineNow()) return false;
    let model = this.model;
    for (let step = 1; step < model.items.length; step++) {
      const next = Q.nextIndex(model, false);
      if (next === null) return false;
      model = Q.skipTo(model, next);
      const item = Q.current(model);
      if (!item || item.occurrenceId === cur.occurrenceId) return false;
      if (!this.playable(item.songId)) continue;
      void this.scrobbler.end('skip', this.positionSec);
      this.clearNetWait(false);
      this.model = model;
      this.positionSec = 0;
      this.pendingSeekSec = null;
      this.changedAt = Date.now();
      useProgressStore.setState({ positionSec: 0 });
      this.beginCurrent();
      void this.requestRebuild();
      this.publish({ error: null, mediaNotice: null });
      this.persistSoon();
      return true;
    }
    return false;
  }

  private clearNetWait(publish = true): void {
    const wait = this.netWait;
    if (!wait) return;
    if (wait.timer) clearTimeout(wait.timer);
    this.netWait = null;
    if (publish && usePlayerStore.getState().mediaNotice === NETWORK_WAIT_NOTICE) this.publish({ mediaNotice: null });
  }

  /** After a failure was shown, switch to waiting if the cause was an unreachable server. */
  private recoverIfUnreachable(occurrenceId: string, wanted: boolean): void {
    if (!wanted || this.live) return;
    const gen = this.gen;
    const error = usePlayerStore.getState().error;
    void this.serverReachable().then((reachable) => {
      if (reachable || gen !== this.gen || this.intent || this.loaded || this.rebuildPending || this.live) return;
      if (Q.current(this.model)?.occurrenceId !== occurrenceId || usePlayerStore.getState().error !== error) return;
      this.waitForNetwork(occurrenceId);
    });
  }

  /** A stalled player on an unreachable network keeps its buffer and native retries. */
  private onStall(): void {
    const occurrenceId = Q.current(this.model)?.occurrenceId;
    const seq = this.rebuildSeq;
    void this.serverReachable().then((reachable) => {
      if (seq !== this.rebuildSeq || !this.loaded || !this.intent || this.audible || Q.current(this.model)?.occurrenceId !== occurrenceId) return;
      if (reachable) this.onNativeError();
      else {
        this.showCarNotice('waiting');
        this.publish({ mediaNotice: NETWORK_WAIT_NOTICE });
      }
    });
  }

  /** Reserve before an asynchronous screen selection, then check before entering playSongs/playMix. */
  reserveIntent(): number {
    if (canEditQueue()) {
      this.radioFill = null;
      this.cancelPreloading();
    }
    return ++this.gen;
  }
  get intentToken(): number { return this.gen; }
  isIntentCurrent(token: number): boolean { return token === this.gen; }

  private onAccountChanged(account: Account | null): Promise<void> {
    // Same-id re-login may update transport credentials; the media verifier handles that session boundary.
    if ((account?.id ?? null) === this.accountId) return this.accountReady;
    this.persistNow();
    this.deviceIdentity = '';
    this.deviceItems = null;
    this.deviceGain = 1;
    this.deviceIds = '';
    bindDevices(null);
    this.cancelPreloading();
    this.gen++;
    this.invalidateAutoplay();
    this.scrobbler.reset();
    this.stopLive();
    this.unloadNative();
    clearMedia();
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = null;
    this.model = Q.EMPTY_QUEUE;
    this.context = null;
    this.autoplay = [];
    this.autoplayFor = null;
    this.rows.clear();
    this.catalog.clear();
    this.intent = false;
    this.ended = false;
    this.positionSec = 0;
    this.sleep = SLEEP_OFF;
    if (this.sleepTimeout) clearTimeout(this.sleepTimeout);
    this.sleepTimeout = null;
    this.changedAt = 0;
    this.remoteSavedAt = 0;
    this.clearRemotePending = false;
    this.clearNetWait(false);
    this.accountId = account?.id ?? null;
    useProgressStore.setState({ positionSec: 0, bufferedSec: 0 });
    this.lastPositionSyncAt = 0;
    this.publish({ remoteOffer: null, error: null, likePending: false, likeError: null, mediaNotice: null });
    this.publishSessions();
    const id = this.accountId;
    this.accountReady = (async () => {
      if (!id) return;
      await this.restore();
      if (id !== this.accountId) return;
      this.publish();
      this.refreshDevices();
      void whenDbReady().then(() => id === this.accountId ? this.scrobbler.flush() : undefined);
    })();
    return this.accountReady;
  }

  /** Restores the persisted queue paused; the native player loads lazily on Play (no network at boot). */
  private async restore(): Promise<void> {
    const accountId = this.accountId;
    const gen = this.gen;
    if (!accountId) return;
    const r = parsePlayback(kv.getSync(playbackStorageKey(accountId)), accountId);
    if (!r || r.model.index < 0) return;
    this.model = r.model;
    this.context = r.context;
    this.positionSec = r.positionSec;
    this.changedAt = r.changedAt;
    this.intent = false;
    this.ended = false;
    this.loaded = false;
    await Promise.race([whenDbReady(), new Promise((res) => setTimeout(res, 3_000))]);
    if (this.accountId !== accountId || gen !== this.gen) return;
    const w = desiredWindow(this.model, []);
    await this.rows.ensure(w ? w.slots.map((s) => s.songId) : [], { network: false });
    if (this.accountId !== accountId || gen !== this.gen) return;
    this.beginCurrent(r.session);
    useProgressStore.setState({ positionSec: this.positionSec });
  }

  // =========================================================================================
  // Public commands

  async playSongs(songIds: string[], startIndex?: number, ctx?: PlayContext, opts?: { shuffle?: boolean; startPaused?: boolean }): Promise<void> {
    const ids = songIds.filter((id) => typeof id === 'string' && id.length > 0);
    if (ids.length === 0) return;
    const remote = sharedPlayback();
    if (remote?.controller && remote.live) {
      const { repeat, rate } = remote.live;
      const planned = Q.createQueue(ids, { startIndex, shuffle: opts?.shuffle ?? false,
        repeat: repeat === 'all' || repeat === 'one' ? repeat : 'off' }, this.newId);
      const selection = planned.items[planned.index];
      const row = selection && this.rows.get(selection.songId);
      await sendTransport(remote, 'replace', queueFields({
        queue: planned.items.map(s => s.songId).join(','), index: planned.index, position: 0,
        title: row?.title ?? '', artist: row?.displayArtist || row?.artist || '', duration: (row?.duration ?? 0) * 1000,
        playing: !opts?.startPaused, rate, repeat: planned.repeat,
      }));
      return;
    }
    this.snapshotQueue();
    this.stopLive();
    this.syncNativeIndex();
    this.cancelPreloading();
    this.gen++;
    this.invalidateAutoplay();
    void this.scrobbler.end('replaced', this.positionSec);
    this.model = Q.createQueue(ids, { startIndex, shuffle: opts?.shuffle ?? false, repeat: this.model.repeat }, this.newId);
    this.context = ctx ?? null;
    this.autoplay = [];
    this.autoplayFor = null;
    this.ended = false;
    this.intent = !opts?.startPaused;
    this.positionSec = 0;
    this.pendingSeekSec = null;
    this.consecutiveErrors = 0;
    this.retries.clear();
    this.changedAt = Date.now();
    this.commandAt = Date.now();
    useProgressStore.setState({ positionSec: 0 });
    this.beginCurrent();
    this.persistSoon();
    await this.requestRebuild();
    this.syncQueueSoon();
    this.checkAutoplay();
  }

  /** Generated mixes load in order with shuffle OFF and are never shuffled a second time (rule 11). */
  playMix(result: { songIds: string[] }, ctx: PlayContext): Promise<void> {
    return this.playSongs(result.songIds, 0, ctx, { shuffle: false });
  }

  /** Uniform Fisher–Yates; playback starts at the permutation head (a.13.3). */
  shuffleSongs(songIds: string[], ctx: PlayContext): Promise<void> {
    return this.playSongs(songIds, undefined, ctx, { shuffle: true });
  }

  playNext(songIds: string[]): number {
    return this.addItems(songIds, 'next');
  }

  addToQueue(songIds: string[]): number {
    return this.addItems(songIds, 'end');
  }

  private addItems(songIds: string[], where: 'next' | 'end'): number {
    if (!canEditQueue()) return 0;
    const ids = songIds.filter((id) => typeof id === 'string' && id.length > 0);
    if (ids.length === 0) return 0;
    this.cancelPreloading();
    this.gen++;
    this.syncNativeIndex();
    const wasEmpty = this.model.index < 0;
    const items = Q.makeItems(ids, this.newId);
    this.model = where === 'next' ? Q.insertNext(this.model, items) : Q.append(this.model, items);
    this.changedAt = Date.now();
    if (wasEmpty) {
      // An empty queue loads paused (a.13.7).
      this.intent = false;
      this.ended = false;
      this.positionSec = 0;
      this.beginCurrent();
    } else {
      this.reconcileSoon();
      this.publish();
    }
    void this.rows.ensure(ids.slice(0, 50), { network: true });
    this.persistSoon();
    this.syncQueueSoon();
    this.checkAutoplay();
    return items.length;
  }

  play(): void {
    if (!this.remoteCommand('play')) this.playHere();
  }

  private playHere(): void {
    this.cancelPreloading();
    this.gen++;
    if (this.live) {
      this.live.intent = true;
      this.live.player.play();
      this.publish();
      return;
    }
    if (this.model.index < 0) return;
    this.syncNativeIndex();
    this.commandAt = Date.now();
    this.intent = true;
    if (this.ended) {
      // One Play press restarts a finished queue (a.13.6); items added after the end play first.
      this.ended = false;
      const next = this.model.index < this.model.items.length - 1 ? this.model.index + 1 : 0;
      this.model = Q.skipTo(this.model, next);
      this.positionSec = 0;
      this.beginCurrent();
      void this.requestRebuild();
      return;
    }
    if (!this.loaded || this.nativeBroken) {
      if (!this.rebuildPending) void this.requestRebuild();
      this.publish();
      return;
    }
    this.nativePlay();
    this.reconcileSoon();
    this.publish();
  }

  pause(): void {
    if (!this.remoteCommand('pause')) this.pauseHere();
  }

  /** A room discovered while this phone is playing independently must not take over that queue. */
  pauseIndependent(seen: Live): void {
    const client = sharedPlayback();
    const room = client?.live;
    if (!client?.controller || !room || this.live || !this.intent || client.receiving ||
        room.me !== seen.me || room.owner !== seen.owner || room.epoch !== seen.epoch ||
        room.outputs.includes(room.me) || seen.outputs.includes(seen.me)) return;
    this.pauseHere();
  }

  private pauseHere(): void {
    this.pauseVersion++;
    this.cancelPreloading();
    this.cancelPrefetch();
    this.gen++;
    if (this.live) {
      this.live.intent = false;
      this.live.player.pause();
      this.publish();
      return;
    }
    this.commandAt = Date.now();
    this.intent = false;
    this.heardSlot = '';
    this.audible = false;
    this.clearNetWait();
    this.pl?.pause();
    this.reconcileSoon();
    this.scrobbler.stateChanged(false, this.positionSec);
    this.publish();
    this.persistNow();
    this.syncQueueSoon(1_000);
  }

  /** Release native playback, finalise reporting and retain the queue stopped at its beginning. */
  stop(): void {
    if (!canEditQueue()) return;
    this.reserveIntent();
    this.stopLive();
    void this.scrobbler.end('replaced', this.positionSec);
    this.intent = false;
    this.ended = false;
    this.positionSec = 0;
    this.unloadNative();
    this.setSleepTimer(null);
    this.beginCurrent();
    this.changedAt = Date.now();
    useProgressStore.setState({ positionSec: 0 });
    this.publish();
    this.persistNow();
    this.syncQueueSoon(1_000);
  }

  toggle(): void {
    if (this.remoteCommand(sharedPlayback()?.live?.playing ? 'pause' : 'play')) return;
    if (this.live ? this.live.intent : this.intent) this.pause();
    else this.play();
  }

  next(): void {
    if (this.remoteCommand('next')) return;
    if (this.model.index < 0) return;
    this.stopLive();
    this.syncNativeIndex();
    this.cancelPreloading();
    this.gen++;
    let ni = Q.nextIndex(this.model, false);
    if (ni === null && this.model.repeat === 'off' && this.autoplay.length > 0 && useSettings.getState().autoplaySimilar) {
      this.commitAutoplay();
      ni = Q.nextIndex(this.model, false);
    }
    if (ni === null) {
      // Next on the last item ends the queue: paused, shown as ended, Play restarts.
      this.cancelPrefetch();
      void this.scrobbler.end('skip', this.positionSec);
      this.intent = false;
      this.ended = true;
      this.pl?.pause();
      this.positionSec = this.durationSec();
      useProgressStore.setState({ positionSec: this.positionSec });
      this.publish();
      this.persistNow();
      return;
    }
    this.jumpTo(ni, 'skip');
  }

  /** Restarts the track when past 3 s, otherwise goes to the previous item (a.13.5). */
  previous(): void {
    if (this.remoteCommand('previous')) return;
    if (this.model.index < 0) return;
    this.stopLive();
    this.syncNativeIndex();
    this.cancelPreloading();
    this.gen++;
    if (this.ended) {
      this.ended = false;
      this.intent = true;
      this.jumpTo(this.model.index, 'replaced', true);
      return;
    }
    const pi = Q.previousIndex(this.model);
    if (this.positionSec > PREVIOUS_RESTART_SEC || pi === this.model.index) {
      void this.seekTo(0);
      return;
    }
    this.jumpTo(pi, 'skip');
  }

  /** Plays the queue item at `index` (tapping a row in Up Next). */
  skipTo(index: number): void {
    // These indices come from the local queue. Room rows use the occurrence-checked shared command.
    if (!canEditQueue()) return;
    if (!Number.isInteger(index) || index < 0 || index >= this.model.items.length) return;
    this.stopLive();
    this.syncNativeIndex();
    this.cancelPreloading();
    this.gen++;
    this.intent = true;
    this.commandAt = Date.now();
    if (index === this.model.index && !this.ended) {
      if (!this.loaded) void this.requestRebuild();
      else this.nativePlay();
      this.publish();
      return;
    }
    this.ended = false;
    this.jumpTo(index, 'skip', index === this.model.index);
  }

  async seekTo(sec: number): Promise<void> {
    const client = sharedPlayback();
    if (!this.live && client?.managed) {
      const position = sharedSeekPosition(sec, client.live?.duration ?? 0);
      if (position !== null) await sendTransport(client, 'seek', { position });
      return;
    }
    await this.seekHere(sec);
  }

  private async seekHere(sec: number, shared = false): Promise<void> {
    if (this.live || this.model.index < 0) return;
    this.cancelPreloading();
    this.gen++;
    this.syncNativeIndex();
    const row = this.currentRow();
    const source = this.loaded ? this.mirror[this.nativeCur] : row ? resolveSource(row) : null;
    if (source?.seekMode === 'none') return;
    const dur = this.durationSec();
    const ms = shared ? sharedSeekPosition(sec, sharedPlayback()?.live?.duration || dur * 1000) : null;
    const target = ms !== null ? ms / 1000 :
      clamp(Number.isFinite(sec) ? sec : 0, 0, dur > 0 ? Math.max(0, dur - 0.25) : Math.max(0, sec));
    this.positionSec = target;
    this.changedAt = Date.now();
    this.seekAt = Date.now();
    this.commandAt = Date.now();
    useProgressStore.setState({ positionSec: target });
    if (this.ended) {
      this.ended = false;
      this.publish();
    }
    this.scrobbler.seeked(target, this.audible);
    this.persistSoon();
    this.syncQueueSoon();
    if (!this.loaded) {
      // A source already being prepared may have captured the old start position. Supersede that
      // rebuild so it cannot overwrite a seek made while buffering/indexing keeps JS busy.
      const rebuilt = this.requestRebuild();
      if (shared) await rebuilt;
      return;
    }
    const slot = this.mirror[this.nativeCur];
    if (!slot || slot.seekMode === 'none') return;
    if (slot.seekMode === 'native') {
      if (this.pendingSeekSec !== null) {
        this.pendingSeekSec = target;
        return;
      }
      try {
        await this.pl?.seekTo(Math.max(0, target - slot.offsetSec));
      } catch {
        // A seek racing a track change is harmless.
      }
      return;
    }
    // A committed shared seek must finish before the receiver measures it.
    if (shared) {
      await this.requestRebuild();
      return;
    }
    // Transcode: restart the stream at timeOffset (debounced so a drag does not spawn many transcodes).
    if (this.offsetSeekTimer) clearTimeout(this.offsetSeekTimer);
    this.offsetSeekTimer = setTimeout(() => {
      this.offsetSeekTimer = null;
      void this.requestRebuild();
    }, OFFSET_SEEK_DEBOUNCE_MS);
  }

  setShuffle(on: boolean): void {
    if (!canEditQueue()) return;
    this.cancelPreloading();
    this.gen++;
    this.syncNativeIndex();
    if (this.model.shuffle === on) return;
    this.model = Q.setShuffle(this.model, on);
    this.changedAt = Date.now();
    this.publish();
    this.reconcileSoon();
    this.persistSoon();
    this.syncQueueSoon();
  }

  cycleRepeat(): void {
    if (!canEditQueue()) return;
    this.syncNativeIndex();
    this.model = Q.setRepeat(this.model, Q.cycleRepeatMode(this.model.repeat));
    this.applyLoop();
    this.publish();
    this.reconcileSoon();
    this.persistSoon();
    this.checkAutoplay();
  }

  setRate(r: number): void {
    if (!canEditQueue()) return;
    const rate = clamp(Number.isFinite(r) ? r : 1, MIN_RATE, MAX_RATE);
    this.rate = rate;
    if (this.pl) this.pl.playbackRate = rate;
    if (Math.abs(useSettings.getState().playbackRate - rate) > 0.001) useSettings.getState().set('playbackRate', rate);
    this.publish();
    this.persistSoon();
  }

  removeAt(index: number): boolean {
    if (!canEditQueue() || !Number.isInteger(index)) return false;
    this.cancelPreloading();
    this.gen++;
    this.syncNativeIndex();
    if (index < 0 || index >= this.model.items.length) return false;
    const r = Q.removeAt(this.model, index);
    this.model = r.model;
    this.changedAt = Date.now();
    if (this.model.index < 0) {
      this.clearQueue();
      return true;
    }
    if (r.currentRemoved) {
      // Removals are never skips (b.2).
      void this.scrobbler.end('replaced', this.positionSec);
      this.positionSec = 0;
      this.ended = false;
      this.beginCurrent();
      if (this.loaded || this.intent) void this.requestRebuild();
    } else {
      this.reconcileSoon();
      this.publish();
    }
    this.persistSoon();
    this.syncQueueSoon();
    this.checkAutoplay();
    return true;
  }

  move(from: number, to: number): void {
    if (!canEditQueue()) return;
    this.cancelPreloading();
    this.gen++;
    this.syncNativeIndex();
    const next = Q.move(this.model, from, to);
    if (next === this.model) return;
    this.model = next;
    this.changedAt = Date.now();
    this.publish();
    this.reconcileSoon();
    this.persistSoon();
    this.syncQueueSoon();
    this.checkAutoplay();
  }

  clearUpcoming(): void {
    if (!canEditQueue()) return;
    this.cancelPreloading();
    this.cancelPrefetch();
    this.gen++;
    this.invalidateAutoplay();
    this.syncNativeIndex();
    this.model = Q.clearUpcoming(this.model);
    this.changedAt = Date.now();
    this.publish();
    this.reconcileSoon();
    this.persistSoon();
    this.syncQueueSoon();
    this.checkAutoplay();
  }

  /** Stops playback and empties the queue. */
  clearQueue(): void {
    if (!canEditQueue()) return;
    this.snapshotQueue();
    this.cancelPreloading();
    this.gen++;
    this.stopLive();
    this.invalidateAutoplay();
    void this.scrobbler.end('replaced', this.positionSec);
    this.model = { ...Q.EMPTY_QUEUE, repeat: this.model.repeat };
    this.context = null;
    this.autoplay = [];
    this.autoplayFor = null;
    this.intent = false;
    this.ended = false;
    this.positionSec = 0;
    this.changedAt = Date.now();
    this.clearRemotePending = true;
    this.unloadNative();
    useProgressStore.setState({ positionSec: 0 });
    this.publish();
    this.persistNow();
    this.syncQueueSoon(1_000);
  }

  async startRadio(seed: RadioSeed, ctx?: PlayContext): Promise<void> {
    const intent = this.reserveIntent();
    let first = seed.songId && isPlayable(seed.songId) ? seed.songId : undefined;
    if (!seed.songId && (seed.albumId || seed.artistId) && hasDb()) {
      const scope = seed.albumId ? { albumId: seed.albumId } : { artistId: seed.artistId };
      const ids = await listSongIds({
        ...scope, sort: seed.albumId ? 'album' : 'playCount', downloadedOnly: isOfflineNow(), limit: 1,
      }).catch(() => []);
      first = ids.find(isPlayable);
    }
    if (intent !== this.gen) return;
    // An unindexed collection or unavailable seed can still start from a recommendation.
    const ready = first ? undefined : await this.buildRadio(seed, RADIO_COUNT, new Set(), 'interactive');
    if (intent !== this.gen) return;
    first ??= ready?.[0]?.id;
    if (!first) {
      throw new Error(
        isOfflineNow()
          ? 'Radio needs a connection or downloaded songs that match.'
          : 'Navidrome found no similar songs, and nothing in your library is a close match.',
      );
    }
    const title = seed.songId ? this.rows.get(seed.songId)?.title : undefined;
    const context: PlayContext = ctx ?? {
      kind: 'radio', id: seed.songId ?? seed.albumId ?? seed.artistId, title: title ? `${title} Radio` : 'Radio',
    };
    if (!canEditQueue()) {
      // The shared protocol supports replacement, not appending the radio tail later.
      const rest = ready ?? await this.buildRadio(seed, RADIO_COUNT, new Set([first]), 'interactive');
      if (intent !== this.gen || canEditQueue()) return;
      return this.playSongs([first, ...rest.map(it => it.id).filter(id => id !== first)], 0, context);
    }
    const started = this.playSongs([first], 0, context);
    const queue = this.model;
    this.radioFill = queue;
    void this.fillRadioQueue(started, queue, seed, first, ready).catch(() => undefined);
    await started;
  }

  private async fillRadioQueue(
    started: Promise<void>,
    queue: Q.QueueModel,
    seed: RadioSeed,
    first: string,
    ready?: RadioItem[],
  ): Promise<void> {
    const current = () => this.radioFill === queue && this.model === queue && !this.live && canEditQueue();
    try {
      await started;
      if (!current()) return;
      const items = ready ?? await this.buildRadio(seed, RADIO_COUNT, new Set([first]), 'interactive');
      if (!current()) return;
      this.addToQueue(items.map(it => it.id).filter(id => id !== first && isPlayable(id)));
    } finally {
      if (this.radioFill === queue) {
        this.radioFill = null;
        if (this.model === queue && !this.live && canEditQueue()) this.checkAutoplay();
      }
    }
  }

  setSleepTimer(minutes: number | 'endOfTrack' | null): void {
    if (minutes !== null && !this.live && !canEditQueue()) return;
    this.sleep = sleepTimerFor(minutes, Date.now());
    if (this.sleep.endOfTrack) this.cancelPrefetch();
    this.applyLoop();
    if (this.sleepTimeout) clearTimeout(this.sleepTimeout);
    this.sleepTimeout = this.sleep.endsAt === null ? null : setTimeout(() => {
      this.sleepTimeout = null;
      this.fireSleep(false);
    }, Math.max(0, this.sleep.endsAt - Date.now()));
    this.applyVolume();
    this.publish();
    this.reconcileSoon();
  }

  /** Like/unlike the current song; the heart changes only after the server confirms (prior-art a.9). */
  async toggleLikeCurrent(): Promise<void> {
    if (isOfflineNow()) throw new OfflineError();
    const row = this.currentRow();
    const client = getClientOrNull();
    if (!row || !client || this.live || usePlayerStore.getState().likePending) return;
    const wasStarred = !!row.starredAt;
    const accountId = this.accountId;
    const account = getAccount();
    const epoch = dbEpoch();
    const current = () => account === getAccount() && accountId === this.accountId && epoch === dbEpoch();
    usePlayerStore.setState({ likePending: true, likeError: null });
    try {
      if (wasStarred) await client.unstar({ id: [row.id] });
      else await client.star({ id: [row.id] });
      if (!current()) return;
      const starredAt = wasStarred ? null : new Date().toISOString();
      const latest = this.rows.get(row.id) ?? row;
      this.rows.set({ ...latest, starredAt });
      this.publish();
      if (hasDb() && currentAccountId() === accountId) await setStarredLocal('song', row.id, starredAt).catch(() => undefined);
    } catch (e) {
      if (!current()) return;
      usePlayerStore.setState({ likeError: `Could not save. ${friendlyMessage(e)}` });
    } finally {
      if (current()) usePlayerStore.setState({ likePending: false });
    }
  }

  // ----- internet radio (contract request from screens-browse) -----------------------------

  /** Plays an external station URL instead of the queue (paused, kept). Not scrobbled, not persisted. */
  async playStream(station: StationInput): Promise<void> {
    if (isOfflineNow()) throw new OfflineError();
    const url = station.streamUrl.trim();
    if (!/^https?:\/\/\S+$/i.test(url)) throw new Error('This station has no playable stream address.');
    const devices = sharedPlayback();
    if (devices?.controller && this.isOutput(devices)) throw new Error('Leave the group before starting internet radio.');
    this.reserveIntent();
    if (devices?.controller) this.pauseHere();
    else this.pause();
    // Cancel a queued rebuild before installing the live player. The queue resumes lazily on Play.
    this.unloadNative();
    this.stopLive();
    const name = redact(station.name);
    const player = createAudioPlayer({ uri: url, name }, { updateInterval: 1000 });
    const info: LiveStream = station.homePageUrl
      ? { id: station.id, name, homePageUrl: station.homePageUrl }
      : { id: station.id, name };
    const session: LiveSession = {
      player,
      station: info,
      intent: true,
      audible: false,
      buffering: true,
      sub: player.addListener('playbackStatusUpdate', (s: AudioStatus) => this.onLiveStatus(session, s)),
    };
    this.live = session;
    try {
      player.setActiveForLockScreen(true, { title: name, artist: 'Internet radio' }, { isLiveStream: true });
    } catch {
      // Lock-screen controls are best-effort for radio.
    }
    this.lockScreenActive = false; // the queue playlist re-claims the lock screen on its next play
    player.play();
    this.publish({ error: null });
  }

  stopStream(): void {
    this.cancelPreloading();
    this.gen++;
    this.stopLive();
    this.publish();
  }

  private stopLive(): void {
    const live = this.live;
    if (!live) return;
    this.live = null;
    live.sub.remove();
    try {
      live.player.clearLockScreenControls();
    } catch {
      // ignore
    }
    try {
      live.player.pause();
      live.player.remove();
    } catch {
      // already released
    }
  }

  private onLiveStatus(session: LiveSession, s: AudioStatus): void {
    if (this.live !== session) return;
    const err = (s as AudioStatus & { error?: unknown }).error;
    session.audible = s.playing && !s.isBuffering;
    session.buffering = s.isBuffering;
    if (s.isLoaded && !s.isBuffering && session.intent !== s.playing) {
      this.cancelPreloading();
      this.gen++;
      this.invalidateAutoplay();
      session.intent = s.playing;
    }
    if (sleepDue(this.sleep, Date.now())) this.fireSleep(false);
    else this.applyVolume();
    this.publish(err ? { error: 'This station could not be played. Check the stream address in Navidrome.' } : undefined);
  }

  // ----- play-queue sync ---------------------------------------------------------------------

  /** A server-saved queue newer than ours (another client, or another Beatly install), else null. */
  async fetchRemoteQueue(): Promise<RemoteQueueOffer | null> {
    const client = getClientOrNull();
    const accountId = this.accountId;
    const gen = this.gen;
    if (!client || isOfflineNow()) return null;
    let entries: Song[] = [];
    let index = 0;
    let positionMs = 0;
    let changed = '';
    let changedBy = '';
    if (client.has('indexBasedQueue')) {
      const q = await client.getPlayQueueByIndex({ timeoutMs: 10_000 });
      if (!q) return null;
      entries = q.entry;
      index = q.currentIndex;
      positionMs = q.position ?? 0;
      changed = q.changed;
      changedBy = q.changedBy;
    } else {
      const q = await client.getPlayQueue({ timeoutMs: 10_000 });
      if (!q) return null;
      entries = q.entry;
      index = Math.max(0, entries.findIndex((e) => e.id === q.current));
      positionMs = q.position ?? 0;
      changed = q.changed;
      changedBy = q.changedBy;
    }
    if (accountId !== this.accountId || gen !== this.gen) return null;
    if (entries.length === 0) {
      usePlayerStore.setState({ remoteOffer: null });
      return null;
    }
    for (const e of entries) {
      const row = songRowFromApi(e);
      if (row && !this.rows.has(row.id)) this.rows.set(row);
    }
    const songIds = entries.map((e) => e.id);
    const local = this.model.items.map((it) => it.songId);
    index = clamp(index, 0, songIds.length - 1);
    const sameContent = local.length === songIds.length && local.every((id, i) => id === songIds[i]) && index === this.model.index
      && Math.abs(positionMs / 1000 - this.positionSec) < 1;
    const newer = remoteIsNewer({
      remoteChangedAt: parseServerTime(changed),
      remoteChangedBy: changedBy,
      clientName: client.clientName || CLIENT_NAME,
      localChangedAt: Math.max(this.changedAt, this.remoteSavedAt),
      localEmpty: this.model.index < 0,
      sameContent,
    });
    if (!newer) {
      usePlayerStore.setState({ remoteOffer: null });
      return null;
    }
    const offer: RemoteQueueOffer = {
      songIds,
      index: clamp(index, 0, songIds.length - 1),
      positionSec: Math.max(0, positionMs / 1000),
      changedBy,
      changedAt: changed,
    };
    usePlayerStore.setState({ remoteOffer: offer });
    return offer;
  }

  /** Loads a remote queue paused at its saved position ("Continue from …"). */
  acceptRemoteQueue(offer: RemoteQueueOffer): void {
    if (canEditQueue()) this.loadQueue(offer);
  }

  private loadQueue(offer: RemoteQueueOffer, devices?: LocalQueue): void {
    if (offer.songIds.length === 0) return;
    if (!this.beforeMove) this.snapshotQueue();
    this.stopLive();
    this.syncNativeIndex();
    this.cancelPreloading();
    this.gen++;
    this.invalidateAutoplay();
    void this.scrobbler.end('replaced', this.positionSec);
    if (this.intent) this.pl?.pause();
    const repeat = devices?.repeat ?? this.model.repeat;
    this.model = Q.createQueue(offer.songIds, {
      startIndex: offer.index, repeat: repeat === 'all' || repeat === 'one' ? repeat : 'off',
    }, this.newId);
    if (devices) this.rate = clamp(devices.rate, MIN_RATE, MAX_RATE);
    this.context = { kind: 'queue', title: offer.changedBy ? `Queue from ${offer.changedBy}` : 'Saved queue' };
    this.autoplay = [];
    this.autoplayFor = null;
    this.intent = false;
    this.ended = false;
    this.positionSec = offer.positionSec;
    this.changedAt = Date.now();
    this.unloadNative();
    useProgressStore.setState({ positionSec: this.positionSec });
    this.beginCurrent();
    this.publish({ remoteOffer: null });
    this.persistNow();
    if (!devices) void this.rows.ensure(offer.songIds.slice(0, 50), { network: true }).then(() => this.publish());
  }

  dismissRemoteQueue(): void {
    // Treat the dismissed queue as seen: our local state is now the newest we care about.
    this.changedAt = Date.now();
    this.publish({ remoteOffer: null });
    this.persistSoon();
  }

  /** Explicit action only. Restores a historical queue paused; Play starts it. */
  async resumeQueueSession(id: string): Promise<void> {
    const accountId = this.accountId;
    if (!accountId || !canEditQueue()) return;
    const saved = sessionPlayback(kv.getSync(sessionsKey(accountId)), accountId, id);
    if (!saved) return;
    const token = this.reserveIntent();
    await this.rows.ensure(saved.model.items.slice(Math.max(0, saved.model.index - 2), saved.model.index + 2).map(it => it.songId), { network: false });
    if (accountId !== this.accountId || !this.isIntentCurrent(token) || !canEditQueue()) return;
    this.snapshotQueue();
    this.stopLive();
    this.invalidateAutoplay();
    void this.scrobbler.end('replaced', this.positionSec);
    this.intent = false;
    this.unloadNative();
    this.model = saved.model;
    this.context = saved.context;
    this.positionSec = saved.positionSec;
    this.ended = false;
    this.changedAt = Date.now();
    this.beginCurrent();
    useProgressStore.setState({ positionSec: this.positionSec });
    this.publish(); this.persistNow(); this.syncQueueSoon();
  }

  private publishSessions(): void {
    const id = this.accountId;
    usePlayerStore.setState({ recentSessions: id ? listSessions(kv.getSync(sessionsKey(id)), id) : [] });
  }

  private playbackState(): RestoredPlayback {
    return {
      model: this.model, positionSec: this.positionSec, context: this.context, rate: this.rate,
      changedAt: this.changedAt, session: this.scrobbler.snapshot(),
    };
  }

  private snapshotQueue(saved = this.playbackState()): void {
    const id = this.accountId;
    if (!id || saved.model.index < 0) return;
    const playback = serializePlayback({ ...saved, accountId: id, session: null });
    kv.setSync(sessionsKey(id), addSession(kv.getSync(sessionsKey(id)), id, playback));
    this.publishSessions();
  }

  // =========================================================================================
  // Current item

  private currentRow(): SongRow | null {
    const cur = Q.current(this.model);
    return cur ? (this.rows.get(cur.songId) ?? null) : null;
  }

  private ensurePlaybackRow(id: string, startSec: number): Promise<void> {
    const row = this.rows.get(id);
    let formatFor: string | undefined;
    if (startSec > 0 && !row?.suffix.trim()) {
      const account = getAccount();
      const src = resolveSource(row ?? { id, suffix: '', bitRate: 0 }, { account, timeOffsetSec: startSec });
      if (account && src?.stageForSeek && !preparedSource(id, src, account.id)) formatFor = id;
    }
    return this.rows.ensure([id], { network: true, formatFor });
  }

  private durationSec(): number {
    const row = this.currentRow();
    const catalog = row && row.duration > 0 ? row.duration : 0;
    const slot = this.loaded ? this.mirror[this.nativeCur] : undefined;
    const native = this.nativeDurationSec > 0 ? this.nativeDurationSec + (slot?.offsetSec ?? 0) : 0;
    // Tags can understate the real length; trust the decoder when it reports more.
    return Math.max(catalog, native);
  }

  /** The current occurrence changed (or was restored): scrobble session, store, lock screen, volume. */
  private beginCurrent(restored?: PersistedPlaySession | null): void {
    const cur = Q.current(this.model);
    this.heardSlot = '';
    this.nativeDurationSec = 0;
    this.notAudibleSince = 0;
    if (!cur) {
      this.publish();
      return;
    }
    const row = this.rows.get(cur.songId);
    this.scrobbler.begin(cur.occurrenceId, cur.songId, row?.duration ?? 0, restored);
    usePlayerStore.setState({ likeError: null });
    this.publish({ error: null });
    this.applyVolume();
    this.updateLockScreen();
    if (!row) {
      const occ = cur.occurrenceId;
      void this.rows.ensure([cur.songId], { network: true }).then(() => {
        const now = Q.current(this.model);
        if (!now || now.occurrenceId !== occ) return;
        const loadedRow = this.rows.get(now.songId);
        if (loadedRow) this.scrobbler.setDuration(occ, loadedRow.duration);
        this.publish();
        this.applyVolume();
        this.updateLockScreen();
      });
    }
  }

  private jumpTo(qi: number, reason: EndReason, restartSame = false): void {
    const target = this.model.items[qi];
    if (!target) return;
    void this.scrobbler.end(reason, this.positionSec);
    this.model = Q.skipTo(this.model, qi);
    this.ended = false;
    this.positionSec = 0;
    this.changedAt = Date.now();
    this.pendingSeekSec = null;
    this.commandAt = Date.now();
    useProgressStore.setState({ positionSec: 0 });
    const k = !restartSame && this.loaded && this.pl && !this.nativeBroken ? this.findInMirror(target.occurrenceId) : -1;
    if (k >= 0 && this.pl) {
      if (k === this.nativeCur + 1) this.pl.next();
      else this.pl.skipTo(k);
      this.nativeCur = k;
      this.beginCurrent();
      if (this.intent) this.nativePlay();
      this.reconcileSoon();
    } else {
      this.beginCurrent();
      if (this.loaded || this.intent) void this.requestRebuild();
    }
    this.persistSoon();
    this.syncQueueSoon();
    this.checkAutoplay();
  }

  /** Native slot for an occurrence at its start (offset 0), nearest after the current item, then before. */
  private findInMirror(occurrenceId: string): number {
    for (let i = this.nativeCur + 1; i < this.mirror.length; i++) {
      if (this.mirror[i].occurrenceId === occurrenceId && this.mirror[i].offsetSec === 0) return i;
    }
    for (let i = this.nativeCur - 1; i >= 0; i--) {
      if (this.mirror[i].occurrenceId === occurrenceId && this.mirror[i].offsetSec === 0) return i;
    }
    return -1;
  }

  private commitAutoplay(): void {
    if (this.autoplay.length === 0) return;
    this.model = Q.append(this.model, this.autoplay);
    this.autoplay = [];
    this.autoplayFor = null;
    this.changedAt = Date.now();
  }

  // =========================================================================================
  // Native window

  private ensureNative(): AudioPlaylist {
    if (this.pl && !this.nativeBroken) return this.pl;
    this.destroyNative();
    const pl = createAudioPlaylist({ sources: [], updateInterval: UPDATE_INTERVAL_MS, loop: 'none' });
    this.plSubs = [
      pl.addListener('playlistStatusUpdate', (s) => this.onStatus(pl, s)),
      pl.addListener('trackChanged', () => {
        if (this.pl === pl) this.syncNativeIndex();
      }),
    ];
    this.pl = pl;
    this.applyLoop();
    this.nativeBroken = false;
    this.mirror = [];
    this.nativeCur = -1;
    this.lockScreenActive = false;
    this.lockMetaKey = '';
    this.carTimelineKey = '';
    this.volume = -1;
    pl.playbackRate = this.rate;
    return pl;
  }

  private destroyNative(): void {
    const pl = this.pl;
    for (const s of this.plSubs) s.remove();
    this.plSubs = [];
    this.pl = null;
    if (!pl) return;
    try {
      if (this.lockScreenActive) pl.clearLockScreenControls();
      pl.pause();
      pl.destroy();
    } catch {
      // ignore
    }
    try {
      pl.release();
    } catch {
      // already released
    }
    this.lockScreenActive = false;
  }

  private unloadNative(): void {
    this.cancelPrefetch();
    this.cancelRebuild?.();
    this.cancelRebuild = null;
    cancelPendingMedia();
    this.rebuildSeq++;
    this.rebuildPending = false;
    if (this.offsetSeekTimer) clearTimeout(this.offsetSeekTimer);
    this.offsetSeekTimer = null;
    this.loaded = false;
    this.mirror = [];
    this.nativeCur = -1;
    this.pendingSeekSec = null;
    this.audible = false;
    this.buffering = false;
    const pl = this.pl;
    if (!pl) return;
    try {
      pl.pause();
      pl.clear();
      if (this.lockScreenActive) pl.clearLockScreenControls();
    } catch {
      // ignore
    }
    this.lockScreenActive = false;
    this.lockMetaKey = '';
    this.carTimelineKey = '';
  }

  private enqueueWork(fn: () => Promise<void>): Promise<void> {
    const run = () =>
      fn().catch(() => {
        // Native work failures surface through status events; never break the chain.
      });
    const p = this.work.then(run, run);
    this.work = p;
    return p;
  }

  /** Reloads the window around the current item at `positionSec`; plays if the intent is set at that time. */
  private requestRebuild(): Promise<void> {
    this.cancelPrefetch();
    this.cancelRebuild?.();
    if (this.rebuildPending) cancelPendingMedia();
    let cancel!: () => void;
    const cancelled = new Promise<void>(resolve => { cancel = resolve; });
    this.cancelRebuild = cancel;
    if (this.offsetSeekTimer) clearTimeout(this.offsetSeekTimer);
    this.offsetSeekTimer = null;
    const seq = ++this.rebuildSeq;
    this.loaded = false;
    this.rebuildPending = true;
    // Stop the old item right away; the reload may wait for metadata.
    try {
      this.pl?.pause();
    } catch {
      // ignore
    }
    return this.enqueueWork(async () => {
      if (seq !== this.rebuildSeq) return;
      try {
        await Promise.race([this.rebuild(seq), cancelled]);
      } finally {
        if (seq === this.rebuildSeq) this.rebuildPending = false;
      }
    });
  }

  private async rebuild(seq: number): Promise<void> {
    if (this.live) return;
    const cur = Q.current(this.model);
    if (!cur) {
      this.unloadNative();
      return;
    }
    const w = desiredWindow(this.model, this.autoplay, { ahead: this.aheadCount() });
    if (!w) return;
    await this.ensurePlaybackRow(cur.songId, this.positionSec);
    if (seq !== this.rebuildSeq) return;
    this.warmWindowRows(w.slots.filter(s => s.songId !== cur.songId).map(s => s.songId), seq);
    const now = Q.current(this.model);
    if (!now || now.occurrenceId !== cur.occurrenceId) return;
    if (!this.playable(cur.songId)) {
      if (this.skipToPlayable()) return;
      if (this.intent && !useSettings.getState().offlineMode) {
        this.waitForNetwork(cur.occurrenceId);
        return;
      }
      this.failUnplayable("This song isn't downloaded. Turn off Offline mode or download it to play.");
      return;
    }
    const startSec = this.positionSec;
    const planned = await this.planSlots(w.slots, w.current, startSec);
    if (seq !== this.rebuildSeq) return;
    if (!planned) {
      const wanted = this.intent;
      this.failUnplayable('This song could not be loaded. Check your connection or try again.');
      this.recoverIfUnreachable(cur.occurrenceId, wanted);
      return;
    }
    const pl = this.ensureNative();
    pl.clear();
    for (const slot of planned.slots) pl.add({ uri: slot.uri, name: this.rows.get(slot.songId)?.title ?? '' });
    pl.skipTo(planned.current);
    this.mirror = planned.slots;
    this.nativeCur = planned.current;
    this.loaded = true;
    this.audible = false;
    this.nativeDurationSec = 0;
    const slot = planned.slots[planned.current];
    this.pendingSeekSec = slot.seekMode === 'native' && startSec > 0.5 ? startSec : null;
    this.positionSec = slot.seekMode === 'native' ? startSec : slot.offsetSec;
    useProgressStore.setState({ positionSec: this.positionSec });
    this.volume = -1;
    this.applyVolume();
    this.updateLockScreen();
    if (this.intent) this.nativePlay();
    // Play retries a failed source in place, without another beginCurrent().
    this.publish({ error: null });
  }

  /** Fetch neighbours without delaying the current item or later native commands. */
  private warmWindowRows(ids: readonly string[], seq: number): void {
    // Background metadata uses one request slot, leaving capacity for the next tap.
    // It must never hold the native mutation queue while an unrelated row is slow.
    void this.rows.ensure(ids, { network: true, concurrency: 1 }).then(() => {
      if (seq === this.rebuildSeq) this.reconcileSoon();
    }).catch(() => undefined);
  }

  /** Resolves sources for window slots; unresolved neighbours are left out. */
  private async planSlots(
    slots: readonly { occurrenceId: string; songId: string; virtual: boolean }[],
    currentIndex: number,
    currentOffsetSec: number,
    keepCurrent?: NativeSlot,
  ): Promise<{ slots: NativeSlot[]; current: number } | null> {
    const account = getAccount();
    const out: NativeSlot[] = [];
    const retained: string[] = [];
    let current = -1;
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (i === currentIndex && keepCurrent) {
        if (account && keepCurrent.kind !== 'downloaded') retained.push(sourceCacheKey(s.songId, keepCurrent, account.id));
        current = out.length;
        out.push(keepCurrent);
        continue;
      }
      if (i !== currentIndex && !this.playable(s.songId)) continue;
      const row = this.rows.get(s.songId);
      const facts = row ?? { id: s.songId, suffix: '', bitRate: 0 };
      let src = resolveSource(facts, { timeOffsetSec: i === currentIndex ? currentOffsetSec : 0, account });
      if (src && account && src.kind !== 'downloaded') {
        retained.push(sourceCacheKey(s.songId, src, account.id));
        const retryPrivately = i === currentIndex && (this.retries.get(s.occurrenceId) ?? 0) > 0;
        const ready = retryPrivately ? null : preparedSource(s.songId, src, account.id);
        if (ready) src = ready;
        else if (i === currentIndex) {
          retainMedia(retained);
          src = await prepareSource(s.songId, src, account, retryPrivately);
        }
        else {
          // The native successor is required for OS Next, including paused/cellular playback.
          // Stage guarded fallback audio without delaying the current song's startup.
          if (i > currentIndex) this.prepareNextSource(s.songId, src, account);
          continue;
        }
      }
      if (!src) {
        if (i === currentIndex) return null;
        continue;
      }
      if (i === currentIndex) current = out.length;
      out.push({
        occurrenceId: s.occurrenceId,
        songId: s.songId,
        virtual: s.virtual,
        variant: src.offsetSec > 0 ? `${src.variant}@${src.offsetSec}` : src.variant,
        key: `n${++this.slotSeq}`,
        uri: src.uri,
        kind: src.kind,
        quality: src.quality,
        seekMode: src.seekMode,
        offsetSec: src.offsetSec,
      });
    }
    retainMedia(retained);
    return current >= 0 ? { slots: out, current } : null;
  }

  private prepareNextSource(songId: string, src: ResolvedSource, account: Account): void {
    const seq = this.rebuildSeq;
    const key = `${seq}:${sourceCacheKey(songId, src, account.id)}`;
    if (this.preparingNext === key) return;
    this.preparingNext = key;
    void prepareSource(songId, src, account).then((ready) => {
      if (ready && seq === this.rebuildSeq && account === getAccount()) this.reconcileSoon();
    }).catch(() => { /* A failed neighbour must not interrupt the current song. */ });
  }

  private aheadCount(): number {
    // Transport navigation needs a successor even with preload/gapless off or playback paused.
    return this.sleep.endOfTrack ? 0 : 1;
  }

  private setNativePreloading(enabled: boolean): boolean {
    const pl = this.pl;
    if (Platform.OS !== 'android' || !pl) return false;
    // Older installed binaries and Expo Go retain the guarded JS fallback.
    if ('rillPreloadEnabled' in pl && typeof pl.rillPreloadEnabled === 'boolean') {
      if (pl.rillPreloadEnabled !== enabled) pl.rillPreloadEnabled = enabled;
      return true;
    }
    return false;
  }

  private cancelPreloading(): void {
    this.preloader.cancel();
    this.setNativePreloading(false);
  }

  // Full-track caching is separate from the next item's gapless preload.
  // An empty list interrupts the native worker even if no more statuses arrive.
  private cancelPrefetch(): void {
    if (!this.prefetchKey) return;
    this.prefetchKey = '';
    prefetchPlayback([]);
  }

  /** Clear disposable native stream bytes without touching downloaded songs. */
  async clearPlaybackCache(): Promise<void> {
    const pl = this.ensureNative();
    if (pl && 'clearPlaybackCache' in pl && typeof pl.clearPlaybackCache === 'function') {
      await pl.clearPlaybackCache();
    }
  }

  /**
   * Fully cache the next few streamed items while the current one plays well, so a dead zone does
   * not interrupt them. Pauses while the current item buffers so it never competes for bandwidth.
   */
  private updatePrefetch(): void {
    const settings = useSettings.getState();
    const account = getAccount();
    const urls: string[] = [];
    if (account && settings.preloadNext && this.loaded && this.intent && this.audible && !this.buffering && !this.live &&
        !this.sleep.endOfTrack && !isOfflineNow()) {
      const slots = desiredWindow(this.model, this.autoplay, { behind: 0, ahead: PREFETCH_AHEAD })?.slots.slice(1) ?? [];
      const missing = slots.map(slot => slot.songId).filter(id => !this.rows.has(id));
      if (missing.length) void this.rows.ensure(missing, { network: false }).catch(() => undefined);
      for (const slot of slots) {
        const row = this.rows.get(slot.songId);
        const src = row ? resolveSource(row, { account }) : null;
        // Only directly verified streams use the native cache; private staging has its own path.
        const ready = src ? preparedSource(slot.songId, src, account.id) : null;
        if (ready && ready.kind !== 'downloaded' && !ready.cached && /^https?:/.test(ready.uri)) urls.push(ready.uri);
      }
    }
    const key = urls.join('\0');
    if (key === this.prefetchKey) return;
    this.prefetchKey = key;
    prefetchPlayback(urls);
  }

  private updatePreload(): void {
    this.updatePrefetch();
    const settings = useSettings.getState();
    if (!shouldPrefetch(settings, useNetwork.getState(), this.intent, this.sleep.endOfTrack) || !this.audible || this.buffering || isOfflineNow()) {
      this.cancelPreloading(); return;
    }
    const next = desiredWindow(this.model, this.autoplay, { behind: 0, ahead: 1 })?.slots[1];
    const row = next ? this.rows.get(next.songId) : null;
    const account = getAccount();
    const src = row ? resolveSource(row, { account }) : null;
    if (!next || !src || src.kind === 'downloaded' || !account) { this.cancelPreloading(); return; }
    if (this.setNativePreloading(true)) {
      this.preloader.cancel();
      return;
    }
    this.preloader.start(`${account.id}:${next.occurrenceId}:${src.variant}`, src.uri);
  }

  private reconcileSoon(): void {
    if (this.reconcileQueued) return;
    this.reconcileQueued = true;
    void this.enqueueWork(async () => {
      this.reconcileQueued = false;
      await this.reconcile();
    });
  }

  /** Brings the native window in line with the model without touching the current item. */
  private async reconcile(): Promise<void> {
    if (!this.loaded || !this.pl || this.rebuildPending) return;
    this.syncNativeIndex();
    const cur = Q.current(this.model);
    if (!cur) return;
    const w = desiredWindow(this.model, this.autoplay, { ahead: this.aheadCount() });
    if (!w) return;
    await this.rows.ensure(
      w.slots.map((s) => s.songId),
      { network: false },
    );
    const pl = this.pl;
    if (!this.loaded || !pl || this.rebuildPending) return;
    this.syncNativeIndex();
    const curSlot = this.mirror[this.nativeCur];
    const nowCur = Q.current(this.model);
    if (!curSlot || !nowCur || curSlot.occurrenceId !== nowCur.occurrenceId) return;
    const w2 = desiredWindow(this.model, this.autoplay, { ahead: this.aheadCount() });
    if (!w2) return;
    const seq = this.rebuildSeq;
    const planned = await this.planSlots(w2.slots, w2.current, curSlot.offsetSec, curSlot);
    if (seq !== this.rebuildSeq || pl !== this.pl || curSlot !== this.mirror[this.nativeCur]) return;
    if (!planned) return;
    const plan = planReconcile(this.mirror, this.nativeCur, planned.slots, planned.current, { editBehind: EDIT_BEHIND });
    if (!plan) return;
    const byKey = (slot: PlannedSlot) => slot as NativeSlot;
    for (const op of plan.ops) {
      let live: number;
      try {
        live = pl.currentIndex;
      } catch {
        return;
      }
      if (live !== this.nativeCur) {
        // The native player moved while we were editing: let the move handler run, then plan again.
        this.syncNativeIndex();
        this.reconcileSoon();
        return;
      }
      this.execOp(pl, op);
      const next = applyOps(this.mirror, this.nativeCur, [op], byKey);
      this.mirror = next.slots;
      this.nativeCur = next.current;
    }
    let count = -1;
    try {
      count = pl.trackCount;
    } catch {
      // ignore
    }
    if (count >= 0 && count !== this.mirror.length) {
      // Native rejected an item (bad URI): resync from scratch at the current position.
      void this.requestRebuild();
      return;
    }
    if (plan.behindExcess > IOS_BEHIND_LIMIT && !this.intent) void this.requestRebuild();
  }

  private execOp(pl: AudioPlaylist, op: WindowOp): void {
    if (op.type === 'remove') pl.remove(op.index);
    else {
      const slot = op.slot as NativeSlot;
      const source = { uri: slot.uri, name: this.rows.get(slot.songId)?.title ?? '' };
      if (op.type === 'add') pl.add(source);
      else pl.insert(source, op.index);
    }
  }

  /** Reads the synchronous native index and handles a move the native player made by itself. */
  private syncNativeIndex(): void {
    const pl = this.pl;
    if (!pl || !this.loaded) return;
    let live: number;
    try {
      live = pl.currentIndex;
    } catch {
      return;
    }
    if (live === this.nativeCur || live < 0 || live >= this.mirror.length) return;
    if (this.ended) {
      // After the end, appended items may become "current" natively; Play decides what happens next.
      this.nativeCur = live;
      return;
    }
    this.onNativeMoved(live);
  }

  private onNativeMoved(live: number): void {
    const prev = this.mirror[this.nativeCur];
    const slot = this.mirror[live];
    const prevIndex = this.nativeCur;
    this.nativeCur = live;
    this.cancelPreloading();
    this.gen++; // Every observed track change invalidates pending selections, including near-end skips.
    const natural = this.model.repeat !== 'one' && live === prevIndex + 1 && endedNaturally(this.positionSec, this.durationSec(), this.rate);
    if (!natural) {
      this.invalidateAutoplay();
      if (prev && prev.occurrenceId === slot.occurrenceId) {
        // A duplicate native slot belongs to this phone, never to a remote queue.
        if (!canEditQueue()) return;
        if (live > prevIndex) this.next();
        else this.previous();
        return;
      }
    }
    const finalPos = natural ? Math.max(this.positionSec, this.durationSec()) : this.positionSec;
    let qi = Q.indexOfOccurrence(this.model, slot.occurrenceId);
    if (qi < 0 && slot.virtual) {
      this.commitAutoplay();
      qi = Q.indexOfOccurrence(this.model, slot.occurrenceId);
    }
    void this.scrobbler.end(natural ? 'transition' : 'skip', finalPos);
    this.positionSec = slot.offsetSec;
    this.pendingSeekSec = null;
    useProgressStore.setState({ positionSec: this.positionSec });
    if (qi < 0) {
      // The item was removed from the queue before the window caught up: continue with the model's next item.
      const base = prev ? Q.indexOfOccurrence(this.model, prev.occurrenceId) : this.model.index;
      const from = base >= 0 ? Q.skipTo(this.model, base) : this.model;
      const ni = Q.nextIndex(from, true);
      if (ni === null) {
        this.finishQueue();
        return;
      }
      this.model = Q.skipTo(from, ni);
      this.beginCurrent();
      void this.requestRebuild();
      return;
    }
    this.model = Q.skipTo(this.model, qi);
    this.beginCurrent();
    this.reconcileSoon();
    this.persistSoon();
    this.syncQueueSoon();
    this.checkAutoplay();
  }

  private nativePlay(): void {
    const pl = this.pl;
    if (!pl || !this.loaded) return;
    this.commandAt = Date.now();
    this.updateLockScreen();
    // With a pending seek, playback starts once the seek lands (no blip from 0:00).
    if (this.pendingSeekSec !== null) return;
    pl.play();
  }

  // =========================================================================================
  // Native status

  private onStatus(pl: AudioPlaylist, s: AudioPlaylistStatus): void {
    if (pl !== this.pl) return;
    if (this.live) return;
    const devices = sharedPlayback();
    const managed = devices?.managed ? devices : null;
    // Media3 button presses use controller.play/pause. A native focus restore
    // must never revive a removed or paused output, even during a rebuild.
    // Discovery can reveal another room while an independent local song is playing.
    // Removal and Pause both clear intent. A discovery alone must leave that song alone.
    if (managed && s.playing && !s.isBuffering && !this.intent) {
      if (pl.playing) this.pauseHere();
      return;
    }
    // Native events are queued. Clearing a prepared Media3 playlist can emit ENDED for
    // the empty window, then arrive after add/skipTo/play installed the new selection at
    // the same index. Reject obsolete window snapshots before they change any state.
    if (s.trackCount === 0 || s.trackCount !== pl.trackCount || s.currentIndex !== pl.currentIndex) return;
    // A terminal event must still describe a stopped final slot. An old window can
    // have the same size/index as its replacement while the replacement is playing.
    if (s.didJustFinish && (s.currentIndex !== s.trackCount - 1 || pl.playing || pl.isBuffering)) return;
    this.syncNativeIndex();
    const err = (s as AudioPlaylistStatus & { error?: { message?: string } | null }).error;
    if (err && this.loaded) {
      this.onNativeError();
      return;
    }
    if (!this.loaded) return;
    // A queued ready/paused snapshot can arrive after Play was accepted.
    if (managed && s.isLoaded && !s.isBuffering && !s.didJustFinish && s.playing !== pl.playing) return;
    this.syncNativeIndex();
    const now = Date.now();
    const slot = this.mirror[this.nativeCur];
    const fresh = s.currentIndex === this.nativeCur;
    if (fresh && slot) {
      if (Number.isFinite(s.duration) && s.duration > 0) {
        const durationChanged = this.nativeDurationSec !== s.duration;
        this.nativeDurationSec = s.duration;
        if (durationChanged) this.updateCarTimeline(pl, slot);
        this.scrobbler.setDuration(slot.occurrenceId, this.durationSec());
      }
      if (this.pendingSeekSec !== null && s.isLoaded) this.applyPendingSeek(pl, slot);
      const t = Number.isFinite(s.currentTime) ? s.currentTime : 0;
      if (this.pendingSeekSec === null && now - this.seekAt > 400 && !this.offsetSeekTimer) {
        if (this.model.repeat === 'one' && !this.sleep.endOfTrack && s.playing &&
            this.positionSec > 2 && t + slot.offsetSec < this.positionSec - 2 &&
            endedNaturally(this.positionSec, this.durationSec(), this.rate)) {
          void this.scrobbler.end('transition', Math.max(this.positionSec, this.durationSec()));
          this.positionSec = t + slot.offsetSec;
          this.beginCurrent();
        }
        this.positionSec = slot.offsetSec + t;
      }
    }
    const audible = fresh && s.playing && !s.isBuffering;
    const buffering = this.intent && (s.isBuffering || (!s.isLoaded && this.pendingSeekSec === null));

    // An unplug or focus loss can be the only stopped event, even immediately
    // after starting. A playlist that has never played is still preparing.
    if (managed && fresh && slot && this.heardSlot === slot.key && this.intent && !s.playing &&
        s.isLoaded && !s.isBuffering && !s.didJustFinish && pl.isLoaded && !pl.isBuffering &&
        this.pendingSeekSec === null && !this.rebuildPending) {
      this.invalidateAutoplay();
      managed.interrupted();
      // A removed phone no longer belongs to the group. Explicit native
      // pause also clears Expo's delayed resume flag after transient loss.
      if (this.intent) this.pauseHere();
      return;
    }
    // Standalone playback follows native controls directly.
    if (!managed && fresh && s.isLoaded && !s.isBuffering && now - this.commandAt > EXTERNAL_PAUSE_GRACE_MS && this.pendingSeekSec === null) {
      if (s.playing && !this.intent) {
        this.cancelPreloading();
        this.gen++;
        this.invalidateAutoplay();
        this.intent = true;
        this.ended = false;
        this.stopLive();
      } else if (!s.playing && this.intent && !s.didJustFinish) {
        this.cancelPreloading();
        this.gen++;
        this.invalidateAutoplay();
        this.intent = false;
        this.persistSoon();
        this.syncQueueSoon(1_000);
      }
    }

    if (audible) {
      if (slot && this.intent) this.heardSlot = slot.key;
      this.consecutiveErrors = 0;
      this.notAudibleSince = 0;
      if (slot) this.retries.delete(slot.occurrenceId);
      if (this.netWait) this.clearNetWait();
      else if (usePlayerStore.getState().mediaNotice === NETWORK_WAIT_NOTICE) this.publish({ mediaNotice: null });
      this.showCarNotice('');
    } else if (this.intent && !this.notAudibleSince) {
      this.notAudibleSince = now;
    }
    if (audible !== this.audible) {
      this.audible = audible;
      this.scrobbler.stateChanged(audible, this.positionSec);
    }
    this.scrobbler.tick(now, audible, this.positionSec, this.rate);

    if (sleepDue(this.sleep, now)) this.fireSleep(false);
    else if (this.sleep.endsAt !== null) this.applyVolume();

    const prevPos = useProgressStore.getState().positionSec;
    if (Math.abs(prevPos - this.positionSec) >= 0.05) useProgressStore.setState({ positionSec: this.positionSec });
    if (audible && now - this.lastPersistAt > PERSIST_EVERY_MS) this.persistNow();
    if (audible && now - this.lastPositionSyncAt >= SYNC_POSITION_EVERY_MS) {
      this.lastPositionSyncAt = now;
      this.changedAt = now;
      this.syncQueueSoon();
    }
    this.buffering = buffering;
    this.updatePreload();

    const st = usePlayerStore.getState();
    if (st.isPlaying !== audible || st.buffering !== buffering || st.playIntent !== this.intent || st.durationSec !== this.durationSec() || st.ended !== this.ended) {
      this.buffering = buffering;
      this.publish();
    }

    // iOS reports no item errors: a long silent stall while we want playback is treated as one.
    if (this.intent && this.notAudibleSince && now - this.notAudibleSince > STALL_MS) {
      this.notAudibleSince = 0;
      if (!isOfflineNow()) {
        this.onStall();
        return;
      }
      // The buffer ran dry in a dead zone: move on to music that plays offline.
      const id = Q.current(this.model)?.songId;
      if (id && !this.playable(id) && this.skipToPlayable()) return;
    }
    if (fresh && s.didJustFinish) this.onFinished();
  }

  private applyPendingSeek(pl: AudioPlaylist, slot: NativeSlot): void {
    const target = this.pendingSeekSec;
    if (target === null) return;
    this.pendingSeekSec = null;
    this.seekAt = Date.now();
    const seq = this.rebuildSeq;
    const key = slot.key;
    pl.seekTo(Math.max(0, target - slot.offsetSec)).then(
      () => {
        if (this.pl === pl && this.intent && this.loaded && seq === this.rebuildSeq && this.mirror[this.nativeCur]?.key === key) pl.play();
      },
      () => {
        if (this.pl === pl && this.intent && this.loaded && seq === this.rebuildSeq && this.mirror[this.nativeCur]?.key === key) pl.play();
      },
    );
  }

  /** The native player ran out of items. */
  private onFinished(): void {
    this.syncNativeIndex();
    if (this.ended) return;
    if (this.sleep.endOfTrack) {
      this.fireSleep(true);
      return;
    }
    const ni = Q.nextIndex(this.model, true);
    if (ni !== null) {
      // The window was short (unplayable neighbours skipped, or a refill raced the end): keep going.
      void this.scrobbler.end('transition', Math.max(this.positionSec, this.durationSec()));
      this.model = Q.skipTo(this.model, ni);
      this.positionSec = 0;
      this.beginCurrent();
      void this.requestRebuild();
      return;
    }
    if (this.autoplay.length > 0 && useSettings.getState().autoplaySimilar && this.model.repeat === 'off') {
      void this.scrobbler.end('transition', Math.max(this.positionSec, this.durationSec()));
      this.commitAutoplay();
      const n = Q.nextIndex(this.model, true);
      if (n !== null) {
        this.model = Q.skipTo(this.model, n);
        this.positionSec = 0;
        this.beginCurrent();
        void this.requestRebuild();
        return;
      }
    }
    this.finishQueue();
  }

  /** End of queue: shown as ended (not playing); Play restarts (a.13.6). */
  private finishQueue(): void {
    this.cancelPrefetch();
    void this.scrobbler.end('ended', Math.max(this.positionSec, this.durationSec()));
    this.ended = true;
    this.intent = false;
    this.audible = false;
    this.positionSec = this.durationSec();
    useProgressStore.setState({ positionSec: this.positionSec });
    this.publish();
    this.persistNow();
    this.syncQueueSoon(1_000);
  }

  private onNativeError(): void {
    this.cancelPrefetch();
    const cur = Q.current(this.model);
    // ExoPlayer stays idle after an error and expo-audio cannot re-prepare it: recreate on the next load.
    this.nativeBroken = Platform.OS === 'android';
    this.loaded = false;
    this.audible = false;
    this.scrobbler.markSourceFailed();
    if (!cur) return;
    const offline = isOfflineNow();
    const tries = (this.retries.get(cur.occurrenceId) ?? 0) + 1;
    this.retries.set(cur.occurrenceId, tries);
    if (offline) {
      if (this.skipToPlayable()) return;
      if (this.intent && !useSettings.getState().offlineMode) {
        this.waitForNetwork(cur.occurrenceId);
        return;
      }
      this.intent = false;
      this.publish({ error: "You're offline and this song isn't downloaded." });
      return;
    }
    if (tries <= RETRIES_PER_ITEM) {
      // Retry the same occurrence at the same position (network hiccup), after 1 s then 2 s.
      const occ = cur.occurrenceId;
      setTimeout(() => {
        const now = Q.current(this.model);
        if (now && now.occurrenceId === occ && !this.loaded && !this.rebuildPending) void this.requestRebuild();
      }, tries * 1_000);
      this.publish();
      return;
    }
    this.consecutiveErrors++;
    if (this.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
      this.intent = false;
      this.publish({ error: 'Songs could not be played. Check your connection to Navidrome.' });
      this.recoverIfUnreachable(cur.occurrenceId, true);
      return;
    }
    // Keep the failed occurrence selected. Silently skipping makes an album or liked queue omit songs
    // that can still play when retried individually. Play retries this item with a private file.
    this.intent = false;
    this.publish({ error: 'This song could not be played. Press Play to retry, or Next to skip it.' });
    this.recoverIfUnreachable(cur.occurrenceId, true);
  }

  private failUnplayable(message: string): void {
    this.intent = false;
    this.loaded = false;
    this.publish({ error: message });
  }

  private fireSleep(endOfTrack: boolean): void {
    this.cancelPrefetch();
    if (this.sleepTimeout) clearTimeout(this.sleepTimeout);
    this.sleepTimeout = null;
    this.sleep = SLEEP_OFF;
    if (this.live) {
      this.live.intent = false;
      this.live.audible = false;
      this.live.player.pause();
    }
    if (endOfTrack) {
      // The current song finished; keep the queue and wait at the next item, paused.
      void this.scrobbler.end('ended', Math.max(this.positionSec, this.durationSec()));
      const ni = Q.nextIndex(this.model, true);
      this.intent = false;
      this.loaded = false;
      if (ni !== null && ni !== this.model.index) {
        this.model = Q.skipTo(this.model, ni);
        this.positionSec = 0;
      } else {
        this.ended = true;
        this.positionSec = this.durationSec();
      }
      this.beginCurrent();
      useProgressStore.setState({ positionSec: this.positionSec });
    } else {
      this.intent = false;
      this.pl?.pause();
      this.scrobbler.stateChanged(false, this.positionSec);
    }
    this.volume = -1;
    this.applyVolume();
    this.publish();
    this.persistNow();
    this.reconcileSoon();
  }

  // =========================================================================================
  // Output: volume, lock screen, store

  private applyVolume(): void {
    if (this.live) {
      this.live.player.volume = sleepFadeFactor(this.sleep, Date.now());
      return;
    }
    const pl = this.pl;
    if (!pl) return;
    const row = this.currentRow();
    const v = this.deviceMuted ? 0 : this.deviceGain * replayGainVolume(row?.replayGain, useSettings.getState().replayGain) * sleepFadeFactor(this.sleep, Date.now());
    if (Math.abs(v - this.volume) < 0.002) return;
    this.volume = v;
    try {
      pl.volume = v;
    } catch {
      // ignore
    }
  }

  private applyLoop(): void {
    if (this.pl) this.pl.loop = this.model.repeat === 'one' && !this.sleep.endOfTrack ? 'single' : 'none';
  }

  // Transcoded streams may start at a server-side timeOffset. The car reports and accepts
  // positions on the song's full timeline, even though the decoder sees a shorter file.
  private updateCarTimeline(pl: AudioPlaylist, slot: NativeSlot): void {
    if (Platform.OS !== 'android' || !('setAutoTimeline' in pl) || typeof pl.setAutoTimeline !== 'function') return;
    const offset = Math.round(slot.offsetSec * 1000);
    const duration = Math.round(this.durationSec() * 1000);
    const canSeek = slot.seekMode !== 'none' && duration > 0;
    const key = `${slot.key}/${offset}/${duration}/${canSeek}`;
    if (key === this.carTimelineKey) return;
    pl.setAutoTimeline(offset, duration, canSeek);
    this.carTimelineKey = key;
  }

  private updateLockScreen(): void {
    const pl = this.pl;
    const row = this.currentRow();
    if (!pl || !this.loaded || !row || this.live) return;
    const slot = this.mirror[this.nativeCur];
    if (slot?.songId === row.id) this.updateCarTimeline(pl, slot);
    const artwork = artworkFor(row.coverArt);
    const meta: AudioMetadata = {
      title: redact(row.title),
      artist: redact(row.displayArtist || row.artist) || undefined,
      albumTitle: redact(row.album) || undefined,
      // Installed iOS loader uses URLSession.dataTask, which cannot load file URLs.
      artworkUrl: Platform.OS === 'ios' ? undefined : artwork,
    };
    const key = `${row.id}\u0000${meta.title}\u0000${meta.artist}\u0000${meta.albumTitle}\u0000${meta.artworkUrl}`;
    if (!artwork && row.coverArt && !isOfflineNow()) {
      const id = this.accountId;
      void prepareArtwork(row.coverArt).then(uri => {
        if (uri && id === this.accountId && row.id === this.currentRow()?.id) this.updateLockScreen();
      });
    }
    try {
      if (!this.lockScreenActive) {
        pl.setActiveForLockScreen(true, meta, { showNextTrack: true, showPreviousTrack: true });
        this.lockScreenActive = true;
      } else if (key !== this.lockMetaKey) {
        pl.updateLockScreenMetadata(meta);
      }
      this.lockMetaKey = key;
    } catch {
      // Lock-screen integration is best-effort.
    }
  }

  private qualityFor(row: SongRow | null): PlaybackQualityInfo | null {
    if (!row) return null;
    const slot = this.loaded ? this.mirror[this.nativeCur] : undefined;
    const src = slot ?? resolveSource(row);
    if (!src) return null;
    const key = `${row.id}|${slot ? slot.key : src.variant}`;
    if (key !== this.qualityKey) {
      this.qualityKey = key;
      this.qualityValue = qualityInfo(row, src.kind, src.quality);
    }
    return this.qualityValue;
  }

  private publish(extra?: Partial<PlayerState>): void {
    const row = this.currentRow();
    const live = this.live;
    const durationSec = this.durationSec();
    const slot = this.loaded ? this.mirror[this.nativeCur] : undefined;
    const source = slot ?? (row ? resolveSource(row) : null);
    const seekable = !!source && source.seekMode !== 'none';
    usePlayerStore.setState({
      queue: this.model.items,
      index: this.model.index,
      context: this.context,
      current: row,
      isPlaying: live ? live.audible && live.intent : this.audible && this.loaded && this.intent && !this.ended,
      playIntent: live ? live.intent : this.intent,
      buffering: live ? live.buffering : this.buffering && this.intent,
      ended: this.ended,
      shuffle: this.model.shuffle,
      repeat: this.model.repeat,
      durationSec,
      canSeek: !live && seekable && durationSec > 0,
      autoplayItems: this.autoplay,
      sleepTimer: this.sleep,
      rate: this.rate,
      quality: live ? null : this.qualityFor(row),
      liveStream: live ? live.station : null,
      ...extra,
    });
  }

  private async refreshRows(): Promise<void> {
    const w = desiredWindow(this.model, []);
    if (!w) return;
    const changed = await this.rows.refresh(w.slots.map((s) => s.songId));
    const cur = Q.current(this.model);
    if (cur && changed.some((r) => r.id === cur.songId)) {
      this.publish();
      this.updateLockScreen();
      this.applyVolume();
    }
    // Bounded prune: rows near the current index, the native window (wraps under repeat) and autoplay.
    this.rows.retain(this.model, [...w.slots.map((s) => s.songId), ...this.autoplay.map((a) => a.songId)]);
  }

  // =========================================================================================
  // Autoplay & radio

  private invalidateAutoplay(): void {
    this.autoplayGen++;
    this.autoplay = [];
    this.autoplayFor = null;
    usePlayerStore.setState({ autoplayLoading: false });
  }

  private checkAutoplay(): void {
    if (this.radioFill === this.model || sharedPlayback()?.receiving) return;
    const settings = useSettings.getState();
    const clear = () => {
      if (this.autoplay.length === 0 && this.autoplayFor === null) return;
      this.autoplay = [];
      this.autoplayFor = null;
      this.autoplayGen++;
      usePlayerStore.setState({ autoplayLoading: false });
      this.publish();
      this.reconcileSoon();
    };
    if (!settings.autoplaySimilar || this.model.repeat !== 'off' || this.model.index < 0) return clear();
    if (Q.remainingAfterCurrent(this.model) > 2) return clear();
    const last = this.model.items[this.model.items.length - 1];
    if (this.autoplayFor === last.occurrenceId) return;
    this.autoplayFor = last.occurrenceId;
    const myGen = ++this.autoplayGen;
    usePlayerStore.setState({ autoplayLoading: true });
    void (async () => {
      try {
        const items = await this.buildRadio({ songId: last.songId }, AUTOPLAY_COUNT, Q.songIdSet(this.model));
        if (myGen !== this.autoplayGen) return;
        this.autoplay = Q.makeItems(items.map(it => it.id), this.newId, 'autoplay').map((it, i) => ({
          ...it, source: items[i].source, provenance: items[i].provenance, label: items[i].label, detail: items[i].detail,
        }));
        this.publish();
        this.reconcileSoon();
      } catch {
        // No suggestions: the queue simply ends.
      } finally {
        if (myGen === this.autoplayGen) usePlayerStore.setState({ autoplayLoading: false });
      }
    })();
  }

  /** Survives play-count bumps (patched in place); reloads after real song changes (mixCatalog.ts). */
  private mixCatalog(): Promise<Map<string, MixTrack>> {
    return this.catalog.get();
  }

  /**
   * prior-art b.13: Navidrome similar songs, validated against the local catalog, without duplicates or queued
   * songs, plus local matches (similar artists, genres, era, history). Offline mode restricts candidates to
   * downloads. Start radio (phone, and any car entry that calls startRadio) and autoplay share this builder and
   * the same inputs; they differ only in whether a slow server answer is awaited.
   */
  private async buildRadio(
    seed: RadioSeed,
    limit: number,
    queueIds: ReadonlySet<string>,
    mode: 'interactive' | 'autoplay' = 'autoplay',
  ): Promise<RadioItem[]> {
    const accountId = this.accountId;
    const client = getClientOrNull();
    const settings = useSettings.getState();
    const id = seed.songId ?? seed.albumId ?? seed.artistId;
    const request = client && id && !isOfflineNow()
      ? { client, id, abort: new AbortController() }
      : null;
    let serverResult: Song[] | undefined;
    const serverSongs = request?.client.getSimilarSongs2(request.id, limit, {
      timeoutMs: 15_000,
      signal: request.abort.signal,
    }).catch((): Song[] => []).then((songs) => {
      serverResult = songs;
      return songs;
    });
    const [catalog, history] = await Promise.all([
      this.mixCatalog(),
      settings.personalizedMixes ? loadListenEvents() : [],
    ]);
    if (accountId !== this.accountId) {
      request?.abort.abort();
      return [];
    }
    const seedRow = seed.songId ? this.rows.get(seed.songId) : undefined;
    const seedTrack = (seed.songId ? catalog.get(seed.songId) : undefined) ?? (seedRow ? songRowToMixTrack(seedRow) : undefined);
    const similarArtists = await this.radioSimilarArtists(seed, seedTrack, catalog);
    if (accountId !== this.accountId) {
      request?.abort.abort();
      return [];
    }
    const options = { history, seedTrack, similarArtists };
    // Prefer a server answer that is already available. Interactive radio can otherwise start
    // as soon as local matches are ready, while autoplay can afford to wait for the server.
    if (mode === 'interactive' && request && serverResult === undefined && !isOfflineNow()) {
      const local = radioFromServer(seed, [], catalog, queueIds, limit, undefined, options).items;
      if (local.length) {
        request?.abort.abort();
        return local;
      }
    }
    const server = (await serverSongs) ?? [];
    if (accountId !== this.accountId) return [];
    const offline = isOfflineNow();
    for (const s of offline ? [] : server) {
      const row = songRowFromApi(s);
      if (row && !this.rows.has(row.id)) this.rows.set(row);
    }
    const eligible = offline ? new Map([...catalog].filter(([id]) => !!downloads.localFileFor(id))) : catalog;
    const serverIds = offline ? [] : server.map((s) => s.id);
    if (eligible.size === 0) {
      // Library not synced yet: the server's answer is the only catalog we have (still capped per artist/album).
      const fromServer = catalogMap(server.filter((s) => !!s?.id).map((s) => apiSongToMixTrack(s)));
      return radioFromServer(seed, serverIds, fromServer, queueIds, limit, undefined, options).items;
    }
    return radioFromServer(seed, serverIds, eligible, queueIds, limit, undefined, options).items;
  }

  /** Similar artists of the seed's artist: artist_info cache, refreshed (bounded wait) when stale and online. */
  private async radioSimilarArtists(
    seed: RadioSeed,
    seedTrack: MixTrack | undefined,
    catalog: ReadonlyMap<string, MixTrack>,
  ): Promise<SimilarArtistRef[]> {
    if (!hasDb()) return [];
    let artistId = seed.artistId ?? seedTrack?.artistId;
    if (!artistId && seed.albumId) {
      for (const t of catalog.values()) {
        if (t.albumId === seed.albumId && t.artistId) {
          artistId = t.artistId;
          break;
        }
      }
    }
    if (!artistId) return [];
    return similarArtistsFor(artistId, { online: !isOfflineNow(), waitMs: RADIO_ARTIST_WAIT_MS }).catch(() => []);
  }

  // =========================================================================================
  // Persistence & server queue

  private persistSoon(): void {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.persistNow();
    }, PERSIST_DEBOUNCE_MS);
  }

  private persistNow(): void {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = null;
    const accountId = this.accountId;
    if (!accountId || this.beforeMove) return;
    this.lastPersistAt = Date.now();
    if (this.model.index < 0) {
      kv.removeSync(playbackStorageKey(accountId));
      return;
    }
    kv.setSync(
      playbackStorageKey(accountId),
      serializePlayback({
        ...this.playbackState(),
        accountId,
        changedAt: Math.max(this.changedAt, this.remoteSavedAt),
      }),
    );
  }

  private syncQueueSoon(delayMs = SYNC_DEBOUNCE_MS): void {
    if (!useSettings.getState().syncPlayQueue || !this.accountId) return;
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null;
      void this.syncQueueNow();
    }, delayMs);
  }

  /** savePlayQueueByIndex (duplicates preserved); a bounded window when long GETs would be needed. */
  private syncQueueNow(): Promise<void> {
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = null;
    const accountId = this.accountId;
    const account = getAccount();
    const epoch = dbEpoch();
    const run = () => accountId === this.accountId && account === getAccount() && epoch === dbEpoch() ? this.saveQueueNow() : Promise.resolve();
    this.syncWork = this.syncWork.then(run, run);
    return this.syncWork;
  }

  private async saveQueueNow(): Promise<void> {
    if (!canReportPlayback()) return;
    const client = getClientOrNull();
    const accountId = this.accountId;
    const changedAt = this.changedAt;
    const account = getAccount();
    const epoch = dbEpoch();
    if (!useSettings.getState().syncPlayQueue || !client || isOfflineNow()) return;
    // An empty local install must not erase the remote queue being offered by init().
    if (this.model.index < 0 && !this.clearRemotePending) return;
    let ids = this.model.items.map((it) => it.songId);
    let index = this.model.index;
    if (!client.has('formPost') && ids.length > MAX_GET_QUEUE_IDS) {
      const start = clamp(index - 50, 0, ids.length - MAX_GET_QUEUE_IDS);
      ids = ids.slice(start, start + MAX_GET_QUEUE_IDS);
      index -= start;
    }
    const positionMs = Math.round(this.positionSec * 1000);
    try {
      if (client.has('indexBasedQueue')) await client.savePlayQueueByIndex(ids, index, positionMs, { timeoutMs: 15_000 });
      else await client.savePlayQueue(ids, ids[index], positionMs, { timeoutMs: 15_000 });
      if (accountId !== this.accountId || changedAt !== this.changedAt || account !== getAccount() || epoch !== dbEpoch()) return;
      this.clearRemotePending = false;
      this.remoteSavedAt = Date.now();
      this.persistSoon();
    } catch {
      // Best effort; the next change or pause retries.
    }
  }
}

export const controller = new PlaybackController();
