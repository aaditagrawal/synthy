import { afterEach, expect, test } from 'bun:test';
import { SubsonicClient } from '../api/client';
import type { Account } from '../api/types';
import { updateNetworkPolicy } from '../api/networkPolicy';
import { DisplayRead } from './displayRead';

afterEach(() => updateNetworkPolicy({ connected: true, offlineMode: false }));

test('cold, warm, restarted, conditional, changed and failed reads against a local HTTP server', async () => {
  let requests = 0, bodyBytes = 0, version = 'one', status = 200, policy = 'private';
  let beforeResponse: (() => Promise<void>) | undefined;
  const validators: (string | null)[] = [];
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
    requests++;
    validators.push(req.headers.get('if-none-match'));
    await beforeResponse?.();
    if (status !== 200) return new Response(null, { status });
    const headers = { etag: '"' + version + '"', 'cache-control': policy };
    if (validators.at(-1) === headers.etag) return new Response(null, { status: 304, headers });
    const body = JSON.stringify({ 'subsonic-response': { status: 'ok', version: '1.16.1', title: version } });
    bodyBytes += body.length;
    return new Response(body, { headers });
  } });
  try {
    const account: Account = { id: 'one', baseUrl: server.url.origin, username: 'test', salt: 'salt', token: 'private-token',
      serverType: 'navidrome', serverVersion: '1', openSubsonic: true, extensions: {} };
    const client = new SubsonicClient(account);
    const disk = new Map<string, string>();
    const storage = { getSync: (k: string) => disk.get(k) ?? null, setSync: (k: string, v: string) => { disk.set(k,v); },
      removeSync: (k: string) => { disk.delete(k); } };
    const create = (scope = 'one') => new DisplayRead(storage, 'entry', scope, 60_000, env => {
      if (typeof env.title !== 'string') throw Error('Invalid response');
      return env.title;
    }, (v): v is string => typeof v === 'string', (old, signal) => client.displayMetadata('getMusicFolders', {}, old, signal));
    const first = create();
    await Promise.all([first.refresh(), first.refresh()]);
    expect(requests).toBe(1);
    expect(disk.get('entry')).not.toContain(account.token);
    const restarted = create();
    expect(restarted.snapshot().value).toBe('one');
    expect(create('different folder').snapshot().value).toBeNull();
    await restarted.refresh();
    expect(requests).toBe(1);
    const bytes = bodyBytes;
    await restarted.refresh(true);
    expect(validators).toEqual([null, '"one"']);
    expect(bodyBytes).toBe(bytes);
    version = 'two';
    await restarted.refresh(true);
    expect(create().snapshot().value).toBe('two');
    updateNetworkPolicy({ connected: false });
    await restarted.refresh(true);
    expect(requests).toBe(3);
    updateNetworkPolicy({ connected: true });
    status = 503;
    await restarted.refresh(true);
    expect(requests).toBe(5);
    expect(restarted.snapshot().value).toBe('two');
    expect(create().snapshot().value).toBe('two');
    status = 200;
    let release!: () => void;
    let started!: () => void;
    const starting = new Promise<void>(r => { started = r; });
    beforeResponse = () => new Promise(r => { release = r; started(); });
    const pending = restarted.refresh(true);
    await starting;
    restarted.clear();
    disk.clear();
    release();
    await pending;
    expect(disk.size).toBe(0);
    beforeResponse = undefined;
    policy = 'no-store';
    await restarted.refresh(true);
    expect(restarted.snapshot().value).toBe('two');
    expect(create().snapshot().value).toBeNull();
    policy = 'private';
    await restarted.refresh(true);
    status = 403;
    await restarted.refresh(true);
    expect(restarted.snapshot().value).toBeNull();
    expect(create().snapshot().value).toBeNull();
  } finally { server.stop(true); }
});
