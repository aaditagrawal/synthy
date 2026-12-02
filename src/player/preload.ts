/** One next-song prefix, never a complete-file cache. Native playlists own their playback buffers. */
export const PREFETCH_BYTES = 512 * 1024;
export function shouldPrefetch(settings: { preloadNext: boolean; gapless: boolean },
  net: { online: boolean; type: string; metered: boolean | null }, intent: boolean, endOfTrack: boolean): boolean {
  // Any connection counts, including mobile data and VPNs: on a weak car connection the next song
  // must already be buffering before this one ends. The song plays next anyway, so it costs no extra data.
  return !endOfTrack && intent && settings.gapless && settings.preloadNext && net.online;
}
export function unmetered(net: { online: boolean; type: string; metered: boolean | null }): boolean {
  return net.online && net.metered === false && (net.type === 'wifi' || net.type === 'ethernet');
}
export class PrefixPreloader {
  private target = '';
  private controller: AbortController | null = null;
  constructor(private readonly request: (url: string, init: RequestInit) => Promise<Response>) {}
  cancel(): void {
    this.controller?.abort(); this.controller = null; this.target = '';
  }
  start(key: string, url: string): void {
    if (key === this.target) return;
    this.cancel();
    this.target = key;
    const controller = new AbortController();
    this.controller = controller;
    void this.run(url, controller);
  }
  private async run(url: string, controller: AbortController): Promise<void> {
    const timer = setTimeout(() => controller.abort(), 12_000);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const response = await this.request(url, { headers: { Range: `bytes=0-${PREFETCH_BYTES - 1}` }, signal: controller.signal });
      if (!response.ok) { await response.body?.cancel(); return; }
      reader = response.body?.getReader();
      let bytes = 0;
      while (reader && bytes < PREFETCH_BYTES && !controller.signal.aborted) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
      }
    } catch { /* Speculative work never changes playback state. */ }
    finally {
      clearTimeout(timer);
      controller.abort();
      await reader?.cancel().catch(() => undefined);
    }
  }
}
