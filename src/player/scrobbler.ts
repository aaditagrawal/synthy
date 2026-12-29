// Play reporting (prior-art a.11, opensubsonic §2.6). One counting path per play:
// - online with playbackReport → reportPlayback starting / playing / paused / stopped (the server counts on
//   `stopped`; `ignoreScrobble` when our audible rule says the play does not count);
// - offline, a failed report, or no playbackReport → durable outbox `scrobble?submission=true&time=<first audible>`
//   once audible time reaches min(50 %, 240 s), flushed with backoff (30 s · 2^n, max 6 h).
// Local history (b.2) is recorded for every finalized occurrence regardless of the server setting.

import type { SubsonicClient } from '../api/client';
import { isAbortError } from '../api/errors';
import { currentAccountId, dbEpoch, hasDb } from '../db/core';
import { bumpPlay } from '../db/repo/annotations';
import { clearOutbox, deleteOutbox, dueOutbox, enqueueOutbox, markOutboxFailed, nextOutboxRetryAt, pruneOutbox } from '../db/repo/outbox';
import { isOfflineNow } from '../downloads/network';
import { getClientOrNull } from '../state/session';
import { useSettings } from '../state/settings';
import { recordOccurrenceEnd } from './history';
import { canReportPlayback, sharedPlayback } from './outputs';
import type { PersistedPlaySession } from './persist';
import { AudibleClock, finalDelivery, OUTBOX_MAX_AGE_MS, outboxRetryDelayMs, qualifies, type EndReason } from './scrobbleRules';

const KIND = 'scrobble';
const REPORT_TIMEOUT_MS = 10_000;
const FLUSH_BATCH = 50;

interface ScrobblePayload {
  songId: string;
  /** Epoch ms of first audibility. */
  time: number;
}

type Path = 'report' | 'outbox' | 'off';

interface Session {
  accountId: string | null;
  epoch: number;
  occurrenceId: string;
  songId: string;
  durationMs: number;
  startedAt: number | null;
  clock: AudibleClock;
  path: Path;
  queued: boolean;
  stopSent: boolean;
  startingSent: boolean;
  lastState: 'playing' | 'paused' | null;
  sourceFailed: boolean;
  enqueueing: boolean;
  rate: number;
}

export class Scrobbler {
  private s: Session | null = null;
  /** Keeps reports of one play in order (starting before playing/paused/stopped). */
  private chain: Promise<void> = Promise.resolve();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private flushing = false;
  private epoch = 0;
  /** Called when the persisted session snapshot changed (first audible, queued). */
  onChange: (() => void) | null = null;

  /** Starts tracking an occurrence. A restored session for the same occurrence resumes its timer (a.11). */
  begin(occurrenceId: string, songId: string, durationSec: number, restored?: PersistedPlaySession | null): void {
    const resume = restored && restored.occurrenceId === occurrenceId && restored.songId === songId && !restored.stopSent;
    this.s = {
      accountId: getClientOrNull()?.account.id ?? null,
      epoch: this.epoch,
      occurrenceId,
      songId,
      durationMs: Math.max(0, durationSec * 1000),
      startedAt: resume ? restored.startedAt : null,
      clock: new AudibleClock(resume ? restored.listenedMs : 0),
      path: resume ? restored.path : 'report',
      queued: resume ? restored.queued : false,
      stopSent: false,
      // After a cold restart the server session is gone: `starting` is sent again on first audibility.
      startingSent: false,
      lastState: null,
      sourceFailed: false,
      enqueueing: false,
      rate: 1,
    };
  }

  /** Updates the duration once metadata arrives (rows can load after playback starts). */
  setDuration(occurrenceId: string, durationSec: number): void {
    if (this.s && this.s.occurrenceId === occurrenceId && durationSec > 0) this.s.durationMs = durationSec * 1000;
  }

  get occurrenceId(): string | null {
    return this.s?.occurrenceId ?? null;
  }

  get listenedMs(): number {
    return this.s?.clock.listenedMs ?? 0;
  }

  snapshot(): PersistedPlaySession | null {
    const s = this.s;
    if (!s) return null;
    return {
      occurrenceId: s.occurrenceId,
      songId: s.songId,
      startedAt: s.startedAt,
      listenedMs: Math.round(s.clock.listenedMs),
      path: s.path,
      queued: s.queued,
      stopSent: s.stopSent,
    };
  }

  /** Native status tick (~4 Hz). */
  tick(now: number, audible: boolean, positionSec: number, rate: number): void {
    const s = this.s;
    if (!s) return;
    if (!canReportPlayback()) { s.clock.pauseGap(); return; }
    s.rate = rate;
    s.clock.tick(now, audible, rate);
    if (audible && s.startedAt === null) this.firstAudible(s, now, positionSec);
    else if (audible && s.path === 'report' && !s.startingSent && s.startedAt !== null) this.sendStarting(s, positionSec);
    if ((s.path === 'outbox' || (s.path === 'report' && sharedPlayback()?.live?.owner)) &&
        !s.queued && !s.enqueueing && qualifies(s.clock.listenedMs, s.durationMs)) {
      void this.enqueue(s);
    }
  }

  /** Audible state flipped (play/pause/buffer) or a seek landed: keep the server session in step. */
  stateChanged(audible: boolean, positionSec: number, force = false): void {
    const s = this.s;
    if (!s) return;
    if (!audible) s.clock.pauseGap();
    if (!canReportPlayback() || s.path !== 'report' || !s.startingSent) return;
    const state = audible ? 'playing' : 'paused';
    if (!force && s.lastState === state) return;
    s.lastState = state;
    this.report(s, state, positionSec);
  }

  seeked(positionSec: number, audible: boolean): void {
    this.s?.clock.pauseGap();
    this.stateChanged(audible, positionSec, true);
  }

  markSourceFailed(): void {
    if (this.s) this.s.sourceFailed = true;
  }

  /** A paused phone may lend its decoder to an unconfirmed move. Finalize
   * its local history only on handoff. Cancellation resumes the saved session. */
  holdForMove(): () => void {
    const held = this.s;
    this.s = null;
    return () => {
      if (held && this.isCurrentAccount(held)) void this.recordHistory(held, 'replaced');
    };
  }

  private recordHistory(s: Session, reason: EndReason) {
    return recordOccurrenceEnd({
      songId: s.songId,
      startedAt: s.startedAt,
      listenedMs: s.clock.listenedMs,
      durationMs: s.durationMs,
      reason,
      sourceFailed: s.sourceFailed,
    });
  }

  /** Finalizes the current occurrence exactly once: history, then the server path. */
  end(reason: EndReason, positionSec: number): Promise<void> {
    const s = this.s;
    if (!s) return Promise.resolve();
    this.s = null;
    this.onChange?.();
    const listenedMs = s.clock.listenedMs;
    const history = this.recordHistory(s, reason);
    if (!canReportPlayback() || !this.isCurrentAccount(s) || s.path === 'off' || s.startedAt === null || !useSettings.getState().sendPlayReports) return history;
    const delivery = finalDelivery({
      path: s.path === 'report' && s.startingSent ? 'report' : 'outbox',
      listenedMs,
      durationMs: s.durationMs,
      positionMs: positionSec * 1000,
      alreadyQueued: s.queued,
    });
    let completion: Promise<void> = Promise.resolve();
    if (delivery.stopped) {
      // During shared playback the account-wide claim gates the one durable
      // submission. Timeline reports must not independently count a stopped item.
      const shared = !!sharedPlayback()?.live?.owner;
      const ignore = shared || delivery.stopped.ignoreScrobble;
      if (shared && !delivery.stopped.ignoreScrobble && !s.queued) void this.enqueue(s);
      s.stopSent = true;
      // Reserve stopped's place before yielding to history I/O. The next track's starting report
      // must never arrive first, or Navidrome ignores this track's stopped report.
      completion = this.report(s, 'stopped', positionSec, ignore).then(async (ok) => {
        if (!this.isCurrentAccount(s)) return;
        if ((!ok && !ignore || delivery.enqueue) && !s.queued) await this.enqueue(s);
        if (ok && !ignore && currentAccountId() === s.accountId && s.startedAt !== null) {
          await bumpPlay(s.songId, s.startedAt).catch(() => undefined);
        }
      });
    } else if (delivery.enqueue && !s.queued) {
      completion = this.enqueue(s);
    }
    return Promise.all([history, completion]).then(() => undefined);
  }

  /** Drops the session without reporting (account switch: listens never cross accounts). */
  reset(): void {
    this.epoch++;
    this.s = null;
    this.chain = Promise.resolve();
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
  }

  // ------------------------------------------------------------------------------------------

  /** Opting back in applies to future occurrences, never backfills the active listen. */
  disableReports(): void {
    if (this.s) this.s.path = 'off';
  }

  private firstAudible(s: Session, now: number, positionSec: number): void {
    s.startedAt = now;
    const settings = useSettings.getState();
    const client = getClientOrNull();
    if (!settings.sendPlayReports || !client) {
      s.path = 'off';
    } else if (isOfflineNow() || !client.has('playbackReport')) {
      s.path = 'outbox';
      if (!isOfflineNow()) {
        // Legacy now-playing: ephemeral, never retried.
        client.scrobble([{ id: s.songId, time: now }], false, { timeoutMs: REPORT_TIMEOUT_MS }).catch(() => undefined);
      }
    } else if (s.path === 'report') {
      this.sendStarting(s, positionSec);
    }
    this.onChange?.();
  }

  private sendStarting(s: Session, positionSec: number): void {
    s.startingSent = true;
    s.lastState = 'playing';
    this.report(s, 'starting', positionSec);
    this.report(s, 'playing', positionSec);
  }

  private isCurrentAccount(s: Session): boolean {
    return s.epoch === this.epoch && s.accountId === (getClientOrNull()?.account.id ?? null);
  }

  /** Queues one report; a failure moves the play to the outbox path. Resolves true when delivered. */
  private report(s: Session, state: 'starting' | 'playing' | 'paused' | 'stopped', positionSec: number, ignoreScrobble = false): Promise<boolean> {
    const client = getClientOrNull();
    const run = async (): Promise<boolean> => {
      if (!canReportPlayback() || !client || !this.isCurrentAccount(s) || !useSettings.getState().sendPlayReports || s.path !== 'report') return false;
      if (isOfflineNow()) {
        this.fallBackToOutbox(s);
        return false;
      }
      try {
        await client.reportPlayback(
          {
            mediaId: s.songId,
            positionMs: Math.max(0, positionSec * 1000),
            state,
            playbackRate: s.rate,
            ignoreScrobble: ignoreScrobble || undefined,
          },
          { timeoutMs: REPORT_TIMEOUT_MS },
        );
        return true;
      } catch (e) {
        if (!isAbortError(e)) this.fallBackToOutbox(s);
        return false;
      }
    };
    const p = this.chain.then(run, run);
    this.chain = p.then(
      () => undefined,
      () => undefined,
    );
    return p;
  }

  private fallBackToOutbox(s: Session): void {
    if (!this.isCurrentAccount(s) || s.path !== 'report') return;
    s.path = 'outbox';
    this.onChange?.();
    if (!s.queued && !s.enqueueing && qualifies(s.clock.listenedMs, s.durationMs)) void this.enqueue(s);
  }

  /** Durable enqueue; `queued` is set only after the row is committed (a.11 process-death rule). */
  private async enqueue(s: Session): Promise<void> {
    if (!this.isCurrentAccount(s) || !useSettings.getState().sendPlayReports || s.queued || s.enqueueing || s.startedAt === null
      || !hasDb() || currentAccountId() !== s.accountId) return;
    if (!canReportPlayback()) return;
    s.enqueueing = true;
    try {
      const shared = sharedPlayback();
      if (shared?.live?.owner) {
        if (shared.live.counted) { s.queued = true; return; }
        if (!await shared.claim(s.songId) || !this.isCurrentAccount(s) || !canReportPlayback()) return;
      }
      await enqueueOutbox<ScrobblePayload>({
        id: `${KIND}:${s.occurrenceId}:${s.startedAt}`,
        kind: KIND,
        payload: { songId: s.songId, time: s.startedAt },
        createdAt: s.startedAt,
      });
      s.queued = true;
      this.onChange?.();
      this.scheduleFlush(0);
    } catch {
      // Write failed (database closing): retry from the next tick.
    } finally {
      s.enqueueing = false;
    }
  }

  /** Flushes due outbox scrobbles in batches; reschedules itself for the next due item. */
  async flush(): Promise<void> {
    if (this.flushing || !hasDb()) return;
    this.flushing = true;
    const epoch = this.epoch;
    const accountId = currentAccountId();
    const databaseEpoch = dbEpoch();
    const active = () => epoch === this.epoch && accountId === currentAccountId() && databaseEpoch === dbEpoch();
    try {
      const now = Date.now();
      await pruneOutbox(now - OUTBOX_MAX_AGE_MS, KIND);
      if (!active()) return;
      if (!useSettings.getState().sendPlayReports) {
        await clearOutbox(KIND);
        return;
      }
      const client: SubsonicClient | null = getClientOrNull();
      if (!client || client.account.id !== accountId || isOfflineNow()) return;
      for (;;) {
        if (!active() || !useSettings.getState().sendPlayReports || isOfflineNow()) break;
        const due = await dueOutbox<ScrobblePayload>({ kind: KIND, now: Date.now(), limit: FLUSH_BATCH });
        if (!active()) return;
        const valid = due.filter((r) => r.payload && typeof r.payload.songId === 'string' && Number.isFinite(r.payload.time));
        const invalid = due.filter((r) => !valid.includes(r)).map((r) => r.id);
        if (invalid.length) await deleteOutbox(invalid);
        if (valid.length === 0) break;
        try {
          await client.scrobble(
            valid.map((r) => ({ id: r.payload.songId, time: r.payload.time })),
            true,
            { timeoutMs: 20_000 },
          );
        } catch {
          if (!active()) return;
          for (const r of valid) {
            if (!active()) return;
            await markOutboxFailed(r.id, Date.now() + outboxRetryDelayMs(r.attempts + 1));
          }
          break;
        }
        if (!active()) return;
        await deleteOutbox(valid.map((r) => r.id));
        for (const r of valid) {
          if (!active()) return;
          await bumpPlay(r.payload.songId, r.payload.time).catch(() => undefined);
        }
        if (valid.length < FLUSH_BATCH) break;
      }
    } catch {
      // Database closed during the flush; the next trigger retries.
    } finally {
      this.flushing = false;
    }
    await this.scheduleNext();
  }

  scheduleFlush(delayMs: number): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, Math.max(0, delayMs));
  }

  private async scheduleNext(): Promise<void> {
    if (!hasDb()) return;
    try {
      const at = await nextOutboxRetryAt(KIND);
      if (at === null) return;
      // Timers are throttled in the background; foreground/network triggers also call flush().
      this.scheduleFlush(Math.min(Math.max(at - Date.now(), 1_000), 6 * 3_600_000));
    } catch {
      // ignore
    }
  }
}
