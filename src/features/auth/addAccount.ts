import { router } from 'expo-router';
import { create } from 'zustand';

/**
 * "Add another account" while signed in (parity W22): Login is normally closed for signed-in users by the root auth
 * gate; this flag keeps it open until the new account's services run (or the user backs out). The previous account
 * stays retained by the session, so the user can switch back without retyping its password.
 */
export const useAddAccount = create<{ adding: boolean }>(() => ({ adding: false }));

export function beginAddAccount(): void {
  useAddAccount.setState({ adding: true });
  router.push({ pathname: '/(auth)/login', params: { mode: 'other' } });
}

export function endAddAccount(): void {
  if (useAddAccount.getState().adding) useAddAccount.setState({ adding: false });
}
