import { httpError } from './errors';
import { assertNetworkAllowed, onNetworkBlocked } from './networkPolicy';
import { guardedFetch } from './transport';

export interface TransferInfo { contentType: string; expectedBytes: number | null; bytes: number }

/** Stream through the same redirect/offline boundary as protocol requests, with bounded memory. */
export async function transferBody(
  url: string,
  write: (bytes: Uint8Array) => Promise<void>,
  opts: { signal?: AbortSignal; fetchImpl?: typeof fetch; maxBytes?: number;
    headers?: (info: TransferInfo) => void; progress?: (bytes: number, total: number) => void } = {},
): Promise<TransferInfo> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  opts.signal?.addEventListener('abort', abort);
  if (opts.signal?.aborted) abort();
  const unsubscribe = onNetworkBlocked(abort);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const res = await guardedFetch(url, { signal: controller.signal }, opts.fetchImpl);
    if (!res.ok) throw httpError(res.status);
    const length = res.headers.get('content-length');
    const expectedBytes = length && /^\d+$/.test(length) ? Number(length) : null;
    const info = { contentType: res.headers.get('content-type') ?? '', expectedBytes, bytes: 0 };
    opts.headers?.(info);
    reader = res.body?.getReader();
    if (!reader) throw new Error('Empty response body');
    for (;;) {
      assertNetworkAllowed();
      if (controller.signal.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
      const { done, value } = await reader.read();
      if (done) break;
      info.bytes += value.byteLength;
      if (info.bytes > (opts.maxBytes ?? Infinity)) throw new Error('Response body too large');
      await write(value);
      opts.progress?.(info.bytes, expectedBytes ?? -1);
    }
    assertNetworkAllowed();
    return info;
  } finally {
    await reader?.cancel().catch(() => undefined);
    unsubscribe();
    opts.signal?.removeEventListener('abort', abort);
    controller.abort();
  }
}
