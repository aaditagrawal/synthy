import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { useCallback, useState } from 'react';
import { RefreshControl, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { serverLabel } from '@/api/authCore';
import { syncLibrary, useSyncStore } from '@/db/sync';
import { isOfflineNow, useIsOffline } from '@/downloads/network';
import { openAlbumActions, openPlaylistActions, openSongActions } from '@/features/actions';
import { signOutOfAccount } from '@/features/auth/signOut';
import { TAB_HREF } from '@/features/chrome/routes';
import { StatusBarScrim } from '@/features/chrome/StatusBarScrim';
import { useHasMiniPlayer } from '@/features/chrome/useMiniPlayer';
import { openAlbum, openBrowse, openDownloads, openPlaylist } from '@/features/library/nav';
import type { MixPreset } from '@/mixes';
import { player, usePlayerStore, type PlayContext } from '@/player';
import { canEditQueue, useDevices } from '@/player/outputs';
import { useSession } from '@/state/session';
import { useSettings } from '@/state/settings';
import { showToast, useUi } from '@/state/ui';
import { GlowBackground } from '@/ui/components/GlowBackground';
import { useBottomInset } from '@/ui/components/Screen';
import { colors } from '@/ui/tokens';

import { HomeBanner } from './HomeBanner';
import { HomeHeader } from './HomeHeader';
import { AlbumCarousel, HomeSongRow, MixCarousel, NoteRow, PlaylistCarousel, SectionRow, SessionCarousel } from './HomeRows';
import { refreshActivity } from './notifications';
import { playPreset } from './playPreset';
import { homeItemType, isLoadedSession, sectionInsets, type SeeAllTarget } from './sections';
import { firstSyncCopy } from './syncCopy';
import { useBellActivity } from './useActivity';
import { useHomeData, type HomeFeedItem } from './useHomeData';
import { useContinueBanner } from './useRemoteQueue';

const DAILY_CONTEXT: PlayContext = { kind: 'mix', id: 'daily', title: 'Daily mixtape' };
/** Pull-to-refresh spins at most this long; a long full sync keeps reporting in the sync banner. */
const REFRESH_SPIN_MS = 8_000;

function openSeeAll(target: SeeAllTarget): void {
  switch (target) {
    case 'trending':
    case 'recent':
    case 'newest':
    case 'random':
    case 'playlists':
      openBrowse(target);
      return;
    default:
      return;
  }
}

function seeAllFor(target: SeeAllTarget | null): (() => void) | undefined {
  // Mixes, Rediscover and the Daily mixtape have no longer list to open (no browse route).
  if (!target || target === 'rediscover' || target === 'daily' || target === 'mixes') return undefined;
  return () => openSeeAll(target);
}

// Async card actions live outside the component: React Compiler cannot optimise a component containing try/finally
// (performance review PERF-05), and HomeScreen renders the whole feed.

async function playMixCard(preset: MixPreset, setBusy: (id: string | null) => void): Promise<void> {
  setBusy(preset.id);
  try {
    const message = await playPreset(preset);
    if (message) showToast({ message, kind: 'info' });
  } catch {
    showToast({ message: 'This mix could not be made. Try again.', kind: 'error' });
  } finally {
    setBusy(null);
  }
}

/**
 * Parity W21: an earlier queue comes back only from this explicit tap. The card promises playback, so a restored
 * session starts unless something else took over while it loaded (then the player's own guard already won).
 */
async function resumeSessionCard(id: string, setBusy: (id: string | null) => void): Promise<void> {
  const version = useDevices.getState().outputVersion;
  if (!canEditQueue(version)) return;
  setBusy(id);
  try {
    const session = usePlayerStore.getState().recentSessions.find((r) => r.id === id);
    await player.resumeQueueSession(id);
    if (!canEditQueue(version)) return;
    const s = usePlayerStore.getState();
    const loaded = { head: s.queue[0]?.occurrenceId ?? null, length: s.queue.length, title: s.context?.title ?? 'Queue' };
    if (session && isLoadedSession(session, loaded) && !s.playIntent && !s.liveStream) player.play();
  } catch {
    showToast({ message: 'That session could not be restored. Try again.', kind: 'error' });
  } finally {
    setBusy(null);
  }
}

export function HomeScreen() {
  const insets = useSafeAreaInsets();
  const account = useSession((s) => s.account);
  const authError = useSession((s) => s.authError);
  const displayName = account?.displayName?.trim() || account?.username || '';
  const unseen = useBellActivity();
  const home = useHomeData();
  const offline = useIsOffline();
  const offlineMode = useSettings((s) => s.offlineMode);
  const syncPhase = useSyncStore((s) => s.phase);
  const syncRunning = useSyncStore((s) => s.running);
  const syncDone = useSyncStore((s) => s.done);
  const syncTotal = useSyncStore((s) => s.total);
  const syncError = useSyncStore((s) => s.error);
  const currentId = usePlayerStore((s) => s.current?.id ?? null);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const hasMini = useHasMiniPlayer();
  const remote = useContinueBanner();
  const bottom = useBottomInset(hasMini ? 'chrome' : 'tabs');
  const [busyMix, setBusyMix] = useState<string | null>(null);
  const [busySession, setBusySession] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const server = account ? serverLabel(account.baseUrl) : 'your server';
  const firstSync = firstSyncCopy(
    { phase: syncPhase, running: syncRunning, done: syncDone, total: syncTotal, error: syncError },
    home.libraryEmpty,
    server,
  );

  const onRefresh = useCallback(async () => {
    if (isOfflineNow()) {
      // No requests while offline (review F01); the offline banner already explains why nothing refreshes.
      home.reload();
      return;
    }
    setRefreshing(true);
    const work = Promise.allSettled([syncLibrary(), refreshActivity()]);
    remote.check(true);
    await Promise.race([work, new Promise((r) => setTimeout(r, REFRESH_SPIN_MS))]);
    home.reload();
    setRefreshing(false);
  }, [remote, home]);

  const onPlayDaily = useCallback((queue: readonly string[], index: number) => {
    void player.playSongs([...queue], index, DAILY_CONTEXT);
  }, []);

  const onPlayMix = useCallback((preset: MixPreset) => void playMixCard(preset, setBusyMix), []);
  const onResumeSession = useCallback((id: string) => void resumeSessionCard(id, setBusySession), []);

  const renderItem = useCallback(
    ({ item, index }: { item: HomeFeedItem; index: number }) => {
      switch (item.type) {
        case 'section': {
          const inset = sectionInsets(home.items, index);
          return (
            <SectionRow
              title={item.title}
              top={inset.top}
              bottom={inset.bottom}
              onSeeAll={seeAllFor(item.seeAll)}
              onPlayAll={
                item.action === 'playAll'
                  ? () => {
                      const first = home.items.find((i) => i.type === 'song');
                      if (first?.type === 'song') void player.playMix({ songIds: [...first.queue] }, DAILY_CONTEXT);
                    }
                  : undefined
              }
            />
          );
        }
        case 'albums':
          return <AlbumCarousel albums={item.albums} variant={item.variant} onOpen={openAlbum} onMore={openAlbumActions} />;
        case 'song':
          return (
            <HomeSongRow
              song={item.song}
              index={item.index}
              current={item.song.id === currentId}
              playing={item.song.id === currentId && isPlaying}
              onPress={(index) => onPlayDaily(item.queue, index)}
              onLongPress={(songId) => openSongActions(songId, { context: DAILY_CONTEXT })}
            />
          );
        case 'mixes':
          return <MixCarousel mixes={item.mixes} busyId={busyMix} onPlay={onPlayMix} />;
        case 'sessions':
          return <SessionCarousel sessions={item.sessions} busyId={busySession} onResume={onResumeSession} />;
        case 'playlists':
          return <PlaylistCarousel playlists={item.playlists} onOpen={openPlaylist} onMore={openPlaylistActions} />;
        case 'note':
          return <NoteRow message={item.message} beforeContent={!!home.items[index + 1] && home.items[index + 1].type !== 'section'} />;
      }
    },
    [currentId, isPlaying, busyMix, busySession, onPlayDaily, onPlayMix, onResumeSession, home.items],
  );

  const controlling = useDevices(s => s.remote);
  const banner = controlling ? null : remote.banner;
  const header = (
    <View style={{ paddingTop: insets.top }}>
      <HomeHeader
        displayName={displayName}
        unseen={unseen}
        onAvatar={() => {
          useUi.getState().setLastTab('profile');
          router.navigate(TAB_HREF.profile);
        }}
        onBell={() => router.push('/notifications')}
      />
      <View>
        {authError ? (
          <HomeBanner
            icon="lock"
            tone="warning"
            title="Sign in again to keep syncing"
            message={authError}
            actions={[{ label: 'Sign in', primary: true, onPress: () => void signOutOfAccount() }]}
          />
        ) : null}
        {banner ? (
          <HomeBanner
            icon="speaker"
            title={`Continue from ${banner.offer.changedBy.trim().replace(/^(?:beatly|rill)$/i, 'Synthy') || 'another device'}`}
            message={
              banner.song
                ? `${banner.song.title} · ${banner.offer.songIds.length.toLocaleString('en-US')} songs in the queue`
                : `${banner.offer.songIds.length.toLocaleString('en-US')} songs in the queue`
            }
            actions={[
              { label: 'Not now', onPress: remote.dismiss },
              { label: 'Continue', primary: true, onPress: remote.accept },
            ]}
          />
        ) : null}
        {firstSync ? (
          <HomeBanner
            icon={firstSync.failed ? 'alert' : 'refresh'}
            tone={firstSync.failed ? 'warning' : 'default'}
            title={firstSync.title}
            message={
              home.usingServerFallback && !firstSync.failed
                ? `${firstSync.message}. You can browse the album previews below.`
                : firstSync.message
            }
            progress={firstSync.failed ? undefined : firstSync.progress}
            actions={firstSync.failed ? [{ label: 'Retry', primary: true, onPress: () => void syncLibrary({ force: true }) }] : undefined}
          />
        ) : null}
        {offline && !home.libraryEmpty ? (
          <HomeBanner
            icon="offline"
            title={offlineMode ? 'Offline mode is on' : "You're offline"}
            message="Showing your library from this device. Saved music plays without a connection."
            actions={[{ label: 'Downloads', onPress: openDownloads }]}
          />
        ) : null}
        {offline && home.libraryEmpty && !firstSync ? (
          <HomeBanner
            icon="offline"
            title={offlineMode ? 'Offline mode is on' : "You're offline"}
            message={
              home.usingServerFallback ? 'Showing saved album previews. Library sync resumes when you go online.' : offlineMode
                ? `Your library is not on this device yet. Turn off Offline mode in Settings to sync with ${server}.`
                : `Your library is not on this device yet. It syncs with ${server} when you are back online.`
            }
          />
        ) : null}
      </View>
    </View>
  );

  return (
    <View style={styles.root}>
      <GlowBackground variant="home" />
      <FlashList
        data={home.items}
        renderItem={renderItem}
        keyExtractor={(item) => item.key}
        getItemType={homeItemType}
        extraData={`${currentId}:${isPlaying}:${busyMix}:${busySession}`}
        ListHeaderComponent={header}
        // Shelves and banners load above the fold; keep the feed at the top instead of anchoring a lower row.
        maintainVisibleContentPosition={{ disabled: true }}
        contentContainerStyle={{ paddingBottom: bottom }}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void onRefresh()}
            tintColor={colors.text}
            colors={[colors.magenta]}
            progressBackgroundColor={colors.sheet}
            progressViewOffset={insets.top}
          />
        }
      />
      <StatusBarScrim variant="home" />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
});
