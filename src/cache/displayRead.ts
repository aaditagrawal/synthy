// A bounded display snapshot. Only the projected fields and HTTP validators reach disk.
import { friendlyMessage, isSubsonicError, isTransient } from '../api/errors';
import type { SubsonicClient } from '../api/client';
import { networkAllowed, onNetworkBlocked } from '../api/networkPolicy';
import { retry } from '../lib/async';

type Storage = { getSync(k: string): string | null; setSync(k: string, v: string): void; removeSync(k: string): void };
interface Saved<T> {
  scope: string;
  value: T;
  checked: number;
  etag: string | null;
  modified: string | null;
  policy: string | null;
}
const MAX_CHARS = 128 * 1024;
type Read = Awaited<ReturnType<SubsonicClient['displayMetadata']>>;
const noStore = (policy: string | null) => /(?:^|,)\s*no-store\b/i.test(policy ?? '');

export class DisplayRead<T> {
  private saved: Saved<T> | null = null;
  private active: AbortController | null = null;
  private pending: Promise<void> | null = null;
  private listeners = new Set<() => void>();
  private state: { value: T | null; error: string | null } = { value: null, error: null };

  constructor(private storage: Storage, private key: string, private scope: string, private ttl: number,
    private project: (envelope: NonNullable<Read['envelope']>) => T,
    validate: (value: unknown) => value is T,
    private fetch: (previous: Saved<T> | null, signal: AbortSignal) => Promise<Read>) {
    try {
      const raw = storage.getSync(key);
      if (!raw || raw.length > MAX_CHARS) return;
      const entry = JSON.parse(raw);
      const optionalText = (x: unknown) => x === null || typeof x === 'string';
      if (entry?.scope === scope && Number.isFinite(entry.checked) && validate(entry.value) &&
        optionalText(entry.etag) && optionalText(entry.modified) && optionalText(entry.policy) && !noStore(entry.policy)) {
        this.saved = entry;
        this.state = { value: entry.value, error: null };
      }
    } catch { /* Treat unavailable storage and damaged entries as a cache miss. */ }
  }

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) {
        this.cancel();
        if (!this.saved) this.state = { value: null, error: null };
      }
    };
  };

  private emit(value: T | null, error: string | null) {
    this.state = { value, error };
    for (const listener of this.listeners) listener();
  }

  cancel() { this.active?.abort(); }

  clear() {
    this.cancel();
    this.active = null;
    this.pending = null;
    this.saved = null;
    this.emit(null, 'Cache cleared. Refresh to load again.');
  }

  refresh = (force = false): Promise<void> => {
    if (!networkAllowed()) return Promise.resolve();
    if (this.pending && !this.active?.signal.aborted) return this.pending;
    const previous = this.saved;
    const age = previous ? Date.now() - previous.checked : Infinity;
    const policy = previous?.policy ?? '';
    const maxAge = /(?:^|,)\s*max-age=(\d+)/i.exec(policy);
    const ttl = Math.min(this.ttl, maxAge ? Number(maxAge[1]) * 1000 : Infinity);
    if (!force && age >= 0 && age < ttl && !/\bno-cache\b/i.test(policy)) return Promise.resolve();
    const ctrl = new AbortController();
    this.active = ctrl;
    const off = onNetworkBlocked(() => ctrl.abort());
    const work = retry(() => this.fetch(previous, ctrl.signal), {
      signal: ctrl.signal, retries: 1, baseMs: 350, jitter: 0.5,
      shouldRetry: e => networkAllowed() && isTransient(e) && !(isSubsonicError(e) && (e.retryAfterSec != null || e.timedOut)),
    }).then(response => {
      if (ctrl.signal.aborted || !networkAllowed()) return;
      const value = response.envelope ? this.project(response.envelope) : previous?.value;
      if (value == null) throw new Error('Missing cached response.');
      const policy = response.policy ?? (response.envelope ? null : previous?.policy ?? null);
      const entry = { scope: this.scope, checked: Date.now(), value, policy, etag: response.etag, modified: response.modified };
      const raw = JSON.stringify(entry);
      if (noStore(policy) || raw.length > MAX_CHARS) {
        this.saved = null;
        this.storage.removeSync(this.key);
      } else {
        this.saved = entry;
        this.storage.setSync(this.key, raw);
      }
      this.emit(value, null);
    }).catch(error => {
      if (ctrl.signal.aborted) return;
      if (isSubsonicError(error) && (error.kind === 'auth' || error.kind === 'forbidden')) {
        this.saved = null;
        this.storage.removeSync(this.key);
      }
      this.emit(this.saved?.value ?? null, friendlyMessage(error));
    }).finally(() => {
      off();
      if (this.active === ctrl) { this.pending = null; this.active = null; }
    });
    this.pending = work;
    return work;
  };
}
