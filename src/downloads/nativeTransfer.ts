import { File, type DownloadProgress, type DownloadTask } from 'expo-file-system';

/** Only constructed after the session's stream/download GET probes pass. No headers, cookies or POST body. */
export class NativeTransfer {
  contentType = '';
  expectedBytes: number | null = null;
  private readonly task: DownloadTask;

  constructor(url: string, file: File, options: { onProgress?: (p: DownloadProgress) => void } = {}) {
    this.task = File.createDownloadTask(url, file, { sessionType: 'background', onProgress: p => {
      // SDK emits a synthetic final total equal to file.size. Preserve the first server total.
      if (p.totalBytes > 0 && this.expectedBytes === null) this.expectedBytes = p.totalBytes;
      options.onProgress?.(p);
    } });
  }
  get state() { return this.task.state; }
  downloadAsync(): Promise<File | null> { return this.task.downloadAsync(); }
  resumeAsync(): Promise<File | null> { return this.task.resumeAsync(); }
  pause(): void { this.task.pause(); }
  cancel(): void { this.task.cancel(); }
  release(): void { this.task.release(); }
}
