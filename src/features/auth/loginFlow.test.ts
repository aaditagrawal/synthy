import { describe, expect, test } from 'bun:test';

import { runLogin, START_FAILED_MESSAGE, stageLabel, type LoginFlowDeps } from './loginFlow';

type Acc = { id: string; baseUrl: string };

function deps(over: Partial<LoginFlowDeps<Acc>> = {}) {
  const log: string[] = [];
  const d: LoginFlowDeps<Acc> = {
    probeServer: async (url) => {
      log.push(`probe:${url}`);
      return { ok: true, type: 'navidrome', normalizedUrl: 'http://host:4533' };
    },
    login: async (url, user, pass) => {
      log.push(`login:${url}:${user}:${pass.length}`);
      return { id: 'acc', baseUrl: url };
    },
    signIn: async (a) => {
      log.push(`signIn:${a.id}`);
    },
    startAccount: async (id) => {
      log.push(`start:${id}`);
      return { status: 'signedIn' };
    },
    friendlyMessage: (e, name) => `${(e as Error).message} @ ${name}`,
    onStage: (s) => log.push(`stage:${s}`),
    ...over,
  };
  return { d, log };
}

const fields = { server: ' host:4533 ', username: ' me ', password: 'pw' };

describe('runLogin', () => {
  test('happy path runs in order with normalized URL and trimmed username', async () => {
    const { d, log } = deps();
    const out = await runLogin(fields, d);
    expect(out).toEqual({ ok: true, account: { id: 'acc', baseUrl: 'http://host:4533' } });
    expect(log).toEqual([
      'stage:probing',
      'probe:host:4533',
      'stage:signingIn',
      'login:http://host:4533:me:2',
      'signIn:acc',
      'stage:starting',
      'start:acc',
    ]);
  });

  test('field errors short-circuit before network', async () => {
    const { d, log } = deps();
    const out = await runLogin({ server: '', username: '', password: '' }, d);
    expect(out.ok).toBe(false);
    expect('fieldErrors' in out).toBe(true);
    expect(log).toEqual([]);
  });

  test('probe failure uses the probe message or the reach copy', async () => {
    const { d } = deps({ probeServer: async () => ({ ok: false, normalizedUrl: '' }) });
    const out = await runLogin(fields, d);
    expect(out).toEqual({
      ok: false,
      stage: 'probing',
      message: 'Unable to reach host:4533. Check the server address and connection.',
    });
    const { d: d2 } = deps({ probeServer: async () => ({ ok: false, normalizedUrl: '', error: 'Not a music server.' }) });
    expect(await runLogin(fields, d2)).toEqual({ ok: false, stage: 'probing', message: 'Not a music server.' });
  });

  test('login errors are mapped with the server name; signIn is not called', async () => {
    const { d, log } = deps({
      login: async () => {
        throw new Error('rejected');
      },
    });
    expect(await runLogin(fields, d)).toEqual({ ok: false, stage: 'signingIn', message: 'rejected @ host:4533' });
    expect(log.some((l) => l.startsWith('signIn'))).toBe(false);
  });

  test('service start failure is reported', async () => {
    const { d } = deps({ startAccount: async () => ({ status: 'error' }) });
    expect(await runLogin(fields, d)).toEqual({ ok: false, stage: 'starting', message: START_FAILED_MESSAGE });
  });

  test('stage labels', () => {
    expect(stageLabel(null)).toBe('Log In');
    expect(stageLabel('probing')).toBe('Checking server…');
  });
});
