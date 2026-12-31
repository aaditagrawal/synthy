// DownloadManager: the durable offline queue (prior-art §c.2 adapted to Expo).
//
// - Rows live in SQLite (`downloads`, `download_pins`); this engine mirrors them in memory and keeps a
//   READY index (songId → file URI, coverArt → artwork URI) for synchronous lookups by the player.
// - Media GETs use native background tasks after session-scoped no-redirect verification. Otherwise,
//   guarded Expo fetch stages `<name>.part`. Both validate length/container/sample before READY.
// - Concurrency 3. Transient failures re-queue with 30/60/120 s backoff and hold the drain; sign-in
//   failures stop the drain; missing/forbidden/invalid fail immediately. Constraint stops (network,
//   Wi-Fi-only, offline mode, storage, user pause) never spend the retry budget.
// - Pinned collections (album/playlist/liked) are reconciled after every library sync.
import { File, type DownloadProgress } from 'expo-file-system';
import { AppState, Platform } from 'react-native';
import { create } from 'zustand';

import { isSubsonicError } from '@/api/errors';
import { coverArtUrl, downloadUrl, qualityKey, streamUrl, type StreamQuality } from '@/api/urls';
import { currentAccountId, onAfterOpen, onBeforeClose, subscribe as subscribeTables } from '@/db/database';
import { refreshPlaylist, useSyncStore } from '@/db/sync';
import { invalidate, Mutex } from '@/db/core';
import { getAccount, getClientOrNull, useSession } from '@/state/session';
import { qualityFor, useSettings } from '@/state/settings';

import { isOfflineNow, readNetworkNow, refreshNetwork, useNetwork } from './network';
import {
  addTag,
  ART_SIZE,
  artFileName,
  baseName,
  classifyThrown,
  computeGate,
  DOWNLOAD_CONCURRENCY,
  FAILURE_TEXT,
  fileExtension,
  hasRoomFor,
  MANUAL_PIN,
  MAX_ART_BYTES,
  musicFileName,
  nextWakeAt,
  normalizePinId,
  onFailure,
  parseArtFileName,
  parseMusicFileName,
  parsePinKey,
  parseQualityKey,
  pickNext,
  pinIndex,
  pinKey,
  PROGRESS_INTERVAL_MS,
  ProgressBatcher,
  progressFraction,
  reconcilePin,
  removeTag,
  restoredStatus,
  sniff,
  SNIFF_BYTES,
  summarize,
  unpinPlan,
  validateAudioBody,
  validateImageBody,
  type DownloadGate,
  type DownloadStatus,
  type FailureKind,
  type PinKind,
  type PinPlan,
  type QueueCandidate,
  type SummaryCounts,
} from './policy';
import * as rowsDb from './rows';
import type { DownloadRow, SongFacts } from './rows';
import * as storage from './storage';
import { SafeTransfer } from './safeTransfer';
import { NativeTransfer } from './nativeTransfer';
import { mediaIsVerified, verifyMediaEndpoints } from './mediaVerification';
type DownloadTask = SafeTransfer | NativeTransfer;

export type { DownloadRow } from './rows';

// ---------------------------------------------------------------------------------------------
// Stores

export interface DownloadsState {
  accountId: string | null;
  /** True once the engine loaded the account's rows (lookups before that return null). */
  initialized: boolean;
  /** Every download row by song id (immutable objects; a row object changes only when it changes). */
  entries: Readonly<Record<string, DownloadRow>>;
  /** Pinned collections by `pinKey()`. */
  pins: Readonly<Record<string, true>>;
  /** Bumped whenever saved artwork is added or removed (lets `useLocalArt` re-render). */
  artVersion: number;
}

export const useDownloadsStore = create<DownloadsState>()(() => ({
  accountId: null,
  initialized: false,
  entries: {},
  pins: {},
  artVersion: 0,
}));

/** Transfer progress 0..1 by song id, written at most every 250 ms for all songs together. */
export const useDownloadProgress = create<{ progress: Readonly<Record<string, number>> }>()(() => ({ progress: {} }));

export interface DownloadSummary extends SummaryCounts {
  /** Time of the last engine observation, used for render-pure retry labels. */
  observedAt: number;
  gate: DownloadGate;
  /** False on web: expo-file-system has no web implementation. */
  supported: boolean;
  /** When the drain resumes after a transient failure (epoch ms), or null. */
  retryAt: number | null;
}

export const useDownloadSummary = create<DownloadSummary>()(() => ({
  observedAt: Date.now(),
  readyCount: 0,
  readyBytes: 0,
  activeCount: 0,
  queuedCount: 0,
  failedCount: 0,
  gate: 'ok',
  supported: storage.downloadsSupported,
  retryAt: null,
}));

// ---------------------------------------------------------------------------------------------
// Engine

type StopReason = 'cancel' | 'remove' | 'pause' | 'gate' | 'shutdown';

interface Job {
  songId: string;
  stop: StopReason | null;
  task: DownloadTask | null;
  partFile: File | null;
  finalFile: File | null;
  facts: SongFacts | null;
  quality: StreamQuality;
  /** First Content-Length the native side reported (0 when unknown / chunked). */
  announced: number;
  sizeHint: number | null;
  /** Retry an original download through `stream?format=raw` (the server disabled `/download`). */
  viaStream: boolean;
  abort: () => void;
  stopped: Promise<void>;
  pauseTimer: ReturnType<typeof setTimeout> | null;
}

type Outcome =
  | { kind: 'done'; file: File; bytes: number }
  | { kind: 'paused' }
  | { kind: 'stopped' }
  | { kind: 'failed'; failure: FailureKind };

type RaceResult = { type: 'file'; file: File } | { type: 'paused' } | { type: 'stopped' } | { type: 'error'; error: unknown };

class TransferFailure extends Error {
  constructor(readonly failure: FailureKind) {
    super(FAILURE_TEXT[failure]);
    this.name = 'TransferFailure';
  }
}

const PAUSE_TIMEOUT_MS = 10_000;
const ART_TIMEOUT_MS = 30_000;
const TICK_MS = 30_000;
/** The deep check of READY files starts this long after init resolves, with this many workers. */
const VERIFY_DELAY_MS = 5_000;
const VERIFY_CONCURRENCY = 2;
const LIKED_KEY = pinKey('liked', 'all');

function failureFromApiError(e: unknown): FailureKind {
  if (!isSubsonicError(e)) return 'transient';
  switch (e.kind) {
    case 'auth':
      return 'signIn';
    case 'forbidden':
      return 'forbidden';
    case 'notFound':
      return 'missing';
    case 'network':
    case 'offline':
    case 'server':
      return 'transient';
    default:
      return 'invalid';
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => {
      onTimeout();
      reject(new Error('Timed out'));
    }, ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

function releaseTask(task: DownloadTask | null): void {
  if (!task) return;
  try {
    task.release();
  } catch {
    // Already released.
  }
}

function downloadQuality(): StreamQuality {
  // iOS AVPlayer cannot decode Ogg Opus: Opus presets fall back to MP3 there.
  return qualityFor(useSettings.getState().downloadQuality, { opusSupported: Platform.OS !== 'ios' });
}

class DownloadEngine {
  private accountId: string | null = null;
  private initFor: string | null = null;
  private initPromise: Promise<void> | null = null;
  private initDone = false;
  /** Bumped on shutdown/account switch; async continuations from an older generation bail out. */
  private gen = 0;

  private rows = new Map<string, DownloadRow>();
  private seq = new Map<string, number>();
  private seqHead = 0;
  private seqTail = 0;
  private pins = new Set<string>();
  private readyFiles = new Map<string, string>();
  private artFiles = new Map<string, string>();
  private artInflight = new Map<string, Promise<string | null>>();
  private artTasks = new Map<string, DownloadTask>();
  private artWrites = new Mutex();
  private artEpoch = 0;
  private artClearing = false;
  private artReplacing = new Set<string>();
  private artRefreshSerial = 0;
  private artVersion = 0;

  private jobs = new Map<string, Job>();
  private suspended = new Map<string, Job>();
  private paused = false;
  private gate: DownloadGate = 'ok';
  private holdUntil: number | null = null;
  /** The account object whose credentials the server rejected; cleared when the session changes. */
  private authBlocked: object | null = null;

  private batcher = new ProgressBatcher();
  private progressTimer: ReturnType<typeof setTimeout> | null = null;
  private wakeTimer: ReturnType<typeof setTimeout> | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private reconcileTimer: ReturnType<typeof setTimeout> | null = null;
  private gcTimer: ReturnType<typeof setTimeout> | null = null;
  private publishScheduled = false;
  private pumpScheduled = false;
  private listening = false;
  private ops: Promise<unknown> = Promise.resolve();
  /** READY songs that passed only the boot size check, awaiting the deep check. */
  private unverified: string[] = [];
  /** Adopted orphan files not yet deep-checked: one that fails is dropped, not kept as a failed row. */
  private adoptedUnverified = new Set<string>();
  /** `uri|bytes` of files that passed the deep check this process (re-opening an account skips them). */
  private verifiedFiles = new Set<string>();
  private verifyTimer: ReturnType<typeof setTimeout> | null = null;
  private verifyGen = -1;

  // ------------------------------------------------------------------ lifecycle

  init(): Promise<void> {
    if (!storage.downloadsSupported) return Promise.resolve();
    const accountId = currentAccountId();
    if (!accountId) {
      if (this.accountId || this.initFor) this.shutdown();
      return Promise.resolve();
    }
    if (this.initFor === accountId && this.initPromise) return this.initPromise;
    if (this.accountId !== null || this.initFor !== null) this.shutdown();
    this.initFor = accountId;
    const gen = this.gen;
    const p = this.load(accountId).catch((e: unknown) => {
      if (this.initFor === accountId && this.gen === gen) {
        this.initFor = null;
        this.initPromise = null;
      }
      throw e;
    });
    this.initPromise = p;
    return p;
  }

  private async load(accountId: string): Promise<void> {
    const gen = this.gen;
    storage.ensureDirs(accountId);
    const [loaded, pins, paused] = await Promise.all([
      rowsDb.loadRows(accountId),
      rowsDb.loadPins(accountId),
      rowsDb.loadPausedFlag(accountId),
    ]);
    if (gen !== this.gen) return;

    // No partial resume across restarts. One listing of the music folder removes leftover `.part`
    // files and proves READY files exist; their sizes must match the recorded byte counts. Every file
    // was fully validated before it was moved into place, so the deep container check runs after init
    // (verifyReadyFiles) instead of holding the splash screen and Android Auto.
    storage.removeArtPartFiles(accountId);
    const musicFiles = storage.scanMusicFiles(accountId);
    const now = Date.now();
    const changed: DownloadRow[] = [];
    const keepNames = new Set<string>();
    this.rows = new Map();
    this.seq = new Map();
    this.seqHead = 0;
    this.seqTail = 0;
    this.readyFiles = new Map();
    this.unverified = [];
    this.adoptedUnverified = new Set();
    for (const original of loaded) {
      let r = original;
      const restored = restoredStatus(r.status);
      if (restored !== r.status) r = { ...r, status: restored, bytes: 0, updatedAt: now };
      if (r.status === 'ready') {
        const name = r.fileUri ? baseName(r.fileUri) : '';
        const file = musicFiles.get(name);
        const size = file ? storage.fileSize(file) : 0;
        if (file && r.fileUri && size > 0 && (r.bytes <= 0 || size === r.bytes)) {
          keepNames.add(name);
          this.readyFiles.set(r.songId, storage.resolveUri(accountId, r.fileUri));
          this.unverified.push(r.songId);
        } else {
          // A size mismatch is a damaged file: the orphan pass below deletes it.
          r = { ...r, status: 'failed', error: file ? 'invalid' : 'fileMissing', fileUri: null, bytes: 0, updatedAt: now };
        }
      }
      if (r !== original) changed.push(r);
      this.rows.set(r.songId, r);
      this.seq.set(r.songId, ++this.seqTail);
    }
    changed.push(...this.adoptOrphans(accountId, musicFiles, keepNames, now));
    this.artFiles = storage.scanArt(accountId);
    this.artVersion++;
    this.pins = new Set(pins.map((p) => pinKey(p.kind, p.refId)));
    this.paused = paused;
    this.accountId = accountId;
    this.initDone = true;
    if (changed.length > 0) void this.persist(changed);

    this.attachListeners();
    this.publish();
    this.onConditionsChanged();
    this.scheduleReconcile(3_000);
    this.scheduleGc(20_000);
    this.scheduleVerify(VERIFY_DELAY_MS);
  }

  /**
   * Files with no download row (the database was recreated, or the app died between saving a file and
   * recording it) are adopted as READY: the file stem is the song id, encoded reversibly, and the
   * file was validated before it was moved into place. The deep check follows in verifyReadyFiles,
   * which drops an adopted file that fails it. Files that belong to an unfinished row are deleted so
   * the row downloads cleanly.
   */
  private adoptOrphans(accountId: string, files: Map<string, File>, keep: ReadonlySet<string>, now: number): DownloadRow[] {
    const adopted: DownloadRow[] = [];
    for (const [name, file] of files) {
      if (keep.has(name)) continue;
      const parsed = parseMusicFileName(name);
      if (!parsed || this.rows.has(parsed.songId)) {
        storage.deleteQuietly(file);
        continue;
      }
      const bytes = storage.fileSize(file);
      if (bytes <= 0) {
        storage.deleteQuietly(file);
        continue;
      }
      const row: DownloadRow = {
        ...this.newRow(parsed.songId, '', [MANUAL_PIN], now),
        status: 'ready',
        fileUri: storage.musicRelPath(name),
        bytes,
        totalBytes: bytes,
      };
      this.rows.set(row.songId, row);
      this.seq.set(row.songId, ++this.seqTail);
      this.readyFiles.set(row.songId, file.uri);
      this.unverified.push(row.songId);
      this.adoptedUnverified.add(row.songId);
      adopted.push(row);
    }
    return adopted;
  }

  private scheduleVerify(delayMs: number): void {
    if (this.verifyTimer) clearTimeout(this.verifyTimer);
    this.verifyTimer = setTimeout(() => {
      this.verifyTimer = null;
      void this.verifyReadyFiles().catch(() => undefined);
    }, delayMs);
  }

  /**
   * The deep container check for READY files that passed only the boot size check, run after init
   * with a small worker pool. A corrupt file is handled as boot used to: the row fails as `invalid`
   * (or `fileMissing`) and the file is deleted; an adopted orphan that fails is dropped entirely.
   */
  private async verifyReadyFiles(): Promise<void> {
    const accountId = this.accountId;
    const gen = this.gen;
    if (!accountId || this.verifyGen === gen) return;
    this.verifyGen = gen;
    const queue = this.unverified;
    this.unverified = [];
    let next = 0;
    const worker = async () => {
      while (next < queue.length && gen === this.gen) {
        const songId = queue[next++];
        await this.verifyOne(accountId, songId).catch(() => true);
      }
    };
    await Promise.all(Array.from({ length: VERIFY_CONCURRENCY }, worker));
  }

  /**
   * Deep-checks one READY file now, even one that already passed. Resolves false when the file was found
   * corrupt or missing (the row is then failed, or dropped for an adopted orphan), true when it is valid
   * or there is nothing to check.
   */
  async verifyLocalFile(songId: string): Promise<boolean> {
    const accountId = this.accountId;
    if (!accountId) return true;
    return this.verifyOne(accountId, songId, true);
  }

  /** `force` re-reads a file even if it already passed this process (it may have been damaged since). */
  private async verifyOne(accountId: string, songId: string, force = false): Promise<boolean> {
    const gen = this.gen;
    const row = this.rows.get(songId);
    if (!row || row.status !== 'ready' || !row.fileUri) return true;
    const uri = storage.resolveUri(accountId, row.fileUri);
    const key = `${uri}|${row.bytes}`;
    if (!force && this.verifiedFiles.has(key)) return true;
    const file = new File(uri);
    let valid: boolean;
    try {
      valid = await storage.validateAudioFile(file);
    } catch {
      // Unreadable now but present: leave it for the next check rather than delete a saved song.
      if (file.exists) return true;
      valid = false;
    }
    const sameFile = (r: DownloadRow | undefined) =>
      r?.status === 'ready' && r.fileUri === row.fileUri && r.bytes === row.bytes;
    if (gen !== this.gen || this.accountId !== accountId || !sameFile(this.rows.get(songId))) return true;
    if (valid) {
      this.verifiedFiles.add(key);
      this.adoptedUnverified.delete(songId);
      return true;
    }
    this.verifiedFiles.delete(key);
    if (this.adoptedUnverified.delete(songId)) {
      await this.serial(async () => {
        if (this.accountId === accountId && sameFile(this.rows.get(songId))) await this.removeRows(accountId, [songId]);
      });
      return false;
    }
    this.patch(songId, { status: 'failed', error: file.exists ? 'invalid' : 'fileMissing', fileUri: null, bytes: 0 });
    storage.deleteQuietly(file);
    return false;
  }

  /** Stops every transfer and forgets the account (sign-out, account switch, database close). */
  shutdown(): void {
    this.gen++;
    this.artEpoch++;
    for (const task of this.artTasks.values()) task.cancel();
    this.artTasks.clear();
    this.artClearing = false;
    this.artReplacing.clear();
    for (const job of [...this.jobs.values(), ...this.suspended.values()]) this.stopJob(job, 'shutdown');
    this.jobs.clear();
    this.suspended.clear();
    for (const t of [this.progressTimer, this.wakeTimer, this.reconcileTimer, this.gcTimer, this.verifyTimer]) if (t) clearTimeout(t);
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.progressTimer = this.wakeTimer = this.reconcileTimer = this.gcTimer = this.verifyTimer = null;
    this.unverified = [];
    this.adoptedUnverified = new Set();
    this.tickTimer = null;
    this.accountId = null;
    this.initFor = null;
    this.initPromise = null;
    this.initDone = false;
    this.rows = new Map();
    this.seq = new Map();
    this.pins = new Set();
    this.readyFiles = new Map();
    this.artFiles = new Map();
    this.artInflight = new Map();
    this.batcher = new ProgressBatcher();
    this.paused = false;
    this.holdUntil = null;
    this.authBlocked = null;
    this.gate = 'ok';
    this.ops = Promise.resolve();
    useDownloadProgress.setState({ progress: {} });
    this.publish();
  }

  private attachListeners(): void {
    if (this.listening) return;
    this.listening = true;
    useNetwork.subscribe(() => this.onConditionsChanged());
    useSettings.subscribe((s, prev) => {
      if (s.downloadOverCellular !== prev.downloadOverCellular || s.offlineMode !== prev.offlineMode) {
        this.onConditionsChanged();
      }
      if (s.autoDownloadLiked !== prev.autoDownloadLiked) this.onAutoLikedChanged(s.autoDownloadLiked);
    });
    useSession.subscribe((s, prev) => {
      if (s.account === prev.account) return;
      if (!s.account || (this.accountId && s.account.id !== this.accountId) || (this.initFor && s.account.id !== this.initFor)) {
        this.shutdown();
        return;
      }
      // New credentials (re-login or token update) lift a sign-in stop.
      if (this.authBlocked && s.account !== this.authBlocked) {
        this.authBlocked = null;
        this.onConditionsChanged();
      }
    });
    useSyncStore.subscribe((s, prev) => {
      if (prev.running && !s.running && s.phase !== 'error') this.scheduleReconcile(500);
    });
    // Likes, playlist edits and album refreshes change pinned collections between full syncs.
    subscribeTables(['songs', 'starred', 'playlist_entries'], () => {
      if (!useSyncStore.getState().running) this.scheduleReconcile(2_000);
    });
    AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      refreshNetwork();
      this.onConditionsChanged();
    });
  }

  // ------------------------------------------------------------------ public API

  localFileFor(songId: string): string | null {
    return this.readyFiles.get(songId) ?? null;
  }

  localArtFor(coverArtId: string | null | undefined): string | null {
    return coverArtId ? (this.artFiles.get(coverArtId) ?? null) : null;
  }

  isAvailableOffline(songId: string): boolean {
    return this.readyFiles.has(songId);
  }

  statusOf(songId: string): DownloadStatus | null {
    return this.rows.get(songId)?.status ?? null;
  }

  isPinned(kind: PinKind, id: string): boolean {
    return this.pins.has(pinKey(kind, id));
  }

  /** READY song ids in enqueue order. */
  readySongIds(): string[] {
    const out: string[] = [];
    for (const [id, r] of this.rows) if (r.status === 'ready') out.push(id);
    return out;
  }

  downloadSongs(songIds: readonly string[], pin?: { kind: PinKind; id: string }): Promise<void> {
    return this.serial(async () => {
      const accountId = await this.requireAccount();
      const key = pin ? pinKey(pin.kind, pin.id) : MANUAL_PIN;
      if (pin) await this.addPin(accountId, pin.kind, normalizePinId(pin.kind, pin.id));
      if (this.accountId !== accountId) throw new rowsDb.StaleAccountError();
      const now = Date.now();
      const quality = qualityKey(downloadQuality());
      const changed: DownloadRow[] = [];
      for (const id of new Set(songIds)) {
        if (!id) continue;
        const existing = this.rows.get(id);
        if (!existing) {
          const row = this.newRow(id, quality, [key], now);
          this.rows.set(id, row);
          this.seq.set(id, ++this.seqTail);
          changed.push(row);
          continue;
        }
        let next = existing.pinnedBy.includes(key) ? existing : { ...existing, pinnedBy: addTag(existing.pinnedBy, key) };
        if (next.status === 'failed' || next.status === 'cancelled') {
          next = { ...next, status: 'queued', attempts: 0, retryAt: null, error: null, bytes: 0 };
        }
        if (next !== existing) {
          next = { ...next, updatedAt: now };
          this.rows.set(id, next);
          changed.push(next);
        }
      }
      this.schedulePublish();
      await this.persist(changed);
      this.schedulePump();
    });
  }

  pin(kind: PinKind, id: string): Promise<void> {
    return this.serial(async () => {
      const accountId = await this.requireAccount();
      const refId = normalizePinId(kind, id);
      const key = pinKey(kind, refId);
      await this.addPin(accountId, kind, refId);
      // "Download liked songs" is one switch whether set in Settings or on the Liked screen.
      if (kind === 'liked' && !useSettings.getState().autoDownloadLiked) useSettings.getState().set('autoDownloadLiked', true);
      if (kind === 'playlist' && !isOfflineNow()) {
        // Pin the playlist as the server has it now; a failed refresh falls back to cached entries.
        await refreshPlaylist(refId).catch(() => undefined);
      }
      const members = await rowsDb.collectionSongIds(accountId, kind, refId);
      if (this.accountId !== accountId) return;
      const plan = reconcilePin(key, members, this.rows, { removeStale: false, requeueInactive: true });
      await this.applyPlan(accountId, key, plan, { keepPending: true });
      void this.ensureCollectionArt(accountId, kind, refId);
      this.schedulePump();
    });
  }

  unpin(kind: PinKind, id: string, removeFiles: boolean): Promise<void> {
    return this.serial(async () => {
      const accountId = await this.requireAccount();
      const refId = normalizePinId(kind, id);
      const key = pinKey(kind, refId);
      await rowsDb.deletePin(accountId, kind, refId);
      this.pins.delete(key);
      // Unfinished songs kept alive only by this pin are dropped even when files are kept.
      await this.applyPlan(accountId, key, unpinPlan(key, this.rows, removeFiles), { keepPending: false });
      if (kind === 'liked' && useSettings.getState().autoDownloadLiked) {
        useSettings.getState().set('autoDownloadLiked', false);
      }
      this.schedulePublish();
      this.schedulePump();
    });
  }

  cancel(songId: string): void {
    const row = this.rows.get(songId);
    if (!row || row.status === 'ready' || row.status === 'cancelled') return;
    const job = this.jobs.get(songId) ?? this.suspended.get(songId);
    if (job) this.stopJob(job, 'cancel');
    this.jobs.delete(songId);
    this.suspended.delete(songId);
    this.clearProgress(songId);
    this.patch(songId, { status: 'cancelled', retryAt: null, bytes: 0 });
    this.schedulePump();
  }

  retry(songId: string): void {
    const row = this.rows.get(songId);
    if (!row) return;
    const delayed = row.status === 'queued' && row.retryAt !== null;
    if (row.status !== 'failed' && row.status !== 'cancelled' && !delayed) return;
    // An explicit retry replaces any delayed chain and goes to the front of the queue.
    this.seq.set(songId, --this.seqHead);
    this.holdUntil = null;
    this.authBlocked = null;
    this.patch(songId, { status: 'queued', attempts: 0, retryAt: null, error: null, bytes: 0 });
    this.onConditionsChanged();
  }

  /** Retries every failed row (e.g. after signing in again). */
  retryAll(): void {
    for (const [id, r] of this.rows) if (r.status === 'failed') this.retry(id);
  }

  remove(songIds: readonly string[]): Promise<void> {
    return this.serial(async () => {
      const accountId = await this.requireAccount();
      const ids = [...new Set(songIds)].filter((id) => this.rows.has(id));
      if (ids.length === 0) return;
      // Removing a song from a pinned album/playlist ends that pin (the rest stays saved), so the
      // next library sync does not bring the removed song back.
      const brokenPins = new Set<string>();
      for (const id of ids) {
        for (const key of this.rows.get(id)?.pinnedBy ?? []) {
          const p = parsePinKey(key);
          if (p && this.pins.has(key)) brokenPins.add(key);
        }
      }
      await this.removeRows(accountId, ids);
      for (const key of brokenPins) {
        if (this.accountId !== accountId) return;
        const p = parsePinKey(key);
        if (!p) continue;
        await rowsDb.deletePin(accountId, p.kind, p.id);
        this.pins.delete(key);
        if (p.kind === 'liked' && useSettings.getState().autoDownloadLiked) useSettings.getState().set('autoDownloadLiked', false);
        await this.applyPlan(accountId, key, unpinPlan(key, this.rows, false), { keepPending: true });
      }
      this.schedulePublish();
      this.schedulePump();
    });
  }

  removeAll(): Promise<void> {
    return this.serial(async () => {
      const accountId = await this.requireAccount();
      for (const job of [...this.jobs.values(), ...this.suspended.values()]) this.stopJob(job, 'remove');
      this.jobs.clear();
      this.suspended.clear();
      this.rows = new Map();
      this.seq = new Map();
      this.pins = new Set();
      this.readyFiles = new Map();
      this.artFiles = new Map();
      this.holdUntil = null;
      this.authBlocked = null;
      this.batcher = new ProgressBatcher();
      useDownloadProgress.setState({ progress: {} });
      // Otherwise the liked pin would come straight back and download everything again.
      if (useSettings.getState().autoDownloadLiked) useSettings.getState().set('autoDownloadLiked', false);
      this.publish();
      storage.removeAccountFiles(accountId);
      storage.ensureDirs(accountId);
      await rowsDb.deleteAllRowsAndPins(accountId);
    });
  }

  pauseAll(): void {
    if (!this.accountId || this.paused) return;
    this.paused = true;
    void rowsDb.savePausedFlag(this.accountId, true).catch(() => undefined);
    this.onConditionsChanged();
  }

  resumeAll(): void {
    if (!this.accountId) return;
    const wasPaused = this.paused;
    this.paused = false;
    this.holdUntil = null;
    this.authBlocked = null;
    if (wasPaused) void rowsDb.savePausedFlag(this.accountId, false).catch(() => undefined);
    for (const [id, r] of this.rows) if (r.status === 'paused') this.patch(id, { status: 'queued' });
    this.onConditionsChanged();
  }

  /** Brings pinned collections in line with the library (called after a sync; safe to call anytime). */
  reconcilePins(): Promise<void> {
    return this.serial(async () => {
      const accountId = this.accountId;
      if (!accountId) return;
      if (useSettings.getState().autoDownloadLiked && !this.pins.has(LIKED_KEY)) {
        await this.addPin(accountId, 'liked', normalizePinId('liked', 'all'));
      }
      // One pass over the rows for the whole reconciliation. A pin's plan only changes rows tagged with
      // that pin (plus the manual tag), so the other pins' lists stay valid; stale ids are skipped.
      let indexed = this.rows;
      let index = pinIndex(indexed);
      for (const key of [...this.pins]) {
        const p = parsePinKey(key);
        if (!p || this.accountId !== accountId) continue;
        if (!(await rowsDb.collectionExists(accountId, p.kind, p.id))) continue;
        const members = await rowsDb.collectionSongIds(accountId, p.kind, p.id);
        if (this.accountId !== accountId || !this.pins.has(key)) continue;
        if (this.rows !== indexed) index = pinIndex((indexed = this.rows));
        const plan = reconcilePin(key, members, this.rows, { removeStale: true, requeueInactive: false }, index.get(key) ?? []);
        await this.applyPlan(accountId, key, plan, { keepPending: true });
      }
      this.schedulePump();
    });
  }

  // ------------------------------------------------------------------ internals: rows

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.ops.then(fn, fn);
    this.ops = run.catch(() => undefined);
    return run;
  }

  private async requireAccount(): Promise<string> {
    if (!storage.downloadsSupported) throw new Error('Downloads are available in the mobile app.');
    if (!this.accountId) await this.init();
    if (!this.accountId) throw new Error('Sign in to download music.');
    return this.accountId;
  }

  private newRow(songId: string, quality: string, pinnedBy: string[], now: number): DownloadRow {
    return {
      songId,
      status: 'queued',
      qualityKey: quality,
      fileUri: null,
      artUri: null,
      bytes: 0,
      totalBytes: null,
      error: null,
      attempts: 0,
      retryAt: null,
      createdAt: now,
      updatedAt: now,
      pinnedBy,
    };
  }

  private async addPin(accountId: string, kind: PinKind, refId: string): Promise<void> {
    const key = pinKey(kind, refId);
    if (this.pins.has(key)) return;
    await rowsDb.insertPin(accountId, kind, refId, Date.now());
    this.pins.add(key);
    this.schedulePublish();
  }

  private persist(rows: readonly DownloadRow[]): Promise<void> {
    const accountId = this.accountId;
    if (!accountId || rows.length === 0) return Promise.resolve();
    return rowsDb.saveRows(accountId, rows).catch(() => undefined);
  }

  /** Applies a change to one row in memory (synchronously) and persists it. */
  private patch(songId: string, changes: Partial<DownloadRow>): DownloadRow | null {
    const r = this.rows.get(songId);
    if (!r) return null;
    const next: DownloadRow = { ...r, ...changes, updatedAt: Date.now() };
    this.rows.set(songId, next);
    if (next.status === 'ready' && next.fileUri && this.accountId) {
      this.readyFiles.set(songId, storage.resolveUri(this.accountId, next.fileUri));
    } else {
      this.readyFiles.delete(songId);
    }
    this.schedulePublish();
    const saved = this.persist([next]);
    if (r.artUri !== next.artUri) void saved.then(() => invalidate('artwork_cache'));
    return next;
  }

  private async applyPlan(accountId: string, key: string, plan: PinPlan, opts: { keepPending: boolean }): Promise<void> {
    if (this.accountId !== accountId) throw new rowsDb.StaleAccountError();
    const now = Date.now();
    const quality = qualityKey(downloadQuality());
    const changed = new Map<string, DownloadRow>();
    const toRemove: string[] = [];
    const update = (id: string, fn: (r: DownloadRow) => DownloadRow) => {
      const r = this.rows.get(id);
      if (!r) return;
      const next = { ...fn(r), updatedAt: now };
      this.rows.set(id, next);
      changed.set(id, next);
    };
    for (const id of plan.enqueue) {
      if (this.rows.has(id)) continue;
      const row = this.newRow(id, quality, [key], now);
      this.rows.set(id, row);
      this.seq.set(id, ++this.seqTail);
      changed.set(id, row);
    }
    for (const id of plan.tag) update(id, (r) => ({ ...r, pinnedBy: addTag(r.pinnedBy, key) }));
    for (const id of plan.requeue) {
      update(id, (r) => ({ ...r, status: 'queued', attempts: 0, retryAt: null, error: null, bytes: 0, qualityKey: quality }));
    }
    for (const id of plan.untag) update(id, (r) => ({ ...r, pinnedBy: removeTag(r.pinnedBy, key) }));
    for (const id of plan.keepAsManual) {
      const r = this.rows.get(id);
      if (!r) continue;
      if (r.status === 'ready' || opts.keepPending) update(id, (x) => ({ ...x, pinnedBy: addTag(x.pinnedBy, MANUAL_PIN) }));
      else toRemove.push(id);
    }
    toRemove.push(...plan.remove);
    for (const id of toRemove) changed.delete(id);
    // An unchanged collection (the usual case after a sync) publishes nothing; removeRows publishes its own.
    if (changed.size > 0) this.schedulePublish();
    await this.persist([...changed.values()]);
    if (toRemove.length > 0 && this.accountId === accountId) await this.removeRows(accountId, toRemove);
  }

  /** Stops transfers and deletes rows, files and artwork no other row uses. */
  private async removeRows(accountId: string, ids: readonly string[]): Promise<void> {
    if (this.accountId !== accountId) throw new rowsDb.StaleAccountError();
    const removed: DownloadRow[] = [];
    for (const id of ids) {
      const row = this.rows.get(id);
      if (!row) continue;
      const job = this.jobs.get(id) ?? this.suspended.get(id);
      if (job) this.stopJob(job, 'remove');
      this.jobs.delete(id);
      this.suspended.delete(id);
      if (row.fileUri) storage.deleteQuietly(storage.resolveUri(accountId, row.fileUri));
      this.readyFiles.delete(id);
      this.rows.delete(id);
      this.seq.delete(id);
      this.clearProgress(id);
      removed.push(row);
    }
    if (removed.length === 0) return;
    const artInUse = new Set<string>();
    for (const r of this.rows.values()) if (r.artUri) artInUse.add(r.artUri);
    for (const r of removed) {
      if (!r.artUri || artInUse.has(r.artUri)) continue;
      const coverId = parseArtFileName(baseName(r.artUri));
      if (coverId && this.artInflight.has(coverId)) continue;
      storage.deleteQuietly(storage.resolveUri(accountId, r.artUri));
      if (coverId) this.artFiles.delete(coverId);
      this.artChanged();
    }
    this.schedulePublish();
    await rowsDb.deleteRows(accountId, removed.map((r) => r.songId)).catch(() => undefined);
    this.scheduleGc(10_000);
  }

  // ------------------------------------------------------------------ internals: gate + drain

  private computeGateNow(): DownloadGate {
    const net = useNetwork.getState();
    const st = useSettings.getState();
    const authBlocked = this.authBlocked !== null && getAccount() === this.authBlocked;
    if (this.authBlocked && !authBlocked) this.authBlocked = null;
    return computeGate({
      online: net.online,
      metered: net.metered,
      downloadOverCellular: st.downloadOverCellular,
      offlineMode: st.offlineMode,
      paused: this.paused,
      availableBytes: storage.availableBytes(),
      authBlocked,
    });
  }

  /** Re-evaluates the gate; a closed gate suspends running transfers without spending retries. */
  private applyGate(): DownloadGate {
    const prev = this.gate;
    const next = this.computeGateNow();
    this.gate = next;
    if (next !== 'ok') {
      for (const job of [...this.jobs.values()]) this.suspend(job, next === 'paused' ? 'pause' : 'gate');
    }
    if (prev !== next) this.schedulePublish();
    return next;
  }

  private onConditionsChanged(): void {
    if (!this.accountId) return;
    if (this.applyGate() === 'ok') this.schedulePump();
    else this.armTick();
  }

  private schedulePump(): void {
    if (this.pumpScheduled) return;
    this.pumpScheduled = true;
    setTimeout(() => {
      this.pumpScheduled = false;
      this.pump();
    }, 0);
  }

  private candidates(): QueueCandidate[] {
    const out: QueueCandidate[] = [];
    for (const [id, r] of this.rows) {
      if (r.status !== 'queued') continue;
      out.push({ songId: id, status: r.status, retryAt: r.retryAt, order: this.seq.get(id) ?? 0 });
    }
    return out;
  }

  private pump(): void {
    if (!this.accountId || !this.initDone) return;
    if (this.applyGate() !== 'ok') {
      this.armTick();
      return;
    }
    const account = getAccount();
    if (!account || account.id !== this.accountId) return;
    const now = Date.now();
    const candidates = this.candidates();
    if (this.holdUntil !== null && this.holdUntil > now) {
      this.armWake(nextWakeAt(candidates, now, this.holdUntil));
      this.armTick();
      return;
    }
    if (this.holdUntil !== null) {
      this.holdUntil = null;
      this.schedulePublish();
    }
    const slots = DOWNLOAD_CONCURRENCY - this.jobs.size;
    for (const id of pickNext(candidates, new Set(this.jobs.keys()), now, slots)) this.start(id);
    this.armWake(nextWakeAt(this.candidates(), now, null));
    this.armTick();
  }

  private armWake(at: number | null): void {
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
    this.wakeTimer = null;
    if (at === null) return;
    this.wakeTimer = setTimeout(
      () => {
        this.wakeTimer = null;
        this.schedulePump();
      },
      Math.max(0, at - Date.now()) + 50,
    );
  }

  /** While work is pending, re-check storage and the queue periodically (free space is not observable). */
  private armTick(): void {
    let pending = this.jobs.size > 0;
    if (!pending) {
      for (const r of this.rows.values()) {
        if (r.status === 'queued') {
          pending = true;
          break;
        }
      }
    }
    if (pending && !this.tickTimer) {
      this.tickTimer = setInterval(() => this.onConditionsChanged(), TICK_MS);
    } else if (!pending && this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  // ------------------------------------------------------------------ internals: transfers

  private newJob(songId: string): Job {
    const job: Job = {
      songId,
      stop: null,
      task: null,
      partFile: null,
      finalFile: null,
      facts: null,
      quality: { kind: 'original' },
      announced: 0,
      sizeHint: null,
      viaStream: false,
      abort: () => undefined,
      stopped: Promise.resolve(),
      pauseTimer: null,
    };
    this.resetStop(job);
    return job;
  }

  private resetStop(job: Job): void {
    job.stopped = new Promise<void>((resolve) => {
      job.abort = resolve;
    });
  }

  private start(songId: string): void {
    if (this.jobs.has(songId) || !this.rows.has(songId)) return;
    const job = this.suspended.get(songId) ?? this.newJob(songId);
    this.suspended.delete(songId);
    if (job.pauseTimer) clearTimeout(job.pauseTimer);
    job.pauseTimer = null;
    job.stop = null;
    this.resetStop(job);
    this.jobs.set(songId, job);
    this.patch(songId, { status: 'downloading', error: null, retryAt: null });
    const gen = this.gen;
    const accountId = this.accountId as string;
    void this.transfer(job, accountId)
      .catch((e: unknown): Outcome => job.stop ? { kind: 'stopped' } : ({
        kind: 'failed', failure: e instanceof TransferFailure ? e.failure : classifyThrownFailure(e),
      }))
      .then((outcome) => (gen === this.gen ? this.finish(job, outcome, accountId) : undefined))
      .catch(() => undefined);
  }

  /** Requests a pause that keeps the partial file for an in-session resume. */
  private suspend(job: Job, reason: 'pause' | 'gate'): void {
    if (job.stop) return;
    job.stop = reason;
    const task = job.task;
    if (!task || task.state !== 'active') {
      job.abort();
      return;
    }
    try {
      task.pause();
    } catch {
      task.cancel();
      job.abort();
      return;
    }
    // If the native side never confirms the pause, give up on resuming and restart later.
    job.pauseTimer = setTimeout(() => {
      job.pauseTimer = null;
      if (task.state === 'active') task.cancel();
      job.abort();
    }, PAUSE_TIMEOUT_MS);
  }

  private stopJob(job: Job, reason: StopReason): void {
    job.stop = reason;
    if (job.pauseTimer) clearTimeout(job.pauseTimer);
    job.pauseTimer = null;
    try {
      job.task?.cancel();
    } catch {
      // Task already finished.
    }
    job.abort();
    if (job.partFile) storage.deleteQuietly(job.partFile);
    if (reason !== 'pause' && reason !== 'gate') {
      releaseTask(job.task);
      job.task = null;
    }
  }

  private race(job: Job, p: Promise<File | null>): Promise<RaceResult> {
    return Promise.race<RaceResult>([
      p.then(
        (file): RaceResult => (file ? { type: 'file', file } : { type: 'paused' }),
        (error: unknown): RaceResult => ({ type: 'error', error }),
      ),
      job.stopped.then((): RaceResult => ({ type: 'stopped' })),
    ]);
  }

  private async resolveFacts(accountId: string, songId: string): Promise<SongFacts> {
    const local = (await rowsDb.songFacts(accountId, [songId])).get(songId);
    if (local) return local;
    // Not in the local library yet (e.g. enqueued from server search before the first sync).
    const client = getClientOrNull();
    if (!client) throw new TransferFailure('sourceUnavailable');
    try {
      const s = await client.getSong(songId);
      return {
        id: s.id,
        suffix: s.suffix ?? '',
        contentType: s.contentType ?? '',
        size: s.size ?? 0,
        coverArt: s.coverArt ?? '',
        albumId: s.albumId ?? '',
        duration: s.duration ?? 0,
      };
    } catch (e) {
      throw new TransferFailure(failureFromApiError(e));
    }
  }

  private async transfer(job: Job, accountId: string): Promise<Outcome> {
    const { songId } = job;
    if (!job.facts) {
      job.facts = await this.resolveFacts(accountId, songId);
      if (job.stop) return { kind: 'stopped' };
    }
    const facts = job.facts;
    const row = this.rows.get(songId);
    if (!row) return { kind: 'stopped' };
    job.quality = parseQualityKey(row.qualityKey);
    const ext = fileExtension(job.quality, facts.suffix, facts.contentType);
    job.finalFile = new File(storage.musicDir(accountId), musicFileName(songId, ext));
    job.sizeHint =
      job.quality.kind === 'original'
        ? facts.size > 0
          ? facts.size
          : null
        : facts.duration > 0
          ? Math.round((facts.duration * job.quality.maxBitRate * 1000) / 8)
          : null;

    const expected = job.quality.kind === 'original' && facts.size > 0 ? facts.size : null;
    if (!hasRoomFor(storage.availableBytes(), expected)) return { kind: 'failed', failure: 'storage' };

    let result: RaceResult | null = null;
    const activeAccount = getAccount();
    if (job.task instanceof NativeTransfer && (!activeAccount || !mediaIsVerified(activeAccount))) {
      releaseTask(job.task);
      job.task = null;
    }
    if (job.task && job.task.state === 'paused' && job.partFile) {
      result = await this.race(job, job.task.resumeAsync());
      // No resume data (paused before the first byte) or a stale session: start over below.
      if (result.type === 'error' && !job.stop) {
        releaseTask(job.task);
        job.task = null;
        result = null;
      }
    }
    if (!result) {
      const account = getAccount();
      if (!account || account.id !== accountId) return { kind: 'stopped' };
      if (job.partFile) storage.deleteQuietly(job.partFile);
      releaseTask(job.task); // a task cancelled by the pause fallback
      job.task = null;
      job.partFile = storage.partFileFor(job.finalFile);
      storage.deleteQuietly(job.partFile);
      job.announced = 0;
      // Credentialed URL: built at the last moment, never stored or logged.
      const url = job.viaStream ? streamUrl(account, songId, job.quality) : downloadUrl(account, songId, job.quality);
      const verified = await verifyMediaEndpoints(account, songId);
      if (job.stop || getAccount() !== account || isOfflineNow()) return { kind: 'stopped' };
      const Transfer = verified ? NativeTransfer : SafeTransfer;
      const task = new Transfer(url, job.partFile, { onProgress: (p) => this.onProgress(job, p) });
      job.task = task;
      result = await this.race(job, task.downloadAsync());
    }

    switch (result.type) {
      case 'stopped':
        return { kind: 'stopped' };
      case 'paused':
        return job.stop === 'pause' || job.stop === 'gate' ? { kind: 'paused' } : { kind: 'failed', failure: 'transient' };
      case 'error': {
        if (job.stop) return { kind: 'stopped' };
        const k = isSubsonicError(result.error) ? failureFromApiError(result.error) : classifyThrown(result.error);
        return { kind: 'failed', failure: k === 'cancelled' ? 'transient' : k };
      }
      case 'file':
        break;
    }

    const part = job.partFile;
    if (!part) return { kind: 'stopped' };
    const size = storage.fileSize(part);
    let prefix: Uint8Array = new Uint8Array();
    try {
      if (size > 0) prefix = await storage.readPrefix(part, SNIFF_BYTES);
    } catch {
      prefix = new Uint8Array();
    }
    if (job.stop) return { kind: 'stopped' };
    const verdict = validateAudioBody(sniff(prefix), size, job.task?.expectedBytes ?? (job.announced > 0 ? job.announced : expected), job.task?.contentType);
    if (!verdict.ok) {
      storage.deleteQuietly(part);
      // `/rest/download` disabled for this user (error 50): the raw stream is the same file.
      if (verdict.failure === 'forbidden' && job.quality.kind === 'original' && !job.viaStream) {
        job.viaStream = true;
        releaseTask(job.task);
        job.task = null;
        return this.transfer(job, accountId);
      }
      return { kind: 'failed', failure: verdict.failure };
    }
    if (!await storage.validateAudioFile(part)) {
      storage.deleteQuietly(part);
      return { kind: 'failed', failure: 'invalid' };
    }
    if (expected !== null && size !== expected) return { kind: 'failed', failure: 'invalid' };
    const finalFile = job.finalFile;
    await part.move(finalFile, { overwrite: true });
    job.partFile = null; // `move` re-points the File object at the final location
    if (job.stop) {
      storage.deleteQuietly(finalFile);
      return { kind: 'stopped' };
    }
    return { kind: 'done', file: finalFile, bytes: size };
  }

  private async finish(job: Job, outcome: Outcome, accountId: string): Promise<void> {
    const { songId } = job;
    if (job.pauseTimer) clearTimeout(job.pauseTimer);
    job.pauseTimer = null;
    const owned = this.jobs.get(songId) === job;
    if (owned) this.jobs.delete(songId);

    if (outcome.kind === 'paused' && owned && this.rows.has(songId)) {
      // Keep the paused native task for an in-session resume; the slot is free meanwhile.
      this.suspended.set(songId, job);
      // A resumeAll() that arrived while the pause was settling wins.
      this.patch(songId, { status: job.stop === 'pause' && this.paused ? 'paused' : 'queued' });
      this.schedulePump();
      return;
    }

    this.clearProgress(songId);
    if (job.partFile) storage.deleteQuietly(job.partFile);
    releaseTask(job.task);
    job.task = null;
    if (!owned || !this.rows.has(songId)) {
      // Cancelled or removed while finishing: never leave an unrecorded file behind.
      if (outcome.kind === 'done' && this.rows.get(songId)?.status !== 'ready') storage.deleteQuietly(outcome.file);
      this.schedulePump();
      return;
    }

    switch (outcome.kind) {
      case 'done': {
        const rel = storage.musicRelPath(outcome.file.name);
        this.patch(songId, {
          status: 'ready',
          fileUri: rel,
          bytes: outcome.bytes,
          totalBytes: outcome.bytes,
          error: null,
          attempts: 0,
          retryAt: null,
        });
        // transfer() deep-checked this file before moving it into place.
        this.verifiedFiles.add(`${storage.resolveUri(accountId, rel)}|${outcome.bytes}`);
        this.schedulePump();
        if (job.facts) void this.saveArtFor(accountId, songId, job.facts);
        return;
      }
      case 'stopped': {
        const reason = job.stop;
        if (reason === 'pause') this.patch(songId, { status: this.paused ? 'paused' : 'queued', bytes: 0 });
        else if (reason === 'gate' || reason === null) this.patch(songId, { status: 'queued', bytes: 0 });
        // cancel/remove/shutdown already updated or deleted the row.
        this.schedulePump();
        return;
      }
      case 'paused':
        this.patch(songId, { status: 'queued', bytes: 0 });
        this.schedulePump();
        return;
      case 'failed':
        await this.onTransferFailed(accountId, songId, outcome.failure);
        this.schedulePump();
        return;
    }
  }

  private async onTransferFailed(accountId: string, songId: string, failure: FailureKind): Promise<void> {
    const gen = this.gen;
    if (failure === 'transient') {
      // A dropped connection is a constraint stop, not a failed attempt.
      const net = await readNetworkNow();
      // Cancelled, removed or account switched while the connection was re-read.
      if (gen !== this.gen || this.accountId !== accountId || this.rows.get(songId)?.status !== 'downloading') return;
      if (!net.online || this.computeGateNow() !== 'ok') {
        this.patch(songId, { status: 'queued', bytes: 0 });
        this.onConditionsChanged();
        return;
      }
    }
    if (failure === 'storage') {
      const gate = this.applyGate();
      if (gate === 'storageLow') {
        this.patch(songId, { status: 'queued', bytes: 0 });
        return;
      }
      // Enough space for the queue in general, but not for this file.
      this.patch(songId, { status: 'failed', error: 'storage', bytes: 0, retryAt: null });
      return;
    }
    if (failure === 'signIn') {
      // Stop the drain: hammering the server with rejected credentials trips its auth limiter.
      this.authBlocked = getAccount();
      useSession.getState().setAuthError(FAILURE_TEXT.signIn);
    }
    const row = this.rows.get(songId);
    if (!row) return;
    const o = onFailure(row.attempts, failure, Date.now());
    this.patch(songId, { status: o.status, attempts: o.attempts, retryAt: o.retryAt, error: o.error, bytes: 0 });
    if (o.holdDrainUntil !== null) {
      this.holdUntil = Math.max(this.holdUntil ?? 0, o.holdDrainUntil);
      this.schedulePublish();
    }
    if (failure === 'signIn') this.onConditionsChanged();
  }

  // ------------------------------------------------------------------ internals: progress

  private onProgress(job: Job, p: DownloadProgress): void {
    if (p.totalBytes > 0 && job.announced <= 0) job.announced = p.totalBytes;
    if (this.jobs.get(job.songId) !== job) return;
    this.batcher.push(job.songId, progressFraction(p.bytesWritten, p.totalBytes, job.sizeHint));
    if (!this.progressTimer) this.progressTimer = setTimeout(() => this.flushProgress(), PROGRESS_INTERVAL_MS);
  }

  private flushProgress(): void {
    this.progressTimer = null;
    const changes = this.batcher.drain();
    if (changes) useDownloadProgress.setState((s) => ({ progress: { ...s.progress, ...changes } }));
    if (this.batcher.hasPending()) this.progressTimer = setTimeout(() => this.flushProgress(), PROGRESS_INTERVAL_MS);
  }

  private clearProgress(songId: string): void {
    this.batcher.forget(songId);
    if (useDownloadProgress.getState().progress[songId] === undefined) return;
    useDownloadProgress.setState((s) => {
      const next = { ...s.progress };
      delete next[songId];
      return { progress: next };
    });
  }

  // ------------------------------------------------------------------ internals: artwork

  artworkIds(): string[] { return [...this.artFiles.keys()]; }

  /** Clears only saved cover copies, never music files, READY state or pins. */
  async clearArtworkCache(accountId: string): Promise<void> {
    if (this.accountId !== accountId) return;
    const gen = this.gen;
    this.artClearing = true;
    this.artEpoch++;
    for (const task of this.artTasks.values()) task.cancel();
    try {
      await Promise.allSettled([...this.artInflight.values()]);
      await this.artWrites.run(async () => {
        if (this.accountId !== accountId || this.gen !== gen) return;
        const folder = storage.artDir(accountId);
        let count = 0;
        if (folder.exists) for (const file of folder.list()) {
          if (file instanceof File) storage.deleteQuietly(file);
          if (++count % 16 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
          if (this.accountId !== accountId || this.gen !== gen) return;
        }
        this.artFiles.clear();
        for (const row of this.rows.values()) if (row.artUri) this.patch(row.songId, { artUri: null });
        this.artChanged();
      });
    } finally { if (this.gen === gen) this.artClearing = false; }
  }

  /** Replaces an offline copy atomically after the shared artwork checker validates new bytes. */
  async replaceSavedArtwork(accountId: string, coverArt: string, bytes: Uint8Array): Promise<void> {
    if (this.accountId !== accountId || this.artClearing) return;
    const gen = this.gen;
    const needed = this.artFiles.has(coverArt) || await rowsDb.artworkNeeded(accountId, coverArt);
    if (!needed || this.accountId !== accountId || this.gen !== gen) return;
    this.artReplacing.add(coverArt);
    try {
      this.artTasks.get(coverArt)?.cancel();
      await this.artInflight.get(coverArt)?.catch(() => undefined);
      await this.artWrites.run(async () => {
        if (this.accountId !== accountId || this.gen !== gen || this.artClearing) return;
        const final = new File(storage.artDir(accountId), artFileName(coverArt));
        const part = new File(final.parentDirectory, `${final.name}.refresh-${++this.artRefreshSerial}.part`);
        let moved = false;
        try {
          part.create({ intermediates: true, overwrite: true });
          await part.write(bytes);
          if (this.accountId !== accountId || this.gen !== gen || this.artClearing) return;
          await part.move(final, { overwrite: true });
          moved = true;
          if (this.accountId !== accountId || this.gen !== gen) return;
          this.artFiles.set(coverArt, final.uri);
          this.artChanged();
        } finally { if (!moved) storage.deleteQuietly(part); }
      });
    } finally { if (this.gen === gen) this.artReplacing.delete(coverArt); }
  }

  /** Saves the song's artwork (and its album's) once per coverArt id; failures never fail the song. */
  private async saveArtFor(accountId: string, songId: string, facts: SongFacts): Promise<void> {
    const songArt = facts.coverArt ? await this.ensureArt(accountId, facts.coverArt) : null;
    if (songArt && this.accountId === accountId && this.rows.get(songId)?.status === 'ready') {
      this.patch(songId, { artUri: songArt });
    }
    if (facts.albumId && this.accountId === accountId) {
      const albumArt = (await rowsDb.albumCoverArts(accountId, [facts.albumId]).catch(() => new Map<string, string>())).get(
        facts.albumId,
      );
      if (albumArt) await this.ensureArt(accountId, albumArt);
    }
  }

  private async ensureCollectionArt(accountId: string, kind: PinKind, id: string): Promise<void> {
    const cover = await rowsDb.collectionCoverArt(accountId, kind, id).catch(() => null);
    if (cover && this.gate === 'ok') await this.ensureArt(accountId, cover);
  }

  /** Relative artwork path for a coverArt id, downloading it when missing. */
  private ensureArt(accountId: string, coverArtId: string): Promise<string | null> {
    if (this.artClearing || this.artReplacing.has(coverArtId)) return Promise.resolve(null);
    if (this.artFiles.has(coverArtId)) return Promise.resolve(storage.artRelPath(artFileName(coverArtId)));
    const inflight = this.artInflight.get(coverArtId);
    if (inflight) return inflight;
    const p = this.fetchArt(accountId, coverArtId).finally(() => {
      if (this.artInflight.get(coverArtId) === p) this.artInflight.delete(coverArtId);
    });
    this.artInflight.set(coverArtId, p);
    return p;
  }

  private async fetchArt(accountId: string, coverArtId: string): Promise<string | null> {
    const account = getAccount();
    if (!account || account.id !== accountId || isOfflineNow()) return null;
    const name = artFileName(coverArtId);
    const finalFile = new File(storage.artDir(accountId), name);
    const part = storage.partFileFor(finalFile);
    storage.deleteQuietly(part);
    let task: DownloadTask | null = null;
    const epoch = this.artEpoch;
    let moved = false;
    try {
      task = new SafeTransfer(coverArtUrl(account, coverArtId, ART_SIZE, undefined, String(epoch)), part, { maxBytes: MAX_ART_BYTES });
      this.artTasks.set(coverArtId, task);
      const t = task;
      const file = await withTimeout(t.downloadAsync(), ART_TIMEOUT_MS, () => t.cancel());
      if (!file) return null;
      const size = storage.fileSize(part);
      const prefix = size > 0 ? await storage.readPrefix(part, 64) : new Uint8Array();
      if (!validateImageBody(sniff(prefix), size)) {
        storage.deleteQuietly(part);
        return null;
      }
      return await this.artWrites.run(async () => {
        if (this.accountId !== accountId || this.artEpoch !== epoch || isOfflineNow()) return null;
        await part.move(finalFile, { overwrite: true });
        moved = true;
        if (this.accountId !== accountId || this.artEpoch !== epoch) return null;
        this.artFiles.set(coverArtId, finalFile.uri);
        this.artChanged();
        return storage.artRelPath(name);
      });
    } catch {
      if (!moved) storage.deleteQuietly(part);
      return null;
    } finally {
      if (this.artTasks.get(coverArtId) === task) this.artTasks.delete(coverArtId);
      if (!moved) storage.deleteQuietly(part);
      releaseTask(task);
    }
  }

  /**
   * Deletes artwork nothing refers to any more, and backfills missing artwork of saved songs.
   * Skipped when the library looks unsynced, so it never deletes art it cannot account for.
   */
  private async gcArt(): Promise<void> {
    const accountId = this.accountId;
    if (!accountId) return;
    if (this.artInflight.size > 0 || this.jobs.size > 0) {
      this.scheduleGc(30_000);
      return;
    }
    const keep = new Set<string>();
    const ready: string[] = [];
    for (const r of this.rows.values()) {
      if (r.artUri) {
        const id = parseArtFileName(baseName(r.artUri));
        if (id) keep.add(id);
      }
      if (r.status !== 'cancelled' && r.status !== 'failed') ready.push(r.songId);
    }
    const facts = await rowsDb.songFacts(accountId, ready).catch(() => null);
    if (!facts || this.accountId !== accountId) return;
    if (facts.size < ready.length * 0.9) return;
    for (const f of facts.values()) if (f.coverArt) keep.add(f.coverArt);
    const albumCovers = await rowsDb.albumCoverArts(accountId, [...facts.values()].map((f) => f.albumId)).catch(() => null);
    if (!albumCovers) return;
    for (const c of albumCovers.values()) keep.add(c);
    for (const key of this.pins) {
      const p = parsePinKey(key);
      if (!p || p.kind === 'liked') continue;
      const cover = await rowsDb.collectionCoverArt(accountId, p.kind, p.id).catch(() => null);
      if (cover) keep.add(cover);
    }
    if (this.accountId !== accountId) return;
    for (const [id, uri] of [...this.artFiles]) {
      if (keep.has(id) || this.artInflight.has(id)) continue;
      storage.deleteQuietly(uri);
      this.artFiles.delete(id);
      this.artChanged();
    }
    // Backfill: saved songs whose artwork was never fetched (bounded per pass).
    if (this.gate !== 'ok') return;
    let budget = 40;
    for (const id of ready) {
      if (budget <= 0 || this.accountId !== accountId) break;
      const row = this.rows.get(id);
      const f = facts.get(id);
      if (!row || row.status !== 'ready' || !f?.coverArt || this.artFiles.has(f.coverArt)) continue;
      budget--;
      await this.saveArtFor(accountId, id, f);
    }
  }

  private scheduleGc(delayMs: number): void {
    if (this.gcTimer) clearTimeout(this.gcTimer);
    this.gcTimer = setTimeout(() => {
      this.gcTimer = null;
      void this.gcArt().catch(() => undefined);
    }, delayMs);
  }

  private scheduleReconcile(delayMs: number): void {
    if (!this.accountId) return;
    if (this.reconcileTimer) clearTimeout(this.reconcileTimer);
    this.reconcileTimer = setTimeout(() => {
      this.reconcileTimer = null;
      if (useSyncStore.getState().running) return; // the sync-finished listener reschedules
      void this.reconcilePins().catch(() => undefined);
    }, delayMs);
  }

  private onAutoLikedChanged(on: boolean): void {
    if (!this.accountId) return;
    if (on && !this.pins.has(LIKED_KEY)) void this.pin('liked', 'all').catch(() => undefined);
    else if (!on && this.pins.has(LIKED_KEY)) void this.unpin('liked', 'all', false).catch(() => undefined);
  }

  // ------------------------------------------------------------------ publishing

  private artChanged(): void {
    this.artVersion++;
    this.schedulePublish();
  }

  private schedulePublish(): void {
    if (this.publishScheduled) return;
    this.publishScheduled = true;
    queueMicrotask(() => {
      this.publishScheduled = false;
      this.publish();
    });
  }

  private publish(): void {
    const entries: Record<string, DownloadRow> = {};
    for (const [id, r] of this.rows) entries[id] = r;
    const pins: Record<string, true> = {};
    for (const k of this.pins) pins[k] = true;
    useDownloadsStore.setState({
      accountId: this.accountId,
      initialized: this.initDone,
      entries,
      pins,
      artVersion: this.artVersion,
    });
    const counts = summarize(this.rows.values());
    useDownloadSummary.setState({
      observedAt: Date.now(),
      ...counts,
      gate: this.accountId ? this.gate : 'ok',
      supported: storage.downloadsSupported,
      retryAt: this.holdUntil,
    });
  }
}

function classifyThrownFailure(e: unknown): FailureKind {
  const k = classifyThrown(e);
  return k === 'cancelled' ? 'transient' : k;
}

const engine = new DownloadEngine();

// The database closes on sign-out and account switch: stop transfers before it goes away.
onBeforeClose(() => engine.shutdown());
// Boot restores the player immediately after openAccountDb. Populate READY lookups first.
// Filesystem failures remain non-fatal; the explicit downloads.init at boot can retry them.
onAfterOpen(() => engine.init().catch(() => undefined));

export const downloads = {
  /** Loads the current account's queue, checks READY files exist at their recorded size and starts the drain. Idempotent. */
  init: (): Promise<void> => engine.init(),
  downloadSongs: (songIds: readonly string[], pin?: { kind: PinKind; id: string }): Promise<void> =>
    engine.downloadSongs(songIds, pin),
  /** Downloads every song of a collection and keeps it in sync with the library. */
  pin: (kind: PinKind, id: string): Promise<void> => engine.pin(kind, id),
  unpin: (kind: PinKind, id: string, removeFiles: boolean): Promise<void> => engine.unpin(kind, id, removeFiles),
  cancel: (songId: string): void => engine.cancel(songId),
  retry: (songId: string): void => engine.retry(songId),
  retryAll: (): void => engine.retryAll(),
  remove: (songIds: readonly string[]): Promise<void> => engine.remove(songIds),
  removeAll: (): Promise<void> => engine.removeAll(),
  pauseAll: (): void => engine.pauseAll(),
  resumeAll: (): void => engine.resumeAll(),
  reconcilePins: (): Promise<void> => engine.reconcilePins(),
  /**
   * Deep-checks a saved file now (e.g. after local playback failed). Resolves false when it was corrupt
   * or missing: the row is then failed and `localFileFor` returns null, so the caller can stream instead.
   */
  verifyLocalFile: (songId: string): Promise<boolean> => engine.verifyLocalFile(songId),
  /** Synchronous READY lookup (file:// URI) for the player. */
  localFileFor: (songId: string): string | null => engine.localFileFor(songId),
  /** Saved 600 px artwork (file:// URI) for a coverArt id, used by CoverArt when offline. */
  localArtFor: (coverArtId: string | null | undefined): string | null => engine.localArtFor(coverArtId),
  artworkIds: (): string[] => engine.artworkIds(),
  clearArtworkCache: (accountId: string): Promise<void> => engine.clearArtworkCache(accountId),
  replaceSavedArtwork: (accountId: string, coverArt: string, bytes: Uint8Array): Promise<void> => engine.replaceSavedArtwork(accountId, coverArt, bytes),
  isAvailableOffline: (songId: string): boolean => engine.isAvailableOffline(songId),
  statusOf: (songId: string): DownloadStatus | null => engine.statusOf(songId),
  isPinned: (kind: PinKind, id: string): boolean => engine.isPinned(kind, id),
  readySongIds: (): string[] => engine.readySongIds(),
};
