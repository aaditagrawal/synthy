import type { ArtworkResponse } from '@/api/artwork';
import type { ArtworkRecord } from './repository';

export interface ArtworkProgress {
  checked: number;
  changed: number;
  failed: number;
  bytes: number;
  total: number;
  stopped: boolean;
}

export interface ArtworkDeps {
  current(): boolean;
  now(): number;
  revision(): string;
  hasFile(record: ArtworkRecord): boolean;
  fetch(record: ArtworkRecord, cached: boolean, signal: AbortSignal): Promise<ArtworkResponse>;
  digest(bytes: Uint8Array): Promise<string>;
  store(record: ArtworkRecord, bytes: Uint8Array, signal: AbortSignal): Promise<string>;
  save(record: ArtworkRecord): Promise<void>;
  publish(record: ArtworkRecord): void;
  yield(signal: AbortSignal): Promise<void>;
  progress(value: ArtworkProgress): void;
}

/** One request at a time on launch; explicit refresh permits two. No work runs on the render path. */
export async function checkArtwork(records: readonly ArtworkRecord[], deps: ArtworkDeps,
  opts: { signal: AbortSignal; background: boolean; maxBytes?: number }): Promise<ArtworkProgress> {
  const result: ArtworkProgress = { checked: 0, changed: 0, failed: 0, bytes: 0, total: records.length, stopped: false };
  let next = 0;
  const current = () => !opts.signal.aborted && deps.current();
  const report = () => deps.progress({ ...result });
  const worker = async () => {
    while (next < records.length && current()) {
      if (opts.background && result.bytes >= (opts.maxBytes ?? 4 * 1024 * 1024)) { result.stopped = true; break; }
      const record = records[next++];
      try {
        await deps.yield(opts.signal);
        if (!current()) break;
        const cached = deps.hasFile(record);
        const response = await deps.fetch(record, cached, opts.signal);
        if (!current()) break;
        let updated: ArtworkRecord = { ...record, etag: response.etag, lastModified: response.lastModified, checkedAt: deps.now() };
        let changed = false;
        if (!response.unchanged) {
          result.bytes += response.bytes.byteLength;
          const digest = await deps.digest(response.bytes);
          if (!current()) break;
          if (!cached || digest !== record.digest) {
            updated = { ...updated, revision: deps.revision(), digest };
            updated.fileName = await deps.store(updated, response.bytes, opts.signal);
            if (!current()) break;
            changed = true;
          }
        }
        await deps.save(updated);
        if (!current()) break;
        // A conditional hit only changes check metadata, not artwork shown by the UI or lock screen.
        if (changed) deps.publish(updated);
        if (changed) result.changed++;
        result.checked++;
        report();
      } catch {
        if (!current()) break;
        // A bad/missing server cover must not starve all later covers on every launch.
        await deps.save({ ...record, checkedAt: deps.now() }).catch(() => undefined);
        result.checked++;
        result.failed++;
        report();
      }
    }
  };
  report();
  const workers = await Promise.allSettled(Array.from({ length: opts.background ? 1 : 2 }, worker));
  const failedWorker = workers.find(value => value.status === 'rejected');
  if (failedWorker?.status === 'rejected') throw failedWorker.reason;
  if (!current() || next < records.length) result.stopped = true;
  report();
  return result;
}
