// Async safety for prepared mixes (prior-art b.12).
//
// - A prepared mix is {options, version, result}. Play and Save use it only when its version is
//   current and its options deep-equal the current options.
// - Any change to options, library generation, sources or the history setting bumps the version;
//   an old asynchronous completion can never revive a stale result.
// - Autoplay after generation requires the playback intent captured at start to still be current;
//   every transport command, song selection or queue change must call `notePlaybackIntent()`.
// - Quick actions (Shuffle all, Discovery) cancel a running preview and clear its busy flag.

import { MIX_MESSAGES, sanitizeOptions, type MixOutcome } from './engine';
import { mixOptions, type MixOptions, type MixResult } from './types';

export interface PreparedMix {
  options: MixOptions;
  version: number;
  result: MixResult;
  message: string | null;
}

export interface MixSessionState {
  options: MixOptions;
  version: number;
  generating: boolean;
  prepared: PreparedMix | null;
  message: string | null;
}

export type BuildOutcome =
  | { status: 'ready'; prepared: PreparedMix; /** True when the caller should start playback now. */ autoplay: boolean }
  | { status: 'stale' }
  | { status: 'failed'; message: string };

export type QuickOutcome<T> = { status: 'ready'; value: T; /** Playback intent unchanged since start. */ autoplay: boolean } | { status: 'stale' };

export function optionsEqual(a: MixOptions, b: MixOptions): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if ((a as unknown as Record<string, unknown>)[k] !== (b as unknown as Record<string, unknown>)[k]) return false;
  }
  return true;
}

export class MixSession {
  private state: MixSessionState;
  private learn: boolean;
  private intentCounter = 0;
  private job = 0;
  private readonly listeners = new Set<() => void>();

  constructor(initial: Partial<MixOptions> = {}, learnFromHistory = true) {
    this.learn = learnFromHistory;
    this.state = {
      options: sanitizeOptions(mixOptions(initial), learnFromHistory),
      version: 0,
      generating: false,
      prepared: null,
      message: null,
    };
  }

  /** Immutable snapshot (new object on every change) for `useSyncExternalStore`. */
  getState = (): MixSessionState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  get playbackIntent(): number {
    return this.intentCounter;
  }

  /** Call on every transport command, song selection, queue change or external play-state change. */
  notePlaybackIntent(): void {
    this.intentCounter++;
  }

  /** Apply new options (hidden contradictory filters are reset). Invalidates when anything changed. */
  configure(options: Partial<MixOptions>, learnFromHistory: boolean = this.learn): void {
    const learnChanged = learnFromHistory !== this.learn;
    this.learn = learnFromHistory;
    const next = sanitizeOptions(mixOptions({ ...this.state.options, ...options }), learnFromHistory);
    if (!learnChanged && optionsEqual(next, this.state.options)) return;
    this.bump({ options: next });
  }

  /** Replace options wholesale (e.g. "Mix from this song": every other value at its default). */
  reset(options: Partial<MixOptions>): void {
    this.bump({ options: sanitizeOptions(mixOptions(options), this.learn) });
  }

  /** Library generation, enabled sources or the history setting changed. */
  invalidate(): void {
    this.bump({});
  }

  /** The prepared mix, only if it is current for `options` (default: current options). */
  preparedFor(options: MixOptions = this.state.options): PreparedMix | null {
    const p = this.state.prepared;
    if (!p || p.version !== this.state.version || !optionsEqual(p.options, options)) return null;
    return optionsEqual(options, this.state.options) ? p : null;
  }

  /** Save requires a current, non-empty preview. */
  forSave(): { ok: true; prepared: PreparedMix } | { ok: false; message: string } {
    const p = this.preparedFor();
    return p && p.result.tracks.length > 0 ? { ok: true, prepared: p } : { ok: false, message: MIX_MESSAGES.saveBeforePreview };
  }

  /**
   * Preview (autoplay=false) or Play (autoplay=true). Play reuses a current non-empty preview so
   * Preview, Play and Save refer to one ordered result.
   */
  async build(compute: (options: MixOptions) => MixOutcome | Promise<MixOutcome>, opts: { autoplay?: boolean } = {}): Promise<BuildOutcome> {
    const autoplay = opts.autoplay === true;
    const existing = this.preparedFor();
    if (autoplay && existing && existing.result.tracks.length > 0) return { status: 'ready', prepared: existing, autoplay: true };
    const job = ++this.job;
    const version = this.state.version;
    const intent = this.intentCounter;
    const options = this.state.options;
    this.set({ generating: true, message: null });
    const current = () => job === this.job && version === this.state.version && optionsEqual(options, this.state.options);
    try {
      await Promise.resolve(); // let the busy state render before heavy work
      if (!current()) return { status: 'stale' };
      const outcome = await compute(options);
      if (!current()) return { status: 'stale' };
      const prepared: PreparedMix = { options, version, result: outcome.result, message: outcome.message };
      this.set({ prepared, generating: false, message: outcome.message });
      return { status: 'ready', prepared, autoplay: autoplay && intent === this.intentCounter && outcome.result.tracks.length > 0 };
    } catch {
      if (!current()) return { status: 'stale' };
      this.set({ generating: false, message: MIX_MESSAGES.error });
      return { status: 'failed', message: MIX_MESSAGES.error };
    }
  }

  /**
   * Quick Shuffle all / Discovery: cancels any running preview (clearing its busy flag) and
   * reports whether playback intent is still the one captured at start.
   */
  async quick<T>(compute: () => T | Promise<T>): Promise<QuickOutcome<T>> {
    const job = ++this.job;
    const intent = this.intentCounter;
    if (this.state.generating || this.state.message) this.set({ generating: false, message: null });
    await Promise.resolve();
    const value = await compute();
    if (job !== this.job) return { status: 'stale' };
    return { status: 'ready', value, autoplay: intent === this.intentCounter };
  }

  /** Abandon a running build without changing options. */
  cancel(): void {
    this.job++;
    if (this.state.generating) this.set({ generating: false });
  }

  private bump(patch: Partial<MixSessionState>): void {
    this.job++;
    this.set({ ...patch, version: this.state.version + 1, prepared: null, generating: false, message: null });
  }

  private set(patch: Partial<MixSessionState>): void {
    this.state = { ...this.state, ...patch };
    for (const l of [...this.listeners]) l();
  }
}
