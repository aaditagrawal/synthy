/** Loopback-only fixture-media proxy. Native decoder benchmark, not a Navidrome API timing. */
import { Database } from 'bun:sqlite';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { resolve, sep } from 'node:path';
const db = new Database('/tmp/shear-nd-data/navidrome.db', { readonly: true });
const song = db.query<{ path: string; duration: number; size: number }, []>(
  "SELECT path,duration,size FROM media_file WHERE suffix='flac' AND size BETWEEN 10000000 AND 40000000 AND duration>90 LIMIT 1"
).get();
db.close();
if (!song) throw new Error('Representative fixture FLAC is missing');
const root = '/media/storage/content/music';
const path = resolve(root, song.path.replace(/^\/music\//, ''));
if (!path.startsWith(root + sep)) throw new Error('Fixture path is outside its read-only music mount');
const audio = new Uint8Array(await Bun.file(path).arrayBuffer());
if (audio.length !== song.size) throw new Error('Fixture file size mismatch');
const bytesPerSec = 10_000_000 / 8;
let stats = { requests: 0, rangeRequests: 0, bytes: 0, targets: 0, ranges: [] as string[] };
createServer(async (req, res) => {
  const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
  if (path === '/stats') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(stats)); return; }
  if (path === '/reset' && req.method === 'POST') {
    stats = { requests: 0, rangeRequests: 0, bytes: 0, targets: 0, ranges: [] };
    res.end('{}'); return;
  }
  if (path === '/redirect') { res.writeHead(302, { Location: 'http://127.0.0.1:47891/target' }); res.end(); return; }
  if (path === '/target') stats.targets++;
  if (path !== '/media') { res.writeHead(404); res.end(); return; }
  const range = req.headers.range;
  const match = range ? /^bytes=(\d+)-(\d*)$/.exec(range) : null;
  const start = match ? Number(match[1]) : 0;
  const end = match?.[2] ? Math.min(Number(match[2]), audio.length - 1) : audio.length - 1;
  if (start > end || start >= audio.length) { res.writeHead(416, { 'Content-Range': `bytes */${audio.length}` }); res.end(); return; }
  const current = stats;
  res.writeHead(match ? 206 : 200, {
    'Content-Type': 'audio/flac', 'Accept-Ranges': 'bytes', 'Content-Length': String(end - start + 1),
    ...(match ? { 'Content-Range': `bytes ${start}-${end}/${audio.length}` } : {}),
  });
  if (req.method === 'HEAD') { res.end(); return; }
  current.requests++; current.ranges.push(range ?? 'full'); if (range) current.rangeRequests++;
  let cursor = start; const began = performance.now();
  try {
    while (cursor <= end && !res.destroyed) {
      const stop = Math.min(cursor + 16384, end + 1);
      await Bun.sleep(Math.max(0, 40 + (stop - start) / bytesPerSec * 1000 - (performance.now() - began)));
      if (res.destroyed) break;
      const writable = res.write(audio.subarray(cursor, stop));
      current.bytes += stop - cursor; cursor = stop;
      if (!writable) await Promise.race([once(res, 'drain'), once(res, 'close')]);
    }
    res.end();
  } catch { res.destroy(); }
}).listen(47891, '127.0.0.1');
console.log(JSON.stringify({ ready: true, fileBytes: audio.length, durationSec: song.duration, linkMbit: 10, requestLatencyMs: 40 }));
