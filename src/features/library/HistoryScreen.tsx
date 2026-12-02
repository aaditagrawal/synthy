// Listening history (/history): local plays from SQLite, newest first, grouped by day. Tap plays the
// history from that row on; the overflow opens the shared song actions; "Clear" wipes the local log
// after a confirm (server play counts and scrobbles are not touched).

import { FlashList } from '@shopify/flash-list';
import { memo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { clearHistory, recentHistory, type HistoryEntryRow } from '@/db/repo/history';
import type { SongRow } from '@/db/types';
import { openSongActions } from '@/features/actions';
import { confirmAction } from '@/features/actions/confirm';
import { player, type PlayContext } from '@/player';
import { showToast } from '@/state/ui';
import { spacing } from '@/ui/tokens';

import { groupByDay, historyQueue, historySubtitle, playsLabel, timeOfDay, type HistoryListItem } from './history';
import { EmptyState, ErrorLine, Loading, M, RHYTHM, ScreenFrame, TextAction, TopBar, Txt, useBottomInset, useNow } from './kit';
import { goBack } from './nav';
import { SongItem } from './rows';
import { settle } from './settle';
import { usePagedRows } from './usePaged';
import { ServerHistoryScreen } from './ServerHistoryScreen';

type Entry = HistoryEntryRow & { song: SongRow };
type Item = HistoryListItem<Entry>;

const PAGE = 100;
const CTX: PlayContext = { kind: 'library', id: 'history', title: 'Listening history' };

/** Device clock preference; Intl is available on Hermes, fall back to 24 h. */
const HOUR12 = (() => {
  try {
    return new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hour12 === true;
  } catch {
    return false;
  }
})();

const entryKey = (e: Entry) => `h:${e.id}`;
const entryTime = (e: Entry) => e.playedAt;

const openActions = (s: SongRow) => openSongActions(s.id, { context: CTX });

const HistoryRow = memo(function HistoryRow({
  entry,
  index,
  onPlay,
}: {
  entry: Entry;
  index: number;
  onPlay: (index: number) => void;
}) {
  const artist = entry.song.displayArtist || entry.song.artist;
  return (
    <SongItem
      song={entry.song}
      index={index}
      subtitle={historySubtitle(entry, artist, timeOfDay(entry.playedAt, HOUR12))}
      onPress={(_s, i) => onPlay(i)}
      onMore={openActions}
      dimmed={entry.skipped}
    />
  );
});

async function runClear(): Promise<void> {
  try {
    await clearHistory();
    showToast({ message: 'Listening history cleared', kind: 'success' });
  } catch {
    // Already confirmed once: Retry clears without asking again.
    showToast({
      message: 'Could not clear listening history. Your plays are still on this device.',
      kind: 'error',
      action: { label: 'Retry', onPress: () => void runClear() },
    });
  }
}

function startPlayback(ids: string[], index: number): void {
  player.playSongs(ids, index, CTX).catch(() =>
    showToast({ message: 'Could not start playback.', kind: 'error', action: { label: 'Retry', onPress: () => startPlayback(ids, index) } }),
  );
}

export default function HistoryScreen() {
  const [server, setServer] = useState(false);
  return server ? <ServerHistoryScreen onDevice={() => setServer(false)} /> : <DeviceHistory onServer={() => setServer(true)} />;
}

function DeviceHistory({ onServer }: { onServer(): void }) {
  const bottom = useBottomInset();
  const now = useNow(60_000);
  const [clearing, setClearing] = useState(false);
  const paged = usePagedRows<Entry>('history', ['history', 'songs'], (offset, limit) => recentHistory(limit, offset), { pageSize: PAGE });

  const items: Item[] = groupByDay(paged.rows, entryTime, entryKey, now, { partialTail: !paged.done });
  // Entries in list order (duplicates from overlapping pages already dropped), for "play from here".
  const kept: Entry[] = [];
  for (const it of items) if (it.type === 'entry') kept.push(it.entry);

  const playFrom = (index: number) => {
    const q = historyQueue(
      kept.map((e) => e.songId),
      index,
    );
    if (q.ids.length) startPlayback(q.ids, q.index);
  };

  const clear = async () => {
    const ok = await confirmAction({
      title: 'Clear listening history?',
      message: 'This removes your plays on this device. Play counts in Navidrome stay as they are.',
      confirm: 'Clear',
      destructive: true,
    });
    if (!ok) return;
    setClearing(true);
    // settle() instead of try/finally keeps this component compiled (PERF-05); runClear reports its own errors.
    await settle(runClear);
    setClearing(false);
  };

  const hasRows = kept.length > 0;
  const loadError = paged.error ? 'Could not read your listening history.' : null;

  // Clearing needs a confirm and is unavailable while there is nothing to clear (prior-art f.2).
  const clearAction = hasRows ? (
    <TextAction label={clearing ? 'Clearing…' : 'Clear'} accessibilityLabel="Clear listening history" busy={clearing} onPress={() => void clear()} />
  ) : null;

  const empty = paged.loading ? (
    <Loading />
  ) : loadError ? (
    <EmptyState title="History unavailable" body={loadError} action={{ label: 'Retry', onPress: paged.reload }} />
  ) : (
    <EmptyState title="No plays yet" body="Songs you play on this device show up here, newest first." />
  );

  return (
    <ScreenFrame>
      <TopBar onBack={goBack} heading="Listening history" right={clearAction} />
      <View style={styles.source}>
        <Txt variant="rowMeta">Plays recorded by Synthy on this device.</Txt>
        <TextAction label="Recent albums from Navidrome" onPress={onServer} />
      </View>
      <FlashList
        data={items}
        keyExtractor={(i) => i.key}
        getItemType={(i) => i.type}
        renderItem={({ item, index }) =>
          item.type === 'day' ? (
            <View style={[styles.day, index === 0 && styles.dayFirst]}>
              <Txt variant="section" accessibilityRole="header" numberOfLines={1} style={styles.flex}>
                {item.label}
              </Txt>
              {/* The oldest loaded day may continue on the next page: no count until it is complete. */}
              {item.partial ? null : <Txt variant="rowMeta">{playsLabel(item.count)}</Txt>}
            </View>
          ) : (
            <HistoryRow entry={item.entry} index={item.index} onPlay={playFrom} />
          )
        }
        ListEmptyComponent={empty}
        ListFooterComponent={
          hasRows && loadError ? (
            // A failed re-read of a fully loaded list has no next page: Retry re-reads from the top.
            <ErrorLine message={loadError} onRetry={paged.done ? paged.reload : paged.loadMore} />
          ) : paged.loadingMore ? (
            <Loading style={styles.more} />
          ) : null
        }
        // After a failed page, wait for Retry instead of re-requesting on every end-reached event.
        onEndReached={loadError ? undefined : paged.loadMore}
        onEndReachedThreshold={0.6}
        contentContainerStyle={{ paddingBottom: bottom }}
      />
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  source: { paddingHorizontal: M, paddingBottom: spacing.lg, gap: spacing.sm },
  flex: { flex: 1 },
  // Day headers follow the section rhythm: 24 pt after the previous day's rows, 12 pt to the first row.
  day: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: M, paddingTop: RHYTHM.sectionTopAfterRows, paddingBottom: RHYTHM.titleToRows },
  // The first day sits right under PageHeader, which already leaves `titleGap`.
  dayFirst: { paddingTop: 0 },
  more: { paddingVertical: spacing.lg },
});

