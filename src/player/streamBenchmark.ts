/** Host decoder benchmark, not device acceptance. bun src/player/streamBenchmark.ts
 * Only the disposable :4545 fixture is allowed. Credentials and signed URLs never enter stdout or argv.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { login } from '../api/authCore';
import { SubsonicClient } from '../api/client';
import { guardedFetch } from '../api/transport';
import { streamUrl, downloadUrl } from '../api/urls';
import { MediaVerification } from '../downloads/mediaVerificationCore';
import { validAudioSample } from '../downloads/audioValidation';

async function firstPcm(input: string, seekSec = 0): Promise<number> {
  const start = performance.now();
  const args = ['ffmpeg', '-nostdin', '-v', 'error', ...(seekSec ? ['-ss', String(seekSec)] : []),
    '-i', input, '-vn', '-t', '0.05', '-f', 's16le', '-acodec', 'pcm_s16le', 'pipe:1'];
  const child = Bun.spawn(args, { stdout: 'pipe', stderr: 'pipe' });
  const reader = child.stdout.getReader();
  const err = new Response(child.stderr).text();
  const first = await reader.read();
  const ms = performance.now() - start;
  if (first.done || !first.value.length) { child.kill(); await err; throw new Error('host decoder produced no audio'); }
  await reader.cancel();
  child.kill(); await child.exited; await err;
  return ms;
}

async function main(): Promise<void> {
  const env: Record<string, string> = {};
  for (const line of (await Bun.file('/tmp/shear-nd-test.env').text()).split('\n')) {
    const m = /^(?:export\s+)?(ND_TEST_URL|ND_TEST_USER|ND_TEST_PASSWORD)=(.*)$/.exec(line.trim());
    if (m) env[m[1]] = /^(['"]).*\1$/.test(m[2]) ? m[2].slice(1, -1) : m[2];
  }
  if (env.ND_TEST_URL !== 'http://127.0.0.1:4545') throw new Error('fixture destination mismatch');
  const clientName = 'beatly-stream-benchmark';
  const account = await login({ fetchImpl: fetch, clientName, randomSalt: () => randomBytes(16).toString('hex'),
    sha256Hex: async text => createHash('sha256').update(text).digest('hex') }, env.ND_TEST_URL, env.ND_TEST_USER, env.ND_TEST_PASSWORD);
  const client = new SubsonicClient(account, { clientName });
  const catalog = (await client.search3('', { songCount: 500, albumCount: 0, artistCount: 0 })).song;
  const song = catalog.find(s => s.suffix === 'flac' && (s.size ?? 0) >= 10_000_000 && (s.size ?? 0) <= 40_000_000);
  if (!song) throw new Error('no representative FLAC');
  const mediaUrl = streamUrl(account, song.id, { kind: 'original' }, { clientName });
  const directory = await mkdtemp(join(tmpdir(), 'beatly-stream-benchmark-'));
  const file = join(directory, 'original.flac');
  let bytesPerSec = Infinity;
  let rangeRequests = 0;
  const proxy = Bun.serve({ hostname: '127.0.0.1', port: 0, idleTimeout: 120, async fetch(req) {
    const abort = new AbortController();
    const signalAbort = () => abort.abort(); req.signal.addEventListener('abort', signalAbort);
    const range = req.headers.get('range');
    if (range) rangeRequests++;
    const remoteUrl = new URL(req.url).pathname === '/download' ? downloadUrl(account, song.id, { kind: 'original' }, clientName) : mediaUrl;
    const upstream = await guardedFetch(remoteUrl, { signal: abort.signal, headers: range ? { Range: range } : undefined });
    const reader = upstream.body!.getReader();
    const start = performance.now(); let sent = 0;
    const finish = () => { abort.abort(); req.signal.removeEventListener('abort', signalAbort); };
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const chunk = await reader.read();
          if (chunk.done) { finish(); controller.close(); return; }
          // Split upstream chunks so cancellation and the 10 Mbit/s pacing remain responsive.
          for (let offset = 0; offset < chunk.value.length; offset += 16_384) {
            if (abort.signal.aborted) throw new Error('cancelled');
            const part = chunk.value.slice(offset, offset + 16_384);
            sent += part.length;
            const wait = sent / bytesPerSec * 1000 - (performance.now() - start);
            if (wait > 0) await Bun.sleep(wait);
            controller.enqueue(part);
          }
        } catch { finish(); controller.error(new Error('proxy transfer stopped')); }
      },
      async cancel() { finish(); await reader.cancel().catch(() => undefined); },
    });
    return new Response(body, { status: upstream.status, headers: upstream.headers });
  } });
  const results: unknown[] = [];
  try {
    for (const rate of ['unthrottled', '10 Mbit/s'] as const) {
      bytesPerSec = rate === 'unthrottled' ? Infinity : 10_000_000 / 8;
      const trials: unknown[] = [];
      for (let i = 0; i < 3; i++) {
        const seekSec = Math.floor((song.duration ?? 120) * 0.6);
        rangeRequests = 0;
        const directStart = performance.now();
        const verifier = new MediaVerification(guardedFetch);
        if (!await verifier.verify('fixture', [new URL('/stream', proxy.url).toString(), new URL('/download', proxy.url).toString()])) throw new Error('fixture media verification failed');
        const verificationMs = performance.now() - directStart;
        const directPcmMs = await firstPcm(proxy.url.toString());
        const directReadyMs = verificationMs + directPcmMs;
        const beforeSeekRanges = rangeRequests;
        const directSeekMs = await firstPcm(proxy.url.toString(), seekSec);
        const seekRangeRequests = rangeRequests - beforeSeekRanges;
        const start = performance.now();
        const response = await guardedFetch(proxy.url.toString());
        const bytes = new Uint8Array(await response.arrayBuffer());
        const lengthHeader = response.headers.get('content-length');
        const expected = lengthHeader ? Number(lengthHeader) : song.size;
        const audioValid = await validAudioSample(async (at, n) => bytes.slice(at, at + n), bytes.length);
        if (bytes.length !== expected || !audioValid) {
          console.log(JSON.stringify({ validation: { actualBytes: bytes.length, expectedBytes: expected, audioValid,
            status: response.status, contentType: response.headers.get('content-type') } }));
          throw new Error('staged validation failed');
        }
        await Bun.write(file, bytes);
        const stageMs = performance.now() - start;
        const localPcmMs = await firstPcm(file);
        const stagedReadyMs = stageMs + localPcmMs;
        const stagedSeekMs = await firstPcm(file, seekSec);
        const trial = { rate, trial: i + 1, verificationMs, directPcmMs, directReadyMs, directSeekMs, stagedReadyMs, stageMs, localPcmMs,
          stagedSeekMs, bytes: bytes.length, seekSec, rangeRequests: seekRangeRequests };
        trials.push(trial); console.log(JSON.stringify(trial));
      }
      results.push({ rate, trials });
    }
    console.log(JSON.stringify({ method: 'host FFmpeg first decoded PCM bytes; not expo-audio/native/device timing',
      serverVersion: account.serverVersion, songId: song.id, suffix: song.suffix, size: song.size, durationSec: song.duration, results }));
  } finally {
    proxy.stop(true); await rm(directory, { recursive: true, force: true });
  }
}
if (import.meta.main) main().catch((e: unknown) => {
  const known = ['fixture destination mismatch', 'no representative FLAC', 'fixture media verification failed', 'host decoder produced no audio', 'staged validation failed'];
  const reason = e instanceof Error && known.includes(e.message) ? e.message : 'fixture request or decoder failed';
  console.error(`Streaming benchmark failed: ${reason}. No URLs or credentials logged.`); process.exitCode = 1;
});
