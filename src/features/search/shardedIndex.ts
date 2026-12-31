// Fuzzy catalog index split into contiguous shards so building and searching never hold the JS thread
// for long (performance-r1 PERF-01). Pure TS, no React Native imports.
//
// Each shard is an ordinary FuzzyIndex over a slice of the catalog. A document's fuzzy score depends only
// on its own fields, and FuzzyIndex ranks by (tier, score, catalog position), so merging every shard's
// per-kind top-K by (tier, score, offset + position) gives exactly the single-index result. Shards are
// built one task at a time with a time budget between yields; a shard's lazy fuzzy dictionary is built
// on its first fuzzy query, so the first typo query is split across tasks too.
//
// Rebuilds reuse a previous shard whose documents are textually identical (same ids, kinds and fields
// in the same order), so play counts, ratings or download membership changing a catalog table cost a
// re-read and a string comparison, not a rebuild.

import { FuzzyIndex, FuzzyQueryMemo, type SearchDoc, type SearchHit, type SearchKind } from '@/search/fuzzy';

export interface Shard {
  /** Catalog position of the shard's first document. */
  offset: number;
  /** Exact text of the shard's documents; equal keys mean an identical index. */
  key: string;
  idx: FuzzyIndex;
}

export interface TaskControl {
  signal?: AbortSignal;
  /** Gives the event loop a turn (default: a zero timeout). Injected by tests. */
  yieldToHost?: () => Promise<void>;
  /** Work allowed between yields, ms (default 4); a task runs at most this plus one shard. */
  budgetMs?: number;
  /** Clock (default performance.now / Date.now). Injected by tests. */
  now?: () => number;
}

export const SHARD_SIZE = 1000;
const DEFAULT_BUDGET_MS = 4;

const defaultYield = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const defaultNow = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

export function abortError(signal?: AbortSignal): Error {
  const reason: unknown = signal?.reason;
  if (reason instanceof Error) return reason;
  const e = new Error('Search was cancelled.');
  e.name = 'AbortError';
  return e;
}

/** Cooperative scheduler: call `step()` between units of work; it yields once the budget is spent. */
export function createTaskScheduler(c: TaskControl) {
  const yieldToHost = c.yieldToHost ?? defaultYield;
  const now = c.now ?? defaultNow;
  const budget = c.budgetMs ?? DEFAULT_BUDGET_MS;
  let started = now();
  const check = () => {
    if (c.signal?.aborted) throw abortError(c.signal);
  };
  return {
    check,
    async step(): Promise<void> {
      check();
      if (now() - started < budget) return;
      await yieldToHost();
      check();
      started = now();
    },
  };
}

function docKey(d: SearchDoc): string {
  return `${d.kind ?? ''}\u0001${d.id}\u0001${d.fields.join('\u0001')}`;
}

/**
 * Splits `docs` into shards of `shardSize`, yielding between shards. A previous shard with the same offset
 * and key is reused as is (with its built dictionary and query cache).
 */
export async function buildShards(
  docs: readonly SearchDoc[],
  opts: TaskControl & { shardSize?: number; previous?: readonly Shard[] | null } = {},
): Promise<Shard[]> {
  const size = Math.max(1, Math.floor(opts.shardSize ?? SHARD_SIZE));
  const previous = new Map((opts.previous ?? []).map((s) => [s.offset, s] as const));
  const tasks = createTaskScheduler(opts);
  const shards: Shard[] = [];
  for (let offset = 0; offset < docs.length; offset += size) {
    await tasks.step();
    const slice = docs.slice(offset, offset + size);
    const key = slice.map(docKey).join('\u0002');
    const old = previous.get(offset);
    shards.push(old && old.key === key ? old : { offset, key, idx: new FuzzyIndex(slice) });
  }
  tasks.check();
  return shards;
}

const compareHits = (a: SearchHit, b: SearchHit): number => a.tier - b.tier || b.score - a.score || a.position - b.position;

/** Merges shard hits (positions already global): best `limit` per kind, kinds in rank order. */
export function mergeShardHits(lists: readonly (readonly SearchHit[])[], limit: number): SearchHit[] {
  const byKind = new Map<SearchKind, SearchHit[]>();
  for (const list of lists)
    for (const h of list) {
      const bucket = byKind.get(h.kind);
      if (bucket) bucket.push(h);
      else byKind.set(h.kind, [h]);
    }
  const out: SearchHit[] = [];
  for (const bucket of byKind.values()) out.push(...bucket.sort(compareHits).slice(0, limit));
  return out.sort(compareHits);
}

/**
 * Fuzzy search over every shard with per-kind limits applied inside each shard and again on the merge,
 * yielding between shards and honouring `signal` (rejects with an AbortError).
 */
export async function searchShards(
  shards: readonly Shard[],
  query: string,
  opts: { kinds: readonly SearchKind[]; limit: number },
  control: TaskControl = {},
): Promise<SearchHit[]> {
  const tasks = createTaskScheduler(control);
  const lists: SearchHit[][] = [];
  // Shards repeat artist and album texts and words; each distinct one is scored once per query.
  const memo = new FuzzyQueryMemo();
  for (const shard of shards) {
    await tasks.step();
    const hits = shard.idx.findHits(query, { kinds: opts.kinds, perKind: true, limit: opts.limit, memo });
    lists.push(hits.map((h) => ({ ...h, position: h.position + shard.offset })));
  }
  tasks.check();
  return mergeShardHits(lists, opts.limit);
}

/** Builds every shard's lazy fuzzy dictionary ahead of the first typo query, one shard per task. */
export async function warmShards(shards: readonly Shard[], control: TaskControl = {}): Promise<void> {
  const tasks = createTaskScheduler(control);
  for (const shard of shards) {
    await tasks.step();
    // A two-letter probe takes the fuzzy path (dictionary build) without typo-distance work.
    shard.idx.findHits('qz', { limit: 1 });
  }
}
