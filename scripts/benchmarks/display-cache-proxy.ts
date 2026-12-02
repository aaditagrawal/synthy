// Run the disposable Navidrome fixture on loopback port 4546, then start this with Bun.
// Point the QA emulator at http://10.0.2.2:4545. Only the folder-list read is delayed.
import { createServer, request } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

// Optional Home scenario: first-sync catalog reads and the random shelf return 503.
const interruptFirstSync = process.env.INTERRUPT_FIRST_SYNC === '1';
const latency = Number(process.env.FOLDER_LATENCY_MS ?? 900);
if (!Number.isSafeInteger(latency) || latency < 0 || latency > 10_000) {
  throw new Error('FOLDER_LATENCY_MS must be an integer between 0 and 10000.');
}

createServer((incoming, outgoing) => {
  const path = incoming.url ?? '/';
  if (!path.startsWith('/') || path.startsWith('//')) {
    outgoing.writeHead(400).end();
    return;
  }
  if (interruptFirstSync) {
    const route = new URL(path, 'http://127.0.0.1:4546');
    const method = route.pathname.split('/').pop()?.replace(/\.view$/, '');
    if (method === 'search3' || (method === 'getAlbumList2' && route.searchParams.get('type') === 'random')) {
      console.error(JSON.stringify({ interrupted: method, status: 503 }));
      outgoing.writeHead(503).end();
      return;
    }
  }
  const folder = /^\/rest\/getMusicFolders(?:\.view)?(?:\?|$)/.test(path);
  const started = Date.now();
  // Log timing and payload size only. Subsonic query strings contain credentials.
  const upstream = request({
    hostname: '127.0.0.1', port: 4546, path, method: incoming.method,
    headers: { ...incoming.headers, host: '127.0.0.1:4546' },
  }, async response => {
    if (folder) await delay(latency);
    if (outgoing.destroyed) { response.destroy(); return; }
    outgoing.writeHead(response.statusCode ?? 502, response.headers);
    let bytes = 0;
    if (folder) {
      response.on('data', chunk => { bytes += chunk.length; });
      outgoing.on('finish', () => console.log(JSON.stringify({
        method: 'getMusicFolders', started, elapsedMs: Date.now() - started, status: response.statusCode, bytes,
      })));
    }
    response.on('error', () => outgoing.destroy());
    response.pipe(outgoing);
  });
  upstream.on('error', () => {
    if (!outgoing.headersSent) outgoing.writeHead(502);
    outgoing.end();
  });
  outgoing.on('close', () => upstream.destroy());
  incoming.pipe(upstream);
}).listen(4545, '127.0.0.1');
