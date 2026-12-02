// Downloads: saved-music summary with a storage bar, the observed queue gate (prior-art §c.2),
// then Downloading / Queued / Failed / Saved sections in one FlashList. Saved songs play as the
// "Downloads" context in the displayed order; queued and failed rows can be cancelled, retried
// or removed. Every write is awaited and failures are shown, never assumed to have worked.

import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import {
  downloads,
  downloadsSupported,
  useDownloadEntries,
  useDownloadsStore,
  useDownloadSummary,
  type DownloadRow,
} from '@/downloads';
import { openSongActions } from '@/features/actions';
import { confirmAction } from '@/features/actions/confirm';
import { EmptyState, ErrorLine, Loading, ScreenFrame, useBottomInset } from '@/features/library/kit';
import { goBack, openSettings } from '@/features/library/nav';
import { OptionSheet, type SheetOption } from '@/features/library/OptionSheet';
import { player, type PlayContext } from '@/player';
import { useSettings } from '@/state/settings';
import { showToast } from '@/state/ui';
import { spacing } from '@/ui/tokens';

import {
  buildDownloadSections,
  DOWNLOADS_TITLE,
  EMPTY_COPY,
  freeSpaceLine,
  gateBanner,
  playableOrder,
  REMOVE_ALL_CONFIRM,
  REMOVE_ONE_CONFIRM,
  savedSummary,
  storageSegments,
  UNSUPPORTED_COPY,
  type DownloadListItem,
  type GateActionKind,
} from './logic';
import { DownloadItem, GateCard, MoreButton, SectionHeader, SummaryCard, TitleBar } from './parts';
import { useDiskSpace } from './useDiskSpace';
import { useDownloadSongs } from './useDownloadSongs';

const CTX: PlayContext = { kind: 'downloads', title: 'Downloads' };

type Item = DownloadListItem<DownloadRow>;
type SectionItem = Extract<Item, { type: 'section' }>;

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? `${fallback} ${err.message}` : fallback;
}

export default function DownloadsScreen() {
  if (!downloadsSupported) return <UnsupportedScreen />;
  return <DownloadsList />;
}

function UnsupportedScreen() {
  return (
    <ScreenFrame>
      <TitleBar title={DOWNLOADS_TITLE} onBack={goBack} />
      <EmptyState title={UNSUPPORTED_COPY.title} body={UNSUPPORTED_COPY.body} />
    </ScreenFrame>
  );
}

type InitState = 'pending' | 'done' | 'failed';

/** Opens the engine for this account if the boot sequence has not yet (idempotent). */
function useEngineReady(initialized: boolean): { state: InitState; retry: () => void } {
  const [state, setState] = useState<InitState>('pending');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (initialized) return;
    let alive = true;
    downloads.init().then(
      () => {
        if (alive) setState('done');
      },
      () => {
        if (alive) setState('failed');
      },
    );
    return () => {
      alive = false;
    };
  }, [initialized, attempt]);
  return {
    state: initialized ? 'done' : state,
    retry: () => {
      setState('pending');
      setAttempt((a) => a + 1);
    },
  };
}

function DownloadsList() {
  const bottom = useBottomInset();
  const accountId = useDownloadsStore((s) => s.accountId);
  const initialized = useDownloadsStore((s) => s.initialized);
  const rows = useDownloadEntries();
  const readyCount = useDownloadSummary((s) => s.readyCount);
  const readyBytes = useDownloadSummary((s) => s.readyBytes);
  const activeCount = useDownloadSummary((s) => s.activeCount);
  const queuedCount = useDownloadSummary((s) => s.queuedCount);
  const failedCount = useDownloadSummary((s) => s.failedCount);
  const gate = useDownloadSummary((s) => s.gate);
  const retryAt = useDownloadSummary((s) => s.retryAt);
  // Saved bytes and the number of rows change whenever files are written or deleted.
  const disk = useDiskSpace(readyBytes + rows.length);
  const engine = useEngineReady(initialized);
  const [menuOpen, setMenuOpen] = useState(false);

  const items = buildDownloadSections(rows);
  const ids = items.flatMap((i) => (i.type === 'row' ? [i.row.songId] : []));
  const lookup = useDownloadSongs(accountId, ids);
  const pending = activeCount + queuedCount;
  const banner = gateBanner(gate, { pending }, retryAt);
  const segments = storageSegments(readyBytes, disk.free, disk.total);
  const freeLine = freeSpaceLine(disk.free, disk.total);
  const hasRows = items.length > 0;

  // ---- actions

  const playFrom = async (songId: string) => {
    const order = playableOrder(items, (id) => lookup.songs.has(id));
    const start = order.indexOf(songId);
    if (start < 0) {
      showToast({ message: 'This song is not in your library on this device. Sync your library, then try again.', kind: 'error' });
      return;
    }
    try {
      await player.playSongs(order, start, CTX);
    } catch (err) {
      showToast({ message: errorText(err, 'Could not play your downloads.'), kind: 'error' });
    }
  };

  const onPress = (songId: string) => {
    const status = useDownloadsStore.getState().entries[songId]?.status;
    if (status === 'ready') void playFrom(songId);
    else openSongActions(songId, { context: CTX });
  };

  const onMore = (songId: string) => openSongActions(songId, { context: CTX });

  const onCancel = (songId: string) => {
    downloads.cancel(songId);
    showToast({ message: 'Download cancelled', action: { label: 'Undo', onPress: () => downloads.retry(songId) } });
  };

  const onRetry = (songId: string) => downloads.retry(songId);

  const onRemove = async (songId: string) => {
    const status = useDownloadsStore.getState().entries[songId]?.status;
    // Only a saved copy needs the question; a failed row has nothing on the device yet.
    if (status === 'ready') {
      const ok = await confirmAction(REMOVE_ONE_CONFIRM);
      if (!ok) return;
    }
    try {
      await downloads.remove([songId]);
    } catch (err) {
      showToast({ message: errorText(err, 'Could not remove the download.'), kind: 'error' });
    }
  };

  const removeAll = async () => {
    const ok = await confirmAction(REMOVE_ALL_CONFIRM);
    if (!ok) return;
    try {
      await downloads.removeAll();
      showToast('Downloads removed');
    } catch (err) {
      showToast({ message: errorText(err, 'Could not remove downloads.'), kind: 'error' });
    }
  };

  const onGateAction = (kind: GateActionKind) => {
    switch (kind) {
      case 'resume':
        downloads.resumeAll();
        return;
      case 'retryNow': {
        // Skips the backoff wait: retry the rows waiting on it, then let the drain continue.
        const entries = useDownloadsStore.getState().entries;
        for (const r of Object.values(entries)) if (r.status === 'queued' && r.retryAt !== null) downloads.retry(r.songId);
        downloads.resumeAll();
        return;
      }
      case 'settings':
        openSettings('downloads');
        return;
      case 'goOnline':
        useSettings.getState().set('offlineMode', false);
        return;
      case 'account':
        openSettings('account');
        return;
    }
  };

  const sectionAction = (item: SectionItem): { label: string; onPress: () => void } | null => {
    switch (item.section) {
      case 'failed':
        return { label: 'Retry all', onPress: () => downloads.retryAll() };
      case 'ready':
        return { label: 'Remove all', onPress: () => void removeAll() };
      case 'active':
        return gate === 'paused' ? null : { label: 'Pause', onPress: () => downloads.pauseAll() };
      case 'queued':
        // Pause sits on the first pending section; while paused the gate card offers Resume.
        return activeCount > 0 || gate === 'paused' ? null : { label: 'Pause', onPress: () => downloads.pauseAll() };
    }
  };

  const menu: SheetOption[] = [];
  if (gate === 'paused') menu.push({ key: 'resume', label: 'Resume downloads', onSelect: () => downloads.resumeAll() });
  else if (pending > 0) menu.push({ key: 'pause', label: 'Pause downloads', onSelect: () => downloads.pauseAll() });
  if (failedCount > 0) menu.push({ key: 'retry', label: 'Retry failed downloads', onSelect: () => downloads.retryAll() });
  menu.push({ key: 'settings', label: 'Download settings', onSelect: () => openSettings('downloads') });
  if (hasRows) {
    // The confirm dialog waits for the sheet to finish closing (iOS drops alerts shown mid-dismiss).
    menu.push({ key: 'removeAll', label: 'Remove all downloads', destructive: true, onSelect: () => setTimeout(() => void removeAll(), 350) });
  }
  const pick = (o: SheetOption) => () => {
    setMenuOpen(false);
    o.onSelect();
  };

  // ---- render

  // `sm` under the header cards + a section's 16 pt top = the 24 pt section gap.
  const header = (
    <View style={{ paddingBottom: spacing.sm }}>
      {/* With nothing on the device the empty state says it once; no zero summary above it. */}
      {hasRows || readyCount > 0 ? (
        <SummaryCard summary={savedSummary(readyCount, readyBytes)} freeLine={freeLine} segments={segments} />
      ) : null}
      {banner ? <GateCard banner={banner} onAction={() => banner.action && onGateAction(banner.action.kind)} /> : null}
      {lookup.error ? <ErrorLine message="Could not read song details on this device." onRetry={lookup.retry} /> : null}
    </View>
  );

  // Rows read these through the render callback; passing them as extraData re-renders visible cells.
  const extra = { songs: lookup.songs, settled: lookup.settled, gate, activeCount, failedCount };

  const renderItem = ({ item }: { item: Item }) => {
    if (item.type === 'section') {
      return <SectionHeader title={item.title} notes={item.notes} action={sectionAction(item)} />;
    }
    return (
      <DownloadItem
        row={item.row}
        section={item.section}
        song={lookup.songs.get(item.row.songId)}
        looked={lookup.settled || lookup.songs.has(item.row.songId)}
        onPress={onPress}
        onMore={onMore}
        onCancel={onCancel}
        onRetry={onRetry}
        onRemove={(id) => void onRemove(id)}
      />
    );
  };

  const empty =
    engine.state === 'pending' ? (
      <Loading />
    ) : engine.state === 'failed' ? (
      <ErrorLine message="Could not open downloads on this device." onRetry={engine.retry} />
    ) : (
      <EmptyState
        title={EMPTY_COPY.title}
        body={EMPTY_COPY.body}
        action={{ label: EMPTY_COPY.action, onPress: () => router.navigate('/(tabs)/library') }}
      />
    );

  return (
    <ScreenFrame>
      <TitleBar title={DOWNLOADS_TITLE} onBack={goBack} right={<MoreButton label="Download options" onPress={() => setMenuOpen(true)} />} />
      <FlashList
        data={items}
        keyExtractor={(it) => it.key}
        getItemType={(it) => (it.type === 'section' ? 'section' : `row:${it.section}`)}
        renderItem={renderItem}
        extraData={extra}
        ListHeaderComponent={header}
        ListEmptyComponent={empty}
        contentContainerStyle={{ paddingBottom: bottom }}
        showsVerticalScrollIndicator={false}
      />
      <OptionSheet
        visible={menuOpen}
        title={DOWNLOADS_TITLE}
        sections={[{ options: menu.map((o) => ({ ...o, onSelect: pick(o) })) }]}
        onClose={() => setMenuOpen(false)}
      />
    </ScreenFrame>
  );
}
