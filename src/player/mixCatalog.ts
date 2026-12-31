// Cache radio and autoplay metadata until a library change. Patch individual play counts in place.
// Offline availability comes from the live download index.
import { hasDb, subscribe as subscribeTables, type TableName } from '../db/core';
import { onPlayBumped as onPlayBumpedRepo, type PlayBumpListener } from '../db/repo/annotations';
import { allSongsForMix } from '../db/repo/songs';
import type { MixTrack } from '../mixes/types';

export interface MixCatalogDeps {
  load(): Promise<MixTrack[]>;
  subscribe(tables: readonly TableName[], cb: () => void): () => void;
  onPlayBumped(listener: PlayBumpListener): () => void;
  ready(): boolean;
}

const defaultDeps: MixCatalogDeps = {
  load: allSongsForMix,
  subscribe: subscribeTables,
  onPlayBumped: onPlayBumpedRepo,
  ready: hasDb,
};

/** `t` after one more play at `iso` (the same rule as annotations.bumpPlay). */
export function withPlay(t: MixTrack, iso: string): MixTrack {
  const at = Date.parse(iso);
  const later = Number.isFinite(at) && (t.playedAt === null || t.playedAt < at);
  return { ...t, playCount: t.playCount + 1, playedAt: later ? at : t.playedAt };
}

interface Entry {
  promise: Promise<Map<string, MixTrack>>;
  stale: boolean;
  release(): void;
}

export class MixCatalogCache {
  private entry: Entry | null = null;
  /** Library reads started (for tests and diagnostics). */
  loads = 0;

  constructor(private readonly deps: MixCatalogDeps = defaultDeps) {}

  get(): Promise<Map<string, MixTrack>> {
    if (this.entry && !this.entry.stale) return this.entry.promise;
    this.entry?.release();
    this.loads++;
    const promise = (async () => {
      if (!this.deps.ready()) return new Map<string, MixTrack>();
      try {
        const rows = await this.deps.load();
        return new Map<string, MixTrack>(rows.map((r) => [r.id, r]));
      } catch {
        return new Map<string, MixTrack>();
      }
    })();
    let offTables: (() => void) | null = null;
    let offPlays: (() => void) | null = null;
    const entry: Entry = {
      promise,
      stale: false,
      release: () => {
        offTables?.();
        offPlays?.();
        offTables = offPlays = null;
      },
    };
    this.entry = entry;
    offTables = this.deps.subscribe(['songs'], () => {
      entry.stale = true;
      entry.release();
    });
    offPlays = this.deps.onPlayBumped((songId, iso) => {
      void promise.then((map) => {
        if (entry.stale) return;
        const t = map.get(songId);
        // A new object, not a mutation: mix profiles are memoized per track object.
        if (t) map.set(songId, withPlay(t, iso));
      });
    });
    return promise;
  }

  /** Drops the cached catalog (the next `get` reloads it). */
  clear(): void {
    this.entry?.release();
    this.entry = null;
  }
}
