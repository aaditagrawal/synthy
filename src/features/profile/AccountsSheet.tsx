/**
 * Account switcher (parity W22): the accounts whose credentials the session kept on this device, the current one
 * checked, plus "Add another account" and "Sign out of a saved account". Switching hands over to the session (it
 * closes this account's library and opens the other one; boot starts its player and downloads and drops the old
 * account's UI state), so nothing from this account carries over. Removing another account deletes only that
 * saved sign-in; its downloads stay for when it signs back in. Storage failures keep the account and offer Retry.
 */
import { memo, useState } from 'react';
import { Alert } from 'react-native';

import { serverLabel } from '@/api/authCore';
import { beginAddAccount } from '@/features/auth/addAccount';
import { credentialFailure } from '@/features/auth/credentialErrors';
import { signOutOfAccount } from '@/features/auth/signOut';
import { player } from '@/player';
import { useSession, type RetainedAccount } from '@/state/session';
import { showToast } from '@/state/ui';
import { ActionSheet, type ActionSheetItem } from '@/ui/components/ActionSheet';

const nameOf = (a: RetainedAccount) => a.displayName?.trim() || a.username;
const detailOf = (a: RetainedAccount) => `@${a.username} · ${serverLabel(a.baseUrl)}`;

async function switchTo(account: RetainedAccount): Promise<void> {
  try {
    player.pause();
  } catch {
    // Not initialised yet; the switch still works.
  }
  try {
    await useSession.getState().switchAccount(account.id);
  } catch (e) {
    showToast({
      kind: 'error',
      message: credentialFailure(e)?.message ?? `Could not switch to ${nameOf(account)}. Try again.`,
      action: { label: 'Retry', onPress: () => void switchTo(account) },
    });
  }
}

async function remove(account: RetainedAccount): Promise<void> {
  try {
    await useSession.getState().removeAccount(account.id);
    showToast({ kind: 'success', message: `Signed out of ${nameOf(account)} on this device.` });
  } catch (e) {
    // The vault rejects before forgetting anything, so the account is still listed and still works.
    showToast({
      kind: 'error',
      message: credentialFailure(e)?.message ?? `Could not sign out of ${nameOf(account)}. Try again.`,
      action: { label: 'Retry', onPress: () => void remove(account) },
    });
  }
}

function confirmRemove(account: RetainedAccount): void {
  Alert.alert(
    `Sign out of ${nameOf(account)}?`,
    `Deletes the saved sign-in for ${detailOf(account)} from this device. Its downloads stay until you remove them.`,
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: () => void remove(account) },
    ],
  );
}

export const AccountsSheet = memo(function AccountsSheet({ visible, onClose }: { visible: boolean; onClose(): void }) {
  const accounts = useSession((s) => s.retainedAccounts);
  const currentId = useSession((s) => s.account?.id ?? null);
  const [mode, setMode] = useState<'switch' | 'remove'>('switch');
  const others = accounts.filter((a) => a.id !== currentId);

  const close = () => {
    onClose();
    setMode('switch');
  };

  const switchActions: ActionSheetItem[] = [
    ...accounts.map((a) => ({
      key: a.id,
      label: nameOf(a),
      detail: detailOf(a),
      icon: 'user' as const,
      selected: a.id === currentId,
      onPress: () => {
        if (a.id !== currentId) void switchTo(a);
      },
    })),
    { key: 'add', label: 'Add another account', icon: 'plus', onPress: beginAddAccount },
    ...(others.length
      ? [{ key: 'remove', label: 'Sign out of a saved account', icon: 'logout' as const, keepOpen: true, onPress: () => setMode('remove') }]
      : []),
  ];

  const current = accounts.find((a) => a.id === currentId);
  const removeActions: ActionSheetItem[] = [
    ...others.map((a) => ({
      key: a.id,
      label: nameOf(a),
      detail: detailOf(a),
      icon: 'logout' as const,
      destructive: true,
      onPress: () => confirmRemove(a),
    })),
    ...(current
      ? [{ key: 'current', label: `Sign out of ${nameOf(current)}`, detail: 'This account, now', icon: 'logout' as const, destructive: true, onPress: () => void signOutOfAccount() }]
      : []),
    { key: 'back', label: 'Back to accounts', icon: 'back', keepOpen: true, onPress: () => setMode('switch') },
  ];

  return (
    <ActionSheet
      visible={visible}
      onClose={close}
      title={mode === 'switch' ? 'Accounts' : 'Sign out of an account'}
      actions={mode === 'switch' ? switchActions : removeActions}
      cancelLabel="Cancel"
    />
  );
});
