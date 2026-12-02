// Settings › Shared links (parity W18): links created with Share (createShare) listed from getShares,
// each with copy / share, description and expiry edits and a confirmed revoke. Every write is sent
// once and confirmed by re-reading the list. Sharing must be allowed for the account (getUser
// shareRole) and enabled on the server; otherwise the page says so instead of offering actions.

import * as Clipboard from 'expo-clipboard';
import { useEffect, useState } from 'react';
import { Share as NativeShare, StyleSheet, View } from 'react-native';

import { friendlyMessage, isSubsonicError } from '@/api/errors';
import type { Share } from '@/api/types';
import { useIsOffline } from '@/downloads';
import { confirmAction } from '@/features/actions/confirm';
import { PromptModal } from '@/features/detail/PromptModal';
import { goBack } from '@/features/library/nav';
import { OptionSheet, type SheetOption } from '@/features/library/OptionSheet';
import { settle } from '@/features/library/settle';
import { useSession } from '@/state/session';
import { showToast } from '@/state/ui';
import { AppText, GhostButton, Screen, spacing } from '@/ui';

import { SettingsBody, SettingsGroup, SettingsHeader, SettingsNote, SettingsRow, useNow } from './rows';
import { EXPIRY_CHOICES, checkedRevokeShare, checkedUpdateShare, isExpired, shareSubtitle, toShareItems, type ShareItem } from './shares';

/** Last list and share permission per account (server state; kept in memory for offline viewing). */
const listCache = new Map<string, Share[]>();
const roleCache = new Map<string, boolean>();

type Menu = { item: ShareItem; page: 'main' | 'expiry' } | null;

export default function SharesScreen() {
  const now = useNow(60_000);
  const client = useSession((s) => s.client);
  const accountId = useSession((s) => s.account?.id ?? null);
  const offline = useIsOffline();

  const [owned, setOwned] = useState<{ accountId: string | null; list: Share[] | null }>(() => ({
    accountId,
    list: accountId ? (listCache.get(accountId) ?? null) : null,
  }));
  const list = owned.accountId === accountId ? owned.list : accountId ? (listCache.get(accountId) ?? null) : null;
  const store = (next: Share[]) => {
    if (!accountId) return;
    listCache.set(accountId, next);
    setOwned({ accountId, list: next });
  };
  const [role, setRole] = useState<{ accountId: string; allowed: boolean } | null>(null);
  const allowed = accountId ? (role?.accountId === accountId ? role.allowed : (roleCache.get(accountId) ?? null)) : null;
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<{ run: string; message: string; disabled: boolean } | null>(null);
  const [menu, setMenu] = useState<Menu>(null);
  const [editing, setEditing] = useState<ShareItem | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);

  const run = client && accountId && !offline ? `${accountId}\u0000${attempt}` : null;
  const loadError = run && failure?.run === run ? failure : null;
  const refresh = () => setAttempt((n) => n + 1);

  useEffect(() => {
    if (!run || !client || !accountId) return;
    const ctrl = new AbortController();
    client
      .getShares({ signal: ctrl.signal })
      .then((next) => {
        if (ctrl.signal.aborted) return;
        listCache.set(accountId, next);
        setOwned({ accountId, list: next });
        setFailure(null);
      })
      .catch((e: unknown) => {
        if (ctrl.signal.aborted) return;
        // Sharing turned off on the server or for the account: say so rather than "try again".
        const disabled = isSubsonicError(e) && (e.kind === 'forbidden' || e.kind === 'unsupported' || e.kind === 'notFound');
        setFailure({ run, message: friendlyMessage(e), disabled });
      });
    client
      .getUser({ signal: ctrl.signal })
      .then((u) => {
        if (ctrl.signal.aborted) return;
        roleCache.set(accountId, u.shareRole === true);
        setRole({ accountId, allowed: u.shareRole === true });
      })
      .catch(() => undefined);
    return () => ctrl.abort();
    // `run` changes with account, offline and attempt; a replaced client re-reads too.
  }, [run, client, accountId]);

  const items = list ? toShareItems(list) : [];
  const canWrite = !!client && !offline && allowed !== false && !loadError?.disabled;

  const apiFor = () =>
    client
      ? {
          updateShare: (id: string, description?: string, expiresMs?: number) => client.updateShare(id, description, expiresMs),
          deleteShare: (id: string) => client.deleteShare(id),
          getShares: () => client.getShares(),
        }
      : null;

  const update = async (item: ShareItem, change: { description?: string; expiresMs?: number }): Promise<boolean> => {
    const api = apiFor();
    if (!api || !canWrite) return false;
    setBusy(item.id);
    setEditError(null);
    // settle() instead of try/finally keeps this component compiled (PERF-05).
    const settled = await settle(() => checkedUpdateShare(api, item.id, change, friendlyMessage));
    setBusy(null);
    const r = settled.ok ? settled.value : { ok: false as const, message: friendlyMessage(settled.error), shares: undefined };
    if (r.ok || r.shares) store(r.shares ?? []);
    if (r.ok) {
      showToast({ message: change.description !== undefined ? 'Description saved' : 'Expiry updated', kind: 'success' });
      return true;
    }
    setEditError(r.message);
    showToast({ message: r.message, kind: 'error', action: { label: 'Refresh', onPress: refresh } });
    return false;
  };

  const revoke = async (item: ShareItem) => {
    const api = apiFor();
    if (!api || !canWrite) return;
    const ok = await confirmAction({
      title: 'Revoke link?',
      message: 'Anyone with this link loses access. This cannot be undone.',
      confirm: 'Revoke',
      cancel: 'Cancel',
      destructive: true,
    });
    if (!ok) return;
    setBusy(item.id);
    const settled = await settle(() => checkedRevokeShare(api, item.id, friendlyMessage));
    setBusy(null);
    const r = settled.ok ? settled.value : { ok: false as const, message: friendlyMessage(settled.error), shares: undefined };
    if (r.ok || r.shares) store(r.shares ?? []);
    if (r.ok) showToast({ message: 'Link revoked', kind: 'success' });
    else showToast({ message: r.message, kind: 'error', action: { label: 'Refresh', onPress: refresh } });
  };

  const copy = async (item: ShareItem) => {
    const r = await settle(() => Clipboard.setStringAsync(item.url));
    showToast(r.ok ? { message: 'Link copied', kind: 'success' } : { message: 'Could not copy the link.', kind: 'error' });
  };

  const menuOptions = (): SheetOption[] => {
    if (!menu) return [];
    const { item } = menu;
    if (menu.page === 'expiry') {
      return EXPIRY_CHOICES.map((c) => ({
        key: c.key,
        label: c.label,
        onSelect: () => void update(item, { expiresMs: now + c.ms }),
      }));
    }
    const writes: SheetOption[] = canWrite
      ? [
          { key: 'describe', label: 'Edit description', icon: 'edit', onSelect: () => setEditing(item) },
          // OptionSheet closes on select; reopen on the expiry page.
          { key: 'expiry', label: 'Change expiry', icon: 'clock', onSelect: () => setTimeout(() => setMenu({ item, page: 'expiry' }), 0) },
          { key: 'revoke', label: 'Revoke link', icon: 'trash', destructive: true, onSelect: () => void revoke(item) },
        ]
      : [];
    return [
      { key: 'copy', label: 'Copy link', icon: 'copy', onSelect: () => void copy(item) },
      { key: 'share', label: 'Share link…', icon: 'share', onSelect: () => void NativeShare.share({ message: item.url, url: item.url }).catch(() => undefined) },
      ...writes,
    ];
  };

  let body;
  if (!list && offline) {
    body = <SettingsNote style={styles.topNote}>You’re offline. Shared links are kept on your server; connect to see them.</SettingsNote>;
  } else if (!list && loadError) {
    body = (
      <View style={styles.state}>
        <AppText variant="sectionTitle">{loadError.disabled ? 'Sharing is not available' : 'Could not load shared links'}</AppText>
        <AppText variant="caption" style={styles.stateBody}>
          {loadError.disabled ? 'Sharing is turned off on this server or for your account. An admin can enable it in Navidrome.' : loadError.message}
        </AppText>
        {!loadError.disabled ? <GhostButton label="Retry" onPress={refresh} style={styles.stateButton} /> : null}
      </View>
    );
  } else if (!list) {
    body = <SettingsNote style={styles.topNote}>Loading…</SettingsNote>;
  } else if (items.length === 0) {
    body = (
      <SettingsGroup
        title="Your links"
        footer={<SettingsNote>Share a song, album or playlist from its ⋯ menu to create a link. Links appear here so you can change or revoke them.</SettingsNote>}
      >
        <SettingsRow icon="share" label="No shared links" />
      </SettingsGroup>
    );
  } else {
    body = (
      <SettingsGroup
        title="Your links"
        footer={
          <SettingsNote>
            {offline
              ? 'You’re offline. Changes need a connection to Navidrome.'
              : 'Navidrome cannot remove an expiry date; choose a new date instead. An empty description uses the name of the shared music.'}
          </SettingsNote>
        }
      >
        {items.map((item) => (
          <SettingsRow
            key={item.id}
            icon="share"
            label={item.description || 'Shared link'}
            description={shareSubtitle(item, now)}
            destructive={isExpired(item, now)}
            busy={busy === item.id}
            onPress={() => setMenu({ item, page: 'main' })}
            accessibilityHint="Opens actions for this link"
          />
        ))}
      </SettingsGroup>
    );
  }

  return (
    <Screen padded={false} header={<SettingsHeader title="Shared links" onBack={goBack} />}>
      <SettingsBody>
        {allowed === false ? (
          <SettingsNote tone="danger" style={styles.topNote}>
            Sharing is turned off for your account. Existing links can still be copied.
          </SettingsNote>
        ) : null}
        {loadError && list ? (
          <SettingsNote tone="danger" style={styles.topNote}>{`Could not refresh shared links. ${loadError.message}`}</SettingsNote>
        ) : null}
        {body}
      </SettingsBody>
      <OptionSheet
        visible={menu !== null}
        title={menu ? (menu.page === 'expiry' ? 'New expiry' : menu.item.description || 'Shared link') : undefined}
        sections={[{ options: menuOptions() }]}
        onClose={() => setMenu(null)}
      />
      <PromptModal
        visible={editing !== null}
        title="Link description"
        initial={editing?.description ?? ''}
        confirmLabel="Save"
        placeholder="Describe this link"
        allowEmpty
        maxLength={300}
        busy={editing !== null && busy === editing.id}
        error={editing ? editError : null}
        onClose={() => {
          setEditError(null);
          setEditing(null);
        }}
        onSubmit={async (description) => {
          if (editing && (await update(editing, { description }))) setEditing(null);
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  state: { paddingHorizontal: spacing.margin },
  // Notes shown in place of the list (or above it) start where the first group would.
  topNote: { marginTop: 0, marginBottom: spacing.sectionContent },
  stateBody: { marginTop: spacing.sm },
  stateButton: { marginTop: spacing.xl, alignSelf: 'stretch' },
});
