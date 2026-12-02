/** Session-only permission for query-authenticated media GETs. Never applies to POSTs or auth headers. */
export const MEDIA_VERIFICATION_TTL_MS = 6 * 60 * 60_000;
export const MEDIA_VERIFICATION_RETRY_MS = 30_000;

/**
 * A probe that never reached the server (no route, DNS failure, timeout, offline) says nothing about
 * the server's media policy. Fetch reports transport failures as TypeError; timeouts abort.
 */
export function isUnreachable(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  return error instanceof TypeError || name === 'AbortError' || name === 'TimeoutError' || name === 'OfflineError';
}

export class MediaVerification {
  private scope = '';
  private generation = 0;
  private controller: AbortController | null = null;
  private pending: Promise<boolean | null> | null = null;
  private result: { ok: boolean; at: number } | null = null;

  constructor(private readonly fetchProbe: (url: string, init: RequestInit) => Promise<Response>,
    private readonly now = Date.now,
    private readonly endpointCount: 1 | 2 = 2) {}

  reset(scope = ''): void {
    this.controller?.abort();
    this.controller = null;
    this.scope = scope;
    this.generation++;
    this.pending = null;
    this.result = null;
  }

  verified(scope: string): boolean {
    return scope === this.scope && this.result?.ok === true && this.now() - this.result.at < MEDIA_VERIFICATION_TTL_MS;
  }

  /**
   * Resolves true when every endpoint answered directly, false when the server refused, redirected
   * or failed, and null when the network did not reach the server. A null result is not stored.
   */
  verify(scope: string, urls: readonly string[]): Promise<boolean | null> {
    if (urls.length !== this.endpointCount) return Promise.resolve(false);
    if (scope !== this.scope) this.reset(scope);
    if (this.result && this.now() - this.result.at < (this.result.ok ? MEDIA_VERIFICATION_TTL_MS : MEDIA_VERIFICATION_RETRY_MS)) {
      return Promise.resolve(this.result.ok);
    }
    if (this.pending) return this.pending;
    const gen = this.generation;
    const controller = new AbortController();
    this.controller = controller;
    const timer = setTimeout(() => controller.abort(), 12_000);
    const promise = Promise.all(urls.map(async url => {
      const response = await this.fetchProbe(url, {
        method: 'GET', redirect: 'manual', credentials: 'omit',
        headers: { Range: 'bytes=0-1' }, signal: controller.signal,
      });
      try {
        return (response.status === 200 || response.status === 206) && !response.redirected &&
          response.type !== 'opaqueredirect' && !!response.url &&
          new URL(response.url).origin === new URL(url).origin;
      } finally { await response.body?.cancel().catch(() => undefined); }
    })).then(results => results.every(Boolean), (error: unknown) => isUnreachable(error) ? null : false).then(ok => {
      if (gen !== this.generation) return false;
      if (ok === null) return null;
      if (controller.signal.aborted) return false;
      this.result = { ok, at: this.now() };
      return ok;
    }).finally(() => {
      clearTimeout(timer);
      controller.abort();
      if (this.pending === promise) this.pending = null;
    });
    this.pending = promise;
    return promise;
  }
}
