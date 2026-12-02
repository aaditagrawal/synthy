/**
 * The signed-in account's avatar (Home header, Profile). Initials on the brand gradient are always drawn; the
 * server avatar is layered on top only when the server has a configured one (avatar.ts decides from a probe that
 * runs at most weekly per account, never offline). Images come from the api's avatar helpers (parity W23): the
 * signed getAvatar URL never reaches an image loader, only `prepareAvatar`'s private, account-keyed local file.
 */
import { Image } from 'expo-image';
import { memo, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { create } from 'zustand';

import { fetchAvatarImage, prepareAvatar, type PreparedAvatar } from '@/api/avatar';
import type { Account } from '@/api/types';
import { isOfflineNow } from '@/downloads/network';
import { useSession } from '@/state/session';
import { kv } from '@/state/storage';

import { avatarAvailable, avatarCheckDue, parseAvatarRecord, type AvatarRecord } from './avatar';
import { InitialsAvatar } from './InitialsAvatar';

const recordKey = (accountId: string) => `beatly.avatar.${accountId}`;
const TRANSIENT = new Set(['network', 'offline', 'server', 'auth']);

const records = new Map<string, AvatarRecord | null>();
const inflight = new Map<string, Promise<AvatarRecord | null>>();
const useAvatarRevision = create(() => ({ revision: 0 }));
export function invalidateAvatarRecord(accountId: string): void {
  records.delete(accountId);
  inflight.delete(accountId);
  kv.removeSync(recordKey(accountId));
  useAvatarRevision.setState(s => ({ revision: s.revision + 1 }));
}

function readRecord(accountId: string): AvatarRecord | null {
  if (!records.has(accountId)) records.set(accountId, parseAvatarRecord(kv.getSync(recordKey(accountId))));
  return records.get(accountId) ?? null;
}

const isCurrent = (account: Account) => useSession.getState().account?.id === account.id;

async function probe(account: Account): Promise<AvatarRecord | null> {
  const revision = useAvatarRevision.getState().revision;
  try {
    const image = await fetchAvatarImage(account);
    const record: AvatarRecord = { available: avatarAvailable(account.serverType, image.source), checkedAt: Date.now() };
    if (!isCurrent(account) || revision !== useAvatarRevision.getState().revision) return null;
    records.set(account.id, record);
    kv.setSync(recordKey(account.id), JSON.stringify(record));
    return record;
  } catch (e) {
    // A server that refuses or lacks getAvatar has no avatar for this user; a transient failure keeps what we knew.
    const kind = (e as { kind?: string } | null)?.kind;
    if (!kind || TRANSIENT.has(kind) || !isCurrent(account) || revision !== useAvatarRevision.getState().revision) return null;
    const record: AvatarRecord = { available: false, checkedAt: Date.now() };
    records.set(account.id, record);
    kv.setSync(recordKey(account.id), JSON.stringify(record));
    return record;
  }
}

function refreshRecord(account: Account): Promise<AvatarRecord | null> {
  let p = inflight.get(account.id);
  if (!p) {
    p = probe(account).finally(() => { if (inflight.get(account.id) === p) inflight.delete(account.id); });
    inflight.set(account.id, p);
  }
  return p;
}

/** The prepared server avatar for the current account, or null (initials only). */
function useServerAvatar(account: Account | null): PreparedAvatar | null {
  const accountId = account?.id ?? null;
  const revision = useAvatarRevision(s => s.revision);
  const [state, setState] = useState<{ accountId: string; revision: number; avatar: PreparedAvatar | null } | null>(null);

  useEffect(() => {
    if (!account) return;
    const ctrl = new AbortController();
    const known = readRecord(account.id);
    // Offline: never probe; prepareAvatar then only returns an already-saved file (it cannot send a request).
    const due = avatarCheckDue(known, Date.now()) && !isOfflineNow();
    if (!due && !known?.available) return;
    void (async () => {
      const record = due ? ((await refreshRecord(account)) ?? known) : known;
      if (ctrl.signal.aborted) return;
      if (!record?.available) {
        setState({ accountId: account.id, revision, avatar: null });
        return;
      }
      const avatar = await prepareAvatar(account, { refresh: due, signal: ctrl.signal });
      if (!ctrl.signal.aborted && isCurrent(account)) setState({ accountId: account.id, revision, avatar });
    })().catch(() => {
      // Not saved yet and unreachable: initials stay.
    });
    return () => ctrl.abort();
  }, [account, revision]);

  return state && state.accountId === accountId && state.revision === revision ? state.avatar : null;
}

export const AccountAvatar = memo(function AccountAvatar({ size }: { size: number }) {
  const account = useSession((s) => s.account);
  const name = account?.displayName?.trim() || account?.username || '';
  const avatar = useServerAvatar(account);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const shown = avatar && avatar.cacheKey !== failedKey ? avatar : null;
  const round = { width: size, height: size, borderRadius: size / 2 };

  return (
    <View style={round}>
      <InitialsAvatar name={name} size={size} />
      {shown ? (
        <Image
          source={{ uri: shown.uri, cacheKey: shown.cacheKey }}
          cachePolicy="memory"
          transition={120}
          contentFit="cover"
          style={[StyleSheet.absoluteFill, round]}
          onError={() => setFailedKey(shown.cacheKey)}
          accessibilityIgnoresInvertColors
          accessible={false}
        />
      ) : null}
    </View>
  );
});
