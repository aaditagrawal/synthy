/**
 * Pure: recognise the session's credential-storage failures (src/state/accountVault.ts CredentialStorageError) without
 * importing the store, so login and sign-out can show the vault's own recovery copy (parity W22). Its message is
 * written by the vault and never contains platform/keychain text. No React Native imports.
 */

export type CredentialOperation = 'read' | 'save' | 'remove';

export interface CredentialFailure {
  operation: CredentialOperation;
  message: string;
}

const FALLBACK: Record<CredentialOperation, string> = {
  read: 'Saved accounts could not be read. Unlock your device and retry.',
  save: 'The account could not be saved securely. Retry before leaving this screen.',
  remove: 'Sign-out could not remove the saved credentials. Unlock your device and retry.',
};

export function credentialFailure(e: unknown): CredentialFailure | null {
  if (typeof e !== 'object' || e === null) return null;
  const err = e as { kind?: unknown; operation?: unknown; message?: unknown };
  if (err.kind !== 'credentialStorage') return null;
  const operation: CredentialOperation = err.operation === 'read' || err.operation === 'remove' ? err.operation : 'save';
  const message = typeof err.message === 'string' && err.message.trim() ? err.message : FALLBACK[operation];
  return { operation, message };
}
