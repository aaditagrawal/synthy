import { useArtworkStore } from '@/artwork/runtime';
import { cancelCacheMaintenance, runCacheMaintenance, useCacheMaintenance } from '@/cache/maintenance';
import { useSyncStore } from '@/db/sync';
import { useNetwork } from '@/downloads';
import { confirmAction } from '@/features/actions/confirm';
import { useSession } from '@/state/session';
import { useSettings } from '@/state/settings';

import { SettingsGroup, SettingsNote, SettingsRow } from './rows';

export function CacheControls() {
  const accountId = useSession(s => s.account?.id);
  const online = useNetwork(s => s.online);
  const offlineMode = useSettings(s => s.offlineMode);
  const state = useCacheMaintenance();
  const artwork = useArtworkStore();
  const sync = useSyncStore();
  const sameAccount = state.accountId === accountId;
  const busy = sameAccount && ['stopping', 'clearing', 'syncing', 'artwork', 'details'].includes(state.phase);
  const offline = offlineMode || !online;
  const message = !sameAccount ? null
    : state.phase === 'stopping' ? 'Preparing…'
    : state.phase === 'clearing' ? 'Invalidating cached content…'
    : state.phase === 'syncing' ? `Refreshing library${sync.total ? ` · ${sync.done.toLocaleString()} of ${sync.total.toLocaleString()}` : '…'}`
    : state.phase === 'details' ? `Refreshing details · ${state.done.toLocaleString()} of ${state.total.toLocaleString()}`
    : state.phase === 'artwork' ? `Checking covers · ${artwork.checked.toLocaleString()} of ${artwork.total.toLocaleString()}`
    : state.phase === 'done' ? state.action === 'invalidate'
      ? 'Cache invalidated. Content rebuilds as you browse; the library refreshes next time you connect.'
      : 'Library, cached details and covers refreshed.'
    : state.error;

  const clear = async () => {
    const confirmed = await confirmAction({ title: 'Invalidate the cache?',
      message: 'Removes cached covers, lyrics, artist and album details, and the search index. Saved music, likes, history and accounts stay on this device. Covers need a connection to load again.',
      confirm: 'Invalidate cache', destructive: true });
    if (confirmed) await runCacheMaintenance('invalidate');
  };

  return (
    <SettingsGroup title="Refresh & cache" footer={
      <>
        {message ? <SettingsNote tone={state.phase === 'error' ? 'danger' : undefined}>{message}</SettingsNote> : null}
        <SettingsNote>{offline
          ? 'Connect to refresh everything. You can invalidate cached content while offline.'
          : 'On launch, covers are checked quietly in small batches. Unchanged images are reused.'}</SettingsNote>
      </>
    }>
      <SettingsRow icon="refresh" label="Refresh everything"
        description="Reread the library, cached details and covers from your server."
        onPress={() => void runCacheMaintenance('refresh')} busy={busy && state.action === 'refresh'}
        disabled={!accountId || offline || busy} chevron={false} testID="settings-refresh-everything" />
      <SettingsRow icon="trash" label="Invalidate cache"
        description="Discard cached content. Keep downloaded songs and personal data."
        onPress={() => void clear()} busy={busy && state.action === 'invalidate'}
        disabled={!accountId || busy} chevron={false} testID="settings-invalidate-cache" />
      {busy && state.action === 'refresh' ? <SettingsRow label="Stop refresh" onPress={cancelCacheMaintenance}
        chevron={false} testID="settings-stop-refresh" /> : null}
    </SettingsGroup>
  );
}
