/**
 * Pure login orchestration (probe → login → signIn → start services). Dependencies are
 * injected so the sequencing and error copy are testable under `bun test`.
 */
import { serverDisplayName, validateLoginFields, type LoginFieldErrors, type LoginFields } from './form';

export type LoginStage = 'probing' | 'signingIn' | 'starting';

export interface ProbeOutcome {
  ok: boolean;
  type?: string;
  normalizedUrl: string;
  error?: string;
}

export interface LoginFlowDeps<A extends { id: string }> {
  probeServer(baseUrl: string): Promise<ProbeOutcome>;
  login(baseUrl: string, username: string, password: string): Promise<A>;
  signIn(account: A): Promise<void>;
  startAccount(accountId: string): Promise<{ status: 'signedIn' | 'signedOut' | 'error' }>;
  friendlyMessage(e: unknown, serverName?: string): string;
  onStage?(stage: LoginStage): void;
  signal?: { aborted: boolean };
}

export type LoginOutcome<A> =
  | { ok: true; account: A }
  | { ok: false; fieldErrors: LoginFieldErrors }
  | { ok: false; message: string; stage: LoginStage };

export const START_FAILED_MESSAGE = 'Signed in, but your library could not be opened on this device. Try again.';

export async function runLogin<A extends { id: string }>(
  fields: LoginFields,
  deps: LoginFlowDeps<A>,
): Promise<LoginOutcome<A>> {
  const fieldErrors = validateLoginFields(fields);
  if (fieldErrors) return { ok: false, fieldErrors };

  const name = serverDisplayName(fields.server);
  const username = fields.username.trim();

  deps.onStage?.('probing');
  let baseUrl: string;
  try {
    const probe = await deps.probeServer(fields.server.trim());
    if (!probe.ok) {
      return { ok: false, stage: 'probing', message: probe.error || `Unable to reach ${name}. Check the server address and connection.` };
    }
    baseUrl = probe.normalizedUrl;
  } catch (e) {
    return { ok: false, stage: 'probing', message: deps.friendlyMessage(e, name) };
  }
  if (deps.signal?.aborted) return { ok: false, stage: 'probing', message: 'Sign-in was cancelled.' };

  deps.onStage?.('signingIn');
  let account: A;
  try {
    account = await deps.login(baseUrl, username, fields.password);
    await deps.signIn(account);
  } catch (e) {
    return { ok: false, stage: 'signingIn', message: deps.friendlyMessage(e, name) };
  }

  deps.onStage?.('starting');
  try {
    const started = await deps.startAccount(account.id);
    if (started.status !== 'signedIn') return { ok: false, stage: 'starting', message: START_FAILED_MESSAGE };
  } catch {
    return { ok: false, stage: 'starting', message: START_FAILED_MESSAGE };
  }
  return { ok: true, account };
}

export function stageLabel(stage: LoginStage | null): string {
  switch (stage) {
    case 'probing':
      return 'Checking server…';
    case 'signingIn':
      return 'Signing in…';
    case 'starting':
      return 'Opening your library…';
    default:
      return 'Log In';
  }
}
