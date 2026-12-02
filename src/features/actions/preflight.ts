// Create-playlist preflight (prior-art a.10 "Create", parity W08): every distinct requested song id
// is checked against the target server before anything is written, including ids the local index
// still knows (they may have been deleted or belong to a library this account no longer sees).
// Pure (injected API) so it is bun-testable.

export interface PreflightApi {
  /** The song, or null when the server says it does not exist. Transport failures reject. */
  getSong(id: string): Promise<{ id: string; isDir?: boolean } | null | undefined>;
  /** One page of every song visible to this account (`search3` with an empty query). */
  songPage(offset: number, count: number): Promise<{ id: string; isDir?: boolean }[]>;
}

export type PreflightResult = { ok: true } | { ok: false; missing: string[] } | { ok: false; error: unknown };

/** Up to this many distinct ids are checked one by one; larger sets page through the catalog. */
export const PER_SONG_LIMIT = 40;
export const PAGE_SIZE = 2000;
const CONCURRENCY = 6;

async function checkEach(api: PreflightApi, ids: readonly string[]): Promise<{ missing: string[] }> {
  const missing: string[] = [];
  let cursor = 0;
  let failed = false;
  const workers = Array.from({ length: Math.min(CONCURRENCY, ids.length) }, async () => {
    while (!failed && cursor < ids.length) {
      const id = ids[cursor++];
      try {
        const s = await api.getSong(id);
        if (!s || s.isDir || s.id !== id) missing.push(id);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  });
  await Promise.all(workers);
  return { missing };
}

export async function preflightSongIds(api: PreflightApi, songIds: readonly string[]): Promise<PreflightResult> {
  const unique = [...new Set(songIds)];
  if (unique.length === 0) return { ok: true };
  try {
    let pending = unique;
    if (unique.length > PER_SONG_LIMIT) {
      // Page the account's whole catalog once instead of thousands of getSong calls.
      const want = new Set(unique);
      for (let offset = 0; want.size > 0; offset += PAGE_SIZE) {
        const page = await api.songPage(offset, PAGE_SIZE);
        for (const s of page) if (!s.isDir) want.delete(s.id);
        // A single parallel wave can verify the last few ids directly, even in a huge library.
        if (page.length < PAGE_SIZE || want.size <= CONCURRENCY) break;
      }
      pending = unique.filter((id) => want.has(id));
    }
    // Anything not seen (or every id of a small set) is asked for directly.
    const { missing } = pending.length ? await checkEach(api, pending) : { missing: [] };
    return missing.length ? { ok: false, missing } : { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
}
