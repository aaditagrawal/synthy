import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { login, probeServer } from '@/api/auth';
import { friendlyMessage } from '@/api/errors';
import { startSignedInAccount } from '@/features/boot/boot';
import { useSession } from '@/state/session';

import { endAddAccount } from './addAccount';
import { credentialFailure } from './credentialErrors';
import type { LoginFieldErrors, LoginFields } from './form';
import { runLogin, START_FAILED_MESSAGE, type LoginStage } from './loginFlow';

export interface LoginController {
  fields: LoginFields;
  setField(key: keyof LoginFields, value: string): void;
  setFields(next: LoginFields): void;
  fieldErrors: LoginFieldErrors;
  /** Persistent error under the form (never auto-dismissed, prior-art a.3). */
  error: string | null;
  stage: LoginStage | null;
  busy: boolean;
  submit(override?: LoginFields): Promise<void>;
  /** Sign back in to an account whose credentials the session kept (no password needed). */
  resume(accountId: string): Promise<void>;
}

/** What the async login actions write back to; refs and state setters are stable across renders. */
interface LoginRun {
  busy: { current: boolean };
  signal: { current: { aborted: boolean } };
  setError(message: string | null): void;
  setFieldErrors(errors: LoginFieldErrors): void;
  setStage(stage: LoginStage | null): void;
}

// The async bodies live outside the hook: React Compiler cannot optimise a hook containing try/finally (PERF-05).

async function submitLogin(run: LoginRun, values: LoginFields): Promise<void> {
  try {
    const outcome = await runLogin(values, {
      probeServer: (url) => probeServer(url),
      login: (url, user, pass) => login(url, user, pass),
      signIn: (account) => useSession.getState().signIn(account),
      startAccount: (id) => startSignedInAccount(id),
      // A sign-in that could not be stored securely shows the vault's recovery copy; Retry signs in again.
      friendlyMessage: (e, name) => credentialFailure(e)?.message ?? friendlyMessage(e, name),
      onStage: (stage) => {
        if (!run.signal.current.aborted) run.setStage(stage);
      },
      signal: run.signal.current,
    });
    if (run.signal.current.aborted) return;
    // On success the root auth gate (useAuthGate) leaves the auth stack once the account's services run.
    if (outcome.ok) {
      endAddAccount();
      return;
    }
    if ('fieldErrors' in outcome) run.setFieldErrors(outcome.fieldErrors);
    else run.setError(outcome.message);
  } finally {
    run.busy.current = false;
    if (!run.signal.current.aborted) run.setStage(null);
  }
}

async function resumeAccount(run: LoginRun, accountId: string): Promise<void> {
  try {
    await useSession.getState().switchAccount(accountId);
    const started = await startSignedInAccount(accountId);
    if (run.signal.current.aborted) return;
    if (started.status === 'signedIn') endAddAccount();
    else run.setError(START_FAILED_MESSAGE);
  } catch (e) {
    if (!run.signal.current.aborted) run.setError(credentialFailure(e)?.message ?? friendlyMessage(e));
  } finally {
    run.busy.current = false;
    if (!run.signal.current.aborted) run.setStage(null);
  }
}

/** Login form state + submission. On success the root layout's auth gate moves to the tabs. */
export function useLogin(initial: LoginFields): LoginController {
  const [fields, setFieldsState] = useState<LoginFields>(initial);
  const [fieldErrors, setFieldErrors] = useState<LoginFieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [stage, setStage] = useState<LoginStage | null>(null);
  const busyRef = useRef(false);
  const signal = useRef({ aborted: false });
  const run = useMemo<LoginRun>(() => ({ busy: busyRef, signal, setError, setFieldErrors, setStage }), []);

  useEffect(() => {
    const s = { aborted: false };
    signal.current = s;
    return () => {
      s.aborted = true;
    };
  }, []);

  const setField = useCallback((key: keyof LoginFields, value: string) => {
    setFieldsState((prev) => ({ ...prev, [key]: value }));
    setFieldErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));
  }, []);

  const setFields = useCallback((next: LoginFields) => {
    setFieldsState(next);
    setFieldErrors({});
  }, []);

  const submit = useCallback(
    async (override?: LoginFields) => {
      if (busyRef.current) return;
      busyRef.current = true;
      if (override) setFieldsState(override);
      setError(null);
      setFieldErrors({});
      await submitLogin(run, override ?? fields);
    },
    [fields, run],
  );

  const resume = useCallback(
    async (accountId: string) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setError(null);
      setFieldErrors({});
      setStage('starting');
      await resumeAccount(run, accountId);
    },
    [run],
  );

  return { fields, setField, setFields, fieldErrors, error, stage, busy: stage !== null, submit, resume };
}
