import { File, FileMode, type DownloadProgress } from 'expo-file-system';
import { transferBody } from '../api/transferBody';

/** File-system native download tasks follow redirects and expose no final URL/redirect policy.
 * Pause aborts this request; Resume restarts safely rather than persisting a credentialed URL. */
export class SafeTransfer {
  state: 'idle' | 'active' | 'paused' | 'completed' | 'cancelled' | 'error' = 'idle';
  contentType = '';
  expectedBytes: number | null = null;
  private controller = new AbortController();
  constructor(private readonly url: string, private readonly file: File,
    private readonly options: { onProgress?: (p: DownloadProgress) => void; maxBytes?: number } = {}) {}

  async downloadAsync(): Promise<File | null> {
    this.state = 'active';
    this.controller = new AbortController();
    this.file.create({ overwrite: true, intermediates: true });
    const handle = this.file.open(FileMode.Truncate);
    try {
      await transferBody(this.url, bytes => handle.writeBytes(bytes), {
        signal: this.controller.signal, maxBytes: this.options.maxBytes,
        headers: info => { this.contentType = info.contentType; this.expectedBytes = info.expectedBytes; },
        progress: (bytesWritten, totalBytes) => this.options.onProgress?.({ bytesWritten, totalBytes }),
      });
      if (this.controller.signal.aborted) return null;
      this.state = 'completed';
      return this.file;
    } catch (e) {
      if (this.status() === 'paused') return null;
      if (this.status() !== 'cancelled') this.state = 'error';
      throw e;
    } finally { handle.close(); }
  }
  resumeAsync(): Promise<File | null> { return this.downloadAsync(); }
  private status(): SafeTransfer['state'] { return this.state; }
  pause(): void { this.state = 'paused'; this.controller.abort(); }
  cancel(): void { this.state = 'cancelled'; this.controller.abort(); }
  release(): void { this.controller.abort(); }
}
