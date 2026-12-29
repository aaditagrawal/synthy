// Bookmarks (parity W17): positions saved in long tracks (Now Playing › Save my place, OpenSubsonic
// createBookmark), listed from getBookmarks. Tap resumes the exact song at the saved second; the menu
// can play from the start or delete the bookmark (confirmed, then re-read to verify it is gone).
// Bookmarks live only on the server, so the last list is kept in memory per account for offline use.

import { FlashList } from '@shopify/flash-list';
import { memo, useEffect, useState } from 'react';
import { RefreshControl, StyleSheet } from 'react-native';

import { friendlyMessage } from '@/api/errors';
import type { Bookmark } from '@/api/types';
import { downloads, useIsOffline } from '@/downloads';
import { confirmAction } from '@/features/actions/confirm';
import { formatDuration } from '@/lib/format';
import { player, usePlayerStore } from '@/player';
import { useDevices } from '@/player/outputs';
import { useSession } from '@/state/session';
import { showToast } from '@/state/ui';
import { SongRow, spacing } from '@/ui';

import { bookmarkSubtitle, checkedDeleteBookmark, toBookmarkItems, type BookmarkItem } from './bookmarks';
import { C, EmptyState, ErrorLine, Loading, M, ScreenFrame, TopBar, Txt, useArt, useBottomInset } from './kit';
import { goBack } from './nav';
import { OptionSheet } from './OptionSheet';
import { settle } from './settle';

/** Last list per account (not persisted: bookmarks are server state). */
const cache = new Map<string, Bookmark[]>();

const BookmarkRow = memo(function BookmarkRow({
  item,
  onPress,
  onMore,
}: {
  item: BookmarkItem;
  onPress: (item: BookmarkItem) => void;
  onMore: (item: BookmarkItem) => void;
}) {
  const art = useArt(item.coverArt || null, null, 55);
  const subtitle = bookmarkSubtitle(item);
  return (
    <SongRow
      title={item.title}
      subtitle={item.comment ? `${subtitle} · ${item.comment}` : subtitle}
      coverUri={art.uri}
      coverCacheKey={art.cacheKey}
      coverLocalUri={art.localUri}
      recyclingKey={`bm:${item.id}`}
      size="large"
      trailing="more"
      onPress={() => onPress(item)}
      onLongPress={() => onMore(item)}
      onMore={() => onMore(item)}
      style={styles.row}
    />
  );
});

export default function BookmarksScreen() {
  const bottom = useBottomInset();
  const client = useSession((s) => s.client);
  const accountId = useSession((s) => s.account?.id ?? null);
  const offline = useIsOffline();

  const [owned, setOwned] = useState<{ accountId: string | null; list: Bookmark[] | null }>(() => ({
    accountId,
    list: accountId ? (cache.get(accountId) ?? null) : null,
  }));
  const list = owned.accountId === accountId ? owned.list : accountId ? (cache.get(accountId) ?? null) : null;
  const store = (next: Bookmark[]) => {
    if (!accountId) return;
    cache.set(accountId, next);
    setOwned({ accountId, list: next });
  };
  const [attempt, setAttempt] = useState(0);
  const [pullAttempt, setPullAttempt] = useState<number | null>(null);
  const [failure, setFailure] = useState<{ run: string; message: string } | null>(null);
  const [menuFor, setMenuFor] = useState<BookmarkItem | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  const run = client && accountId && !offline ? `${accountId}\u0000${attempt}` : null;
  const loadError = run && failure?.run === run ? failure.message : null;
  const loading = !!run && list === null && !loadError;
  const refresh = () => setAttempt((n) => n + 1);

  useEffect(() => {
    if (!run || !client || !accountId) return;
    const ctrl = new AbortController();
    client
      .getBookmarks({ signal: ctrl.signal })
      .then((next) => {
        if (ctrl.signal.aborted) return;
        cache.set(accountId, next);
        setOwned({ accountId, list: next });
        setFailure(null);
      })
      .catch((e: unknown) => {
        if (!ctrl.signal.aborted) setFailure({ run, message: friendlyMessage(e) });
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setPullAttempt(null);
      });
    return () => ctrl.abort();
    // `run` changes with account, offline and attempt; a replaced client re-reads too.
  }, [run, client, accountId]);

  const items = list ? toBookmarkItems(list) : [];

  const resume = async (item: BookmarkItem, fromStart = false) => {
    if (offline && !downloads.isAvailableOffline(item.songId)) {
      showToast({ message: "You're offline and this song is not downloaded.", kind: 'error' });
      return;
    }
    // settle() instead of try/catch keeps this component compiled (PERF-05).
    const r = await settle(async () => {
      const version = useDevices.getState().outputVersion;
      const starting = player.playSongs([item.songId], 0, { kind: 'queue', title: 'Bookmarks' });
      const selected = usePlayerStore.getState().queue[0];
      await starting;
      // Source preparation can finish after a player switch or a different selection.
      const { outputVersion, remote, live } = useDevices.getState();
      if (fromStart || !(item.positionSec > 0) || outputVersion !== version) return;
      const { queue, index } = usePlayerStore.getState();
      const current = remote ? live?.index === 0 && live.queue === item.songId :
        index === 0 && queue[0] === selected && selected?.songId === item.songId;
      if (current) await player.seekTo(item.positionSec);
    });
    if (!r.ok) showToast({ message: r.error instanceof Error && r.error.message ? r.error.message : 'Could not start playback.', kind: 'error' });
  };

  const remove = async (item: BookmarkItem) => {
    if (!client || offline) {
      showToast({ message: 'Deleting a bookmark needs a connection to Navidrome.', kind: 'error' });
      return;
    }
    const ok = await confirmAction({
      title: 'Delete bookmark?',
      message: `Your saved place in “${item.title}” is removed on every device.`,
      confirm: 'Delete',
      cancel: 'Cancel',
      destructive: true,
    });
    if (!ok) return;
    setDeleting(item.id);
    const settled = await settle(() =>
      checkedDeleteBookmark(
        { deleteBookmark: (id) => client.deleteBookmark(id), getBookmarks: () => client.getBookmarks() },
        item.songId,
        friendlyMessage,
      ),
    );
    setDeleting(null);
    const r = settled.ok ? settled.value : { ok: false as const, message: friendlyMessage(settled.error), bookmarks: undefined };
    if (r.ok || r.bookmarks) store(r.bookmarks ?? []);
    if (r.ok) showToast({ message: 'Bookmark deleted', kind: 'success' });
    else showToast({ message: r.message, kind: 'error', action: { label: 'Refresh', onPress: refresh } });
  };

  const header = (
    <>
      <Txt variant="caption" style={styles.intro}>
        Places you saved in long tracks. Tap one to continue where you left off.
      </Txt>
      {offline && list ? (
        <Txt variant="caption" style={styles.note}>
          You’re offline. This is the last list from your server.
        </Txt>
      ) : null}
      {loadError && list ? <ErrorLine message={`Could not refresh bookmarks. ${loadError}`} onRetry={refresh} /> : null}
      {deleting ? (
        <Txt variant="caption" style={styles.note}>
          Deleting…
        </Txt>
      ) : null}
    </>
  );

  const empty = loading ? (
    <Loading />
  ) : loadError ? (
    <EmptyState title="Could not load bookmarks" body={loadError} action={{ label: 'Retry', onPress: refresh }} />
  ) : offline && !list ? (
    <EmptyState title="You're offline" body="Bookmarks are kept on your server. Connect to see them." />
  ) : (
    <EmptyState title="No bookmarks yet" body="In a long track, use Save my place on the player to come back to it later." />
  );

  return (
    <ScreenFrame>
      <TopBar onBack={goBack} heading="Bookmarks" />
      <FlashList
        data={items}
        keyExtractor={(i) => i.id}
        renderItem={({ item }) => <BookmarkRow item={item} onPress={(i) => void resume(i)} onMore={setMenuFor} />}
        ListHeaderComponent={header}
        ListEmptyComponent={empty}
        refreshControl={
          offline ? undefined : (
            <RefreshControl
              refreshing={pullAttempt !== null && pullAttempt === attempt}
              onRefresh={() => {
                setPullAttempt(attempt + 1);
                refresh();
              }}
              tintColor={C.textSecondary}
              colors={[C.accent]}
              progressBackgroundColor={C.surfaceSolid}
            />
          )
        }
        contentContainerStyle={{ paddingBottom: bottom }}
      />
      <OptionSheet
        visible={menuFor !== null}
        title={menuFor?.title}
        onClose={() => setMenuFor(null)}
        sections={[
          {
            options: menuFor
              ? [
                  { key: 'resume', label: `Resume at ${formatDuration(menuFor.positionSec)}`, icon: 'play', onSelect: () => void resume(menuFor) },
                  { key: 'start', label: 'Play from the start', icon: 'previous', onSelect: () => void resume(menuFor, true) },
                  {
                    key: 'delete',
                    label: 'Delete bookmark',
                    icon: 'trash',
                    destructive: true,
                    disabled: offline || deleting !== null,
                    onSelect: () => void remove(menuFor),
                  },
                ]
              : [],
          },
        ]}
      />
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  intro: { paddingHorizontal: M, paddingBottom: spacing.sm },
  note: { paddingHorizontal: M, paddingBottom: spacing.sm },
  row: { paddingHorizontal: M },
});
