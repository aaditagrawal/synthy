/** Disposable Navidrome fixture only. Run: bun src/player/liveCheck.ts
 * Credentials stay in memory and are loaded from /tmp/shear-nd-test.env. No native/React imports.
 */
import { createHash, randomBytes } from 'node:crypto';
import { login } from '../api/authCore';
import { SubsonicClient } from '../api/client';

let stage = 'fixture configuration';

function fixtureEnvironment(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const match = /^(?:export\s+)?(ND_TEST_URL|ND_TEST_USER|ND_TEST_PASSWORD)=(.*)$/.exec(line.trim());
    if (!match) continue;
    const value = match[2];
    result[match[1]] = /^(['"]).*\1$/.test(value) ? value.slice(1, -1) : value;
  }
  return result;
}

async function main(): Promise<void> {
  const env = fixtureEnvironment(await Bun.file('/tmp/shear-nd-test.env').text());
  // A hard-coded destination gate prevents an environment typo from touching the real server.
  if (env.ND_TEST_URL !== 'http://127.0.0.1:4545') throw new Error('fixture destination mismatch');
  if (!env.ND_TEST_USER || !env.ND_TEST_PASSWORD) throw new Error('fixture credentials missing');
  const clientName = 'beatly-player-check';
  stage = 'login';
  const account = await login({
    fetchImpl: fetch,
    randomSalt: () => randomBytes(16).toString('hex'),
    sha256Hex: async (s) => createHash('sha256').update(s).digest('hex'),
    clientName,
  }, env.ND_TEST_URL, env.ND_TEST_USER, env.ND_TEST_PASSWORD);
  const client = new SubsonicClient(account, { clientName });
  stage = 'catalog';
  const songs = (await client.search3('', { artistCount: 0, albumCount: 0, songCount: 80 })).song;
  const track = songs.find((s) => (s.duration ?? 0) > 30);
  const other = songs.find((s) => s.id !== track?.id);
  if (!track || !other) throw new Error('fixture has insufficient tracks');
  const checks: Record<string, unknown> = {};
  const waitForCount = async (expected: number) => {
    let actual = 0;
    for (let i = 0; i < 20; i++) {
      actual = (await client.getSong(track.id, { dedupe: false })).playCount ?? 0;
      if (actual === expected) return actual;
      await Bun.sleep(100);
    }
    return actual;
  };
  stage = 'getLyricsBySongId';
  const lyrics = await client.getLyricsBySongId(track.id);
  checks.getLyricsBySongId = { ok: true, documents: lyrics.length };
  // Subsonic duration is whole seconds; Navidrome's internal duration can include a fractional second.
  const positionMs = Math.ceil(Math.min(((track.duration ?? 0) + 1) * 500, 240_000));
  stage = 'reportPlayback';
  const beforeReports = (await client.getSong(track.id, { dedupe: false })).playCount ?? 0;
  await client.reportPlayback({ mediaId: track.id, positionMs: 0, state: 'starting' });
  await client.reportPlayback({ mediaId: track.id, positionMs: 1_000, state: 'playing' });
  await client.reportPlayback({ mediaId: track.id, positionMs: positionMs, state: 'stopped' });
  const afterReports = await waitForCount(beforeReports + 1);
  if (afterReports !== beforeReports + 1) {
    const playing = await client.getNowPlaying();
    console.log(JSON.stringify({ check: 'reportPlayback', beforeCount: beforeReports, afterCount: afterReports,
      nowPlaying: playing.filter((s) => s.id === track.id).map((s) => ({ state: s.state, positionMs: s.positionMs })), duration: track.duration, positionMs }));
    throw new Error('reportPlayback count mismatch');
  }
  checks.reportPlayback = { ok: true, states: ['starting', 'playing', 'stopped'], playCountDelta: afterReports - beforeReports };
  stage = 'scrobble submission';
  await client.scrobble([{ id: track.id, time: Date.now() - 600_000 }], true);
  const afterSubmission = await waitForCount(afterReports + 1);
  if (afterSubmission !== afterReports + 1) throw new Error('scrobble count mismatch');
  checks.scrobble = { ok: true, submission: true, playCountDelta: afterSubmission - afterReports };

  // Both queue endpoint families share the account queue. Restore exactly the prior queue in finally.
  stage = 'play queue round trip';
  const previous = await client.getPlayQueueByIndex();
  try {
    const ids = [track.id, other.id, track.id];
    await client.savePlayQueueByIndex(ids, 2, 12_345);
    const queue = await client.getPlayQueueByIndex();
    if (!queue || JSON.stringify(queue.entry.map((s) => s.id)) !== JSON.stringify(ids)
      || queue.currentIndex !== 2 || queue.position !== 12_345) throw new Error('queue round trip mismatch');
    checks.playQueueByIndex = { ok: true, entries: queue.entry.length, duplicatesPreserved: true, currentIndex: queue.currentIndex, positionMs: queue.position };
  } finally {
    const entries = previous?.entry ?? [];
    await client.savePlayQueueByIndex(entries.map((s) => s.id),
      entries.length ? Math.max(0, Math.min(previous?.currentIndex ?? 0, entries.length - 1)) : 0,
      previous?.position ?? 0);
  }
  stage = 'getSimilarSongs2';
  const similar = await client.getSimilarSongs2(track.id, 30);
  if (!similar.every((s) => typeof s.id === 'string' && s.id.length > 0)) throw new Error('similar response malformed');
  checks.getSimilarSongs2 = { ok: true, songs: similar.length };
  console.log(JSON.stringify({ fixture: 'http://127.0.0.1:4545', serverVersion: account.serverVersion, checks }, null, 2));
}

if (import.meta.main) {
  main().catch(() => {
    // Never print a transport error, URL, request, credential, or response body.
    console.error(`Player fixture check failed during ${stage}. No credentials were logged.`);
    process.exitCode = 1;
  });
}
