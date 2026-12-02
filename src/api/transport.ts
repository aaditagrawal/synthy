import { SubsonicError } from './errors';
import { assertNetworkAllowed } from './networkPolicy';
import { platformFetch } from './platformFetch';

export class RedirectError extends SubsonicError {
  constructor() {
    super('Server redirects are refused. Use the final server address.', { kind: 'invalid' });
    this.name = 'RedirectError';
  }
}

/** Also reject polyfills that followed despite manual mode. Never retry with credentials. */
export function checkRedirect(response: Response, requestedUrl: string): void {
  if (response.status >= 300 && response.status < 400 || response.type === 'opaqueredirect' || response.redirected ||
      response.url && new URL(response.url).origin !== new URL(requestedUrl).origin) throw new RedirectError();
}

/** Manual response access for the avatar redirect resolver. A followed response always fails. */
export async function manualFetch(url: string, init: RequestInit = {}, impl: typeof fetch = platformFetch): Promise<Response> {
  assertNetworkAllowed();
  const response = await impl(url, { ...init, redirect: 'manual', credentials: 'omit' });
  try {
    assertNetworkAllowed();
    if (response.type === 'opaqueredirect' || response.redirected ||
      response.url && new URL(response.url).origin !== new URL(url).origin) throw new RedirectError();
    return response;
  } catch (e) {
    await response.body?.cancel().catch(() => undefined);
    throw e;
  }
}

export async function guardedFetch(url: string, init: RequestInit = {}, impl: typeof fetch = platformFetch): Promise<Response> {
  const response = await manualFetch(url, init, impl);
  try { checkRedirect(response, url); return response; }
  catch (e) { await response.body?.cancel().catch(() => undefined); throw e; }
}
