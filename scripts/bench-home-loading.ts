// Matched host SQLite/JS data loading. This does not measure phone launch or frames.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { detachCurrentDb, invalidate, setCurrentDb } from '../src/db/core';
import { listenEvents } from '../src/db/repo/history';
import { CONNECTION_PRAGMAS, migrate } from '../src/db/schema';
import { runSync } from '../src/db/syncEngine';
import { createBunDb } from '../src/db/testing/bunSqlite';
import { fakeClient, makeLibrary } from '../src/db/testing/fakeServer';
import { loadMixInput } from '../src/features/home/mixInput';
import { notPlayedLately } from '../src/mixes/shelves';

const arg = (name: string) => process.argv.find(v => v.startsWith(`--${name}=`))?.slice(name.length + 3);
const baseline = arg('baseline-root');
if (!baseline) throw new Error('Pass --baseline-root=/path/to/baseline-checkout');
const baselineRoot = resolve(baseline);
const original: typeof import('../src/db/repo/songs') = await import(resolve(baselineRoot, 'src/db/repo/songs.ts'));
const originalCore: typeof import('../src/db/core') = await import(resolve(baselineRoot, 'src/db/core.ts'));
const samples = Number(arg('samples') ?? 21);
const results = [];
const median = (values: number[]) => [...values].sort((a,b) => a-b)[Math.floor(values.length/2)];
for (const size of (arg('sizes') ?? '2000,20000').split(',').map(Number)) {
  const conn = createBunDb();
  await conn.execAsync(CONNECTION_PRAGMAS); await migrate(conn);
  setCurrentDb(conn, 'loading-bench'); originalCore.setCurrentDb(conn, 'loading-bench');
  await runSync(conn, fakeClient(makeLibrary(size / 10, 10)).client);
  for (const events of [0, 2000]) {
    await conn.execAsync('DELETE FROM history; BEGIN');
    for (let i=0;i<events;i++) await conn.runAsync('INSERT INTO history(song_id,played_at,listened_ms,completed,skipped,end_reason) VALUES(?,?,?,?,?,?)',
      [`s${(i * 37) % size}`, Date.UTC(2026, 6, 1) + i * 1000, 60_000, 1, 0, 'ended']);
    await conn.execAsync('COMMIT');
    const daily = Array.from({length:10}, (_,i) => `s${i}`);
    const before = async () => {
      const [tracks, history] = await Promise.all([original.allSongsForMix(), listenEvents()]);
      return { tracks: tracks.map(r => ({...r, accountId:'loading-bench'})), history };
    };
    const after = () => loadMixInput(daily);
    invalidate('songs','history');
    await Promise.resolve(); // Table invalidations are delivered in a microtask.
    const reference = await before(); const candidate = await after();
    const ids = new Set([...daily, ...reference.history.filter(e => e.completed || e.listenedMs >= 30_000).map(e => e.trackId)]);
    assert.deepEqual(candidate.tracks.filter(t => ids.has(t.id)), reference.tracks.filter(t => ids.has(t.id)));
    assert.deepEqual(candidate.history, reference.history);
    assert.deepEqual(notPlayedLately(candidate.tracks,candidate.history),notPlayedLately(reference.tracks,reference.history));
    const timings = {before:[] as number[], after:[] as number[]};
    for (let round=-3;round<samples;round++) {
      for (const variant of round % 2 ? ['before','after'] as const : ['after','before'] as const) {
        invalidate('songs','history');
        await Promise.resolve();
        const start = performance.now(); await (variant === 'before' ? before() : after());
        if (round >= 0) timings[variant].push(performance.now()-start);
      }
    }
    results.push({songs:size, history:events, samples, beforeTracks:reference.tracks.length, afterTracks:candidate.tracks.length,
      beforeMedianMs:median(timings.before), afterMedianMs:median(timings.after), timings});
  }
  await detachCurrentDb(); await originalCore.detachCurrentDb(); await conn.closeAsync();
}
const report = {runtime:`Bun ${Bun.version}, host SQLite, cold JS input cache with warm database pages`, baselineRoot,
  scope:'Saved daily Home input loading; no phone startup claim', results};
if (arg('out')) await Bun.write(arg('out')!, JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({...report,results:results.map(({timings:_,...r})=>r)},null,2));
