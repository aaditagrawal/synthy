// Account: the server and user this device is signed in to, what the server supports, a connection
// check, the other sign-ins this device keeps (parity W22: switch without retyping, remove, add another) and
// Sign out. Removing and signing out confirm first; downloads stay on the device.

import { useEffect, useRef, useState } from 'react';

import { friendlyMessage, isAbortError } from '@/api/errors';
import { confirmAction } from '@/features/actions/confirm';
import { beginAddAccount } from '@/features/auth/addAccount';
import { credentialFailure } from '@/features/auth/credentialErrors';
import { signOutOfAccount } from '@/features/auth/signOut';
import { player } from '@/player';
import { revalidateSession, useSession } from '@/state/session';
import { showToast } from '@/state/ui';
import { colors, Icon, IconButton } from '@/ui';

import { accountEntries, extensionEntries, serverHost, serverLabelFor, type AccountEntry } from '../logic';
import { SettingsGroup, SettingsNote, SettingsRow } from '../rows';

type Check = { state: 'idle' } | { state: 'checking' } | { state: 'ok'; ms: number } | { state: 'failed'; message: string };
type Pending = { id: string; kind: 'switch' | 'remove' } | null;

/** Hands over to the session: it closes this account's library and opens the other one (same as Profile's sheet). */
async function switchTo(entry: AccountEntry): Promise<boolean> {
  try {
    player.pause();
  } catch {
    // Not initialised yet; the switch still works.
  }
  try {
    await useSession.getState().switchAccount(entry.id);
    return true;
  } catch (e) {
    showToast({
      kind: 'error',
      message: credentialFailure(e)?.message ?? `Could not switch to ${entry.label}. Try again.`,
      action: { label: 'Retry', onPress: () => void switchTo(entry) },
    });
    return false;
  }
}

async function removeFromDevice(entry: AccountEntry): Promise<void> {
  try {
    await useSession.getState().removeAccount(entry.id);
    showToast({ kind: 'success', message: `${entry.label} removed from this device` });
  } catch (e) {
    showToast({
      kind: 'error',
      message: credentialFailure(e)?.message ?? `Could not remove ${entry.label}. Try again.`,
      action: { label: 'Retry', onPress: () => void removeFromDevice(entry) },
    });
  }
}

export default function AccountSection() {
  const account = useSession((s) => s.account);
  const client = useSession((s) => s.client);
  const authError = useSession((s) => s.authError);
  const retained = useSession((s) => s.retainedAccounts);
  const storageError = useSession((s) => s.storageError);
  const [check, setCheck] = useState<Check>({ state: 'idle' });
  const [leaving, setLeaving] = useState(false);
  const [pending, setPending] = useState<Pending>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), []);

  if (!account) {
    return (
      <SettingsGroup title="Server">
        <SettingsRow icon="server" label="Not signed in" />
      </SettingsGroup>
    );
  }

  const host = serverHost(account.baseUrl);
  const extensions = extensionEntries(account.extensions);

  const checkConnection = async () => {
    if (!client) return;
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    setCheck({ state: 'checking' });
    const started = Date.now();
    try {
      await client.ping({ signal: ctrl.signal, timeoutMs: 10_000, dedupe: false });
      if (ctrl.signal.aborted) return;
      setCheck({ state: 'ok', ms: Date.now() - started });
      // Picks up a changed server version / extensions and clears a stale sign-in error.
      void revalidateSession(ctrl.signal);
    } catch (e) {
      if (isAbortError(e) || ctrl.signal.aborted) return;
      setCheck({ state: 'failed', message: friendlyMessage(e, host) });
    }
  };

  const others = retained.some((a) => a.id !== account.id);
  const entries = accountEntries(retained, account.id);
  const busy = leaving || pending !== null;

  const signOut = async () => {
    const ok = await confirmAction({
      title: 'Sign out?',
      message: others
        ? `You will be signed out of ${host} and its saved sign-in is removed. Your other accounts stay on this device, and so does saved music.`
        : `You will be signed out of ${host}. Saved music stays on this device for when you sign back in.`,
      confirm: 'Sign out',
      destructive: true,
    });
    if (!ok) return;
    setLeaving(true);
    // The root layout's signed-out redirect takes over and lands on Welcome (saved accounts, another server).
    // signOutOfAccount shows its own sticky Retry when the saved credentials could not be removed.
    const ended = await signOutOfAccount().catch((e: unknown) => {
      showToast({ kind: 'error', message: `Could not sign out. ${friendlyMessage(e)}` });
      return false;
    });
    if (!ended) setLeaving(false);
  };

  const switchAccount = async (entry: AccountEntry) => {
    setPending({ id: entry.id, kind: 'switch' });
    await switchTo(entry);
    setPending(null);
  };

  const remove = async (entry: AccountEntry) => {
    const ok = await confirmAction({
      title: `Remove ${entry.label}?`,
      message: `The saved sign-in for ${entry.detail} is removed from this device. You will need its password to add it again. Its saved music stays on this device.`,
      confirm: 'Remove',
      destructive: true,
    });
    if (!ok) return;
    setPending({ id: entry.id, kind: 'remove' });
    await removeFromDevice(entry);
    setPending(null);
  };

  const checkValue =
    check.state === 'checking'
      ? 'Checking'
      : check.state === 'ok'
        ? `Connected, ${check.ms} ms`
        : check.state === 'failed'
          ? 'Not reachable'
          : 'Check';

  return (
    <>
      <SettingsGroup
        title="Server"
        footer={
          authError ? (
            <SettingsNote tone="danger">{`${authError} Sign out and sign in again to refresh your password.`}</SettingsNote>
          ) : check.state === 'failed' ? (
            <SettingsNote tone="danger">{check.message}</SettingsNote>
          ) : undefined
        }
      >
        <SettingsRow icon="server" label="Server" value={account.baseUrl} valuePosition="below" selectable />
        <SettingsRow icon="user" label="Username" value={account.isAdmin ? `${account.username}, admin` : account.username} selectable />
        {/* Below the label: "Navidrome 0.64.2 (build)" is too long for the trailing slot. */}
        <SettingsRow icon="info" label="Version" value={serverLabelFor(account.serverType, account.serverVersion)} valuePosition="below" selectable />
        <SettingsRow
          icon="refresh"
          label="Connection"
          value={checkValue}
          onPress={() => void checkConnection()}
          busy={check.state === 'checking'}
          chevron={false}
          accessibilityHint="Checks that the server answers"
        />
      </SettingsGroup>

      <SettingsGroup
        title="Accounts"
        footer={
          storageError ? (
            <SettingsNote tone="danger">{credentialFailure(storageError)?.message ?? storageError.message}</SettingsNote>
          ) : (
            'Each account keeps its own library, downloads and history. Switching does not ask for the password again.'
          )
        }
      >
        {entries.map((entry) =>
          entry.current ? (
            <SettingsRow
              key={entry.id}
              icon="user"
              label={entry.label}
              value={`${entry.detail}, signed in`}
              valuePosition="below"
              right={<Icon name="check" size={20} color={colors.accent} />}
            />
          ) : (
            <SettingsRow
              key={entry.id}
              icon="user"
              label={entry.label}
              value={entry.detail}
              valuePosition="below"
              onPress={() => void switchAccount(entry)}
              busy={pending?.id === entry.id}
              disabled={busy && pending?.id !== entry.id}
              chevron={false}
              accessibilityHint="Switches to this account"
              right={
                pending?.id === entry.id ? undefined : (
                  <IconButton
                    icon="close"
                    variant="plain"
                    size={36}
                    iconSize={18}
                    color={colors.iconSecondary}
                    accessibilityLabel={`Remove ${entry.label} from this device`}
                    disabled={busy}
                    onPress={() => void remove(entry)}
                    alignGlyph="trailing"
                  />
                )
              }
            />
          ),
        )}
        <SettingsRow
          icon="plus"
          label="Add another account"
          description="Sign in to another server or user. This account stays signed in on this device."
          onPress={beginAddAccount}
          disabled={busy}
        />
      </SettingsGroup>

      <SettingsGroup
        title="OpenSubsonic"
        footer={
          account.openSubsonic
            ? extensions.length
              ? 'Features the server advertises. Synthy uses them when available.'
              : 'The server advertises no extensions.'
            : 'This server speaks the original Subsonic API. Some features, such as synced lyrics, are not available.'
        }
      >
        <SettingsRow icon="globe" label="OpenSubsonic" value={account.openSubsonic ? 'Supported' : 'Not supported'} />
        {extensions.map((e) => (
          <SettingsRow key={e.name} label={e.name} value={e.versions} selectable />
        ))}
      </SettingsGroup>

      <SettingsGroup>
        <SettingsRow
          icon="logout"
          label="Sign out"
          description={others ? 'Removes this account from the device. Your other accounts stay.' : undefined}
          destructive
          onPress={() => void signOut()}
          busy={leaving}
          disabled={busy}
        />
      </SettingsGroup>
    </>
  );
}

