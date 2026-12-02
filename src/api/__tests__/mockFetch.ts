// Test helper: a scripted fetch that records requests (never touches the network).

export interface RecordedRequest {
  url: string;
  method: string;
  body: string | null;
  headers: Record<string, string>;
  /** Query (GET) or form body (POST) parsed into repeated pairs. */
  params: [string, string][];
  path: string;
}

export type Handler = (req: RecordedRequest) => Response | Promise<Response>;

export function ok(payload: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): Response {
  return json({
    'subsonic-response': {
      status: 'ok',
      version: '1.16.1',
      type: 'navidrome',
      serverVersion: '0.64.2 (10114574)',
      openSubsonic: true,
      ...extra,
      ...payload,
    },
  });
}

export function failed(code: number, message: string): Response {
  return json({
    'subsonic-response': {
      status: 'failed',
      version: '1.16.1',
      type: 'navidrome',
      serverVersion: '0.64.2 (10114574)',
      openSubsonic: true,
      error: { code, message },
    },
  });
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

function parsePairs(q: string): [string, string][] {
  if (!q) return [];
  return q.split('&').map((p) => {
    const i = p.indexOf('=');
    const k = i >= 0 ? p.slice(0, i) : p;
    const v = i >= 0 ? p.slice(i + 1) : '';
    return [decodeURIComponent(k), decodeURIComponent(v.replace(/\+/g, ' '))];
  });
}

export function mockFetch(handler: Handler): { fetch: typeof fetch; requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : null;
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    const qAt = url.indexOf('?');
    const path = (qAt >= 0 ? url.slice(0, qAt) : url).replace(/^[a-z]+:\/\/[^/]+/i, '');
    const params =
      method === 'POST' && headers['content-type']?.includes('x-www-form-urlencoded')
        ? parsePairs(body ?? '')
        : parsePairs(qAt >= 0 ? url.slice(qAt + 1) : '');
    const req: RecordedRequest = { url, method, body, headers, params, path };
    requests.push(req);
    if (init?.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    return handler(req);
  }) as typeof fetch;
  return { fetch: impl, requests };
}

export function param(req: RecordedRequest, key: string): string | undefined {
  return req.params.find(([k]) => k === key)?.[1];
}

export function params(req: RecordedRequest, key: string): string[] {
  return req.params.filter(([k]) => k === key).map(([, v]) => v);
}
