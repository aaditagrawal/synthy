import { FlashList } from '@shopify/flash-list';
import { router, type Href } from 'expo-router';
import { memo, useCallback, useState } from 'react';
import { Alert, Pressable, RefreshControl, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { listSongIds } from '@/db/repo/songs';
import { syncLibrary, useSyncStore } from '@/db/sync';
import type { PlaylistRow, SongRow } from '@/db/types';
import { isOfflineNow, useDownloadSummary } from '@/downloads';
import { openPlaylistActions, openSongActions } from '@/features/actions';
import { beginAddAccount } from '@/features/auth/addAccount';
import { signOutOfAccount } from '@/features/auth/signOut';
import { useCoverSource } from '@/features/chrome/Cover';
import { AccountAvatar } from '@/features/chrome/AccountAvatar';
import { StatusBarScrim } from '@/features/chrome/StatusBarScrim';
import { TAB_HREF } from '@/features/chrome/routes';
import { useHasMiniPlayer } from '@/features/chrome/useMiniPlayer';
import { reservePlayback } from '@/features/home/playbackIntent';
import { openBrowse, openDownloads, openHistory, openLiked, openPlaylist, openSettings } from '@/features/library/nav';
import { formatCount } from '@/lib/format';
import { player, usePlayerStore, type PlayContext } from '@/player';
import { useSession } from '@/state/session';
import { useUi } from '@/state/ui';
import { AppText, useTitleLines } from '@/ui/components/AppText';
import { GlowBackground } from '@/ui/components/GlowBackground';
import { useBottomInset } from '@/ui/components/Screen';
import { SectionHeader } from '@/ui/components/SectionHeader';
import { SongRow as UiSongRow } from '@/ui/components/SongRow';
import { SquareCard } from '@/ui/components/SquareCard';
import { hitSlopFor } from '@/ui/hitSlop';
import { Icon } from '@/ui/icons';
import { colors, metrics, radii, spacing } from '@/ui/tokens';
import { cardCaptionHeight } from '@/ui/textScale';

import { AccountsSheet } from './AccountsSheet';
import { downloadsValue, emptySectionNote, type LibraryStatus } from './format';
import { LikedCard } from './LikedCard';
import { SettingsEntries, type SettingsEntry } from './SettingsEntries';
import { StatsRow, type Stat } from './StatsRow';
import { useProfileData, useProfileIdentity } from './useProfileData';

const AVATAR = 80;
const CARD = 136;
const LIKED_CONTEXT: PlayContext = { kind: 'liked', title: 'Liked Songs' };
const RECENT_CONTEXT: PlayContext = { kind: 'library', title: 'Recently played' };
/** Pull-to-refresh spins at most this long; a long full sync keeps reporting in the sync banner. */
const REFRESH_SPIN_MS = 8_000;
/** The 34 pt Edit Profile pill keeps the board size; its touch area reaches 48 pt (parity W25). */
const EDIT_SLOP = hitSlopFor(100, 34);

function openMixes(): void {
  router.push('/mixes' as Href);
}

/** Starred artists live under Library › Favorites › Artists (the tab opens on Favorites). */
function openFollowing(): void {
  useUi.getState().setLastTab('library');
  router.navigate(TAB_HREF.library);
}

/** Same order as the Liked Songs page opens with (most recently liked first). */
async function playLiked(): Promise<void> {
  // Reserved before the read so a pause, another queue or an account switch meanwhile wins (review F03).
  const intent = reservePlayback();
  try {
    const ids = await listSongIds({ starredOnly: true, sort: 'starred' });
    if (!ids.length || !intent.current) return;
    intent.release();
    await player.playSongs(ids, 0, LIKED_CONTEXT);
  } finally {
    intent.release();
  }
}

function confirmSignOut(): void {
  Alert.alert('Sign out?', 'Playback stops. Downloads stay on this device and come back when you sign in to this account again.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Sign out', style: 'destructive', onPress: () => void signOutOfAccount() },
  ]);
}

// ---------------------------------------------------------------------------------------------
// Header

const ProfileHeader = memo(function ProfileHeader({ name, username }: { name: string; username: string }) {
  const lines = useTitleLines();
  return (
    <View style={styles.header}>
      <AccountAvatar size={AVATAR} />
      <View style={styles.identity}>
        <AppText variant="greeting" numberOfLines={lines}>
          {name}
        </AppText>
        <AppText variant="captionSmall" style={styles.handle} numberOfLines={lines}>
          @{username}
        </AppText>
      </View>
      <Pressable
        onPress={() => openSettings()}
        accessibilityRole="button"
        accessibilityLabel="Edit profile"
        hitSlop={EDIT_SLOP}
        style={({ pressed }) => [styles.editPill, pressed && styles.pressed]}
      >
        <AppText variant="chip">Edit Profile</AppText>
        <Icon name="edit" size={14} color={colors.text} />
      </Pressable>
    </View>
  );
});

// ---------------------------------------------------------------------------------------------
// Playlists rail

const PlaylistTile = memo(function PlaylistTile({ playlist }: { playlist: PlaylistRow }) {
  const cover = useCoverSource(playlist.coverArt, CARD);
  return (
    <SquareCard
      title={playlist.name}
      subtitle={formatCount(playlist.songCount, 'song')}
      coverUri={cover.uri}
      coverCacheKey={cover.cacheKey}
      coverLocalUri={cover.localUri}
      recyclingKey={playlist.id}
      width={CARD}
      fallbackIcon="queue"
      onPress={() => openPlaylist(playlist.id)}
      onLongPress={() => openPlaylistActions(playlist.id)}
      onMore={() => openPlaylistActions(playlist.id)}
    />
  );
});

function RailGap() {
  return <View style={styles.railGap} />;
}

const PlaylistRail = memo(function PlaylistRail({ playlists }: { playlists: readonly PlaylistRow[] }) {
  const { fontScale } = useWindowDimensions();
  return (
    <View style={{ height: CARD + cardCaptionHeight(fontScale) }}>
      <FlashList
        horizontal
        data={playlists}
        renderItem={({ item }) => <PlaylistTile playlist={item} />}
        keyExtractor={(p) => p.id}
        ItemSeparatorComponent={RailGap}
        contentContainerStyle={styles.railContent}
        showsHorizontalScrollIndicator={false}
      />
    </View>
  );
});

// ---------------------------------------------------------------------------------------------
// Recently played

interface RecentRowProps {
  song: SongRow;
  index: number;
  current: boolean;
  playing: boolean;
  onPlay(index: number): void;
}

const RecentRow = memo(function RecentRow({ song, index, current, playing, onPlay }: RecentRowProps) {
  const cover = useCoverSource(song.coverArt, metrics.songThumb.large);
  return (
    <UiSongRow
      title={song.title}
      subtitle={song.displayArtist || song.artist}
      coverUri={cover.uri}
      coverCacheKey={cover.cacheKey}
      coverLocalUri={cover.localUri}
      recyclingKey={song.id}
      explicit={song.explicit}
      size="large"
      trailing="more"
      active={current}
      playing={playing}
      liked={song.starredAt !== null}
      onPress={() => onPlay(index)}
      onLongPress={() => openSongActions(song.id, { context: RECENT_CONTEXT })}
      onMore={() => openSongActions(song.id, { context: RECENT_CONTEXT })}
      style={styles.songRow}
    />
  );
});

function Note({ children }: { children: string }) {
  return (
    <AppText variant="emptyBody" style={styles.note}>
      {children}
    </AppText>
  );
}

// ---------------------------------------------------------------------------------------------
// Screen

export function ProfileScreen() {
  const insets = useSafeAreaInsets();
  const identity = useProfileIdentity();
  const data = useProfileData();
  const currentId = usePlayerStore((s) => s.current?.id ?? null);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const hasMini = useHasMiniPlayer();
  const dlSupported = useDownloadSummary((s) => s.supported);
  const dlReady = useDownloadSummary((s) => s.readyCount);
  const dlBytes = useDownloadSummary((s) => s.readyBytes);
  const dlActive = useDownloadSummary((s) => s.activeCount);
  const dlQueued = useDownloadSummary((s) => s.queuedCount);
  const synced = useSyncStore((s) => s.lastFullSyncAt !== undefined);
  const syncing = useSyncStore((s) => s.running);
  const bottom = useBottomInset(hasMini ? 'chrome' : 'tabs');
  const [refreshing, setRefreshing] = useState(false);
  const accountCount = useSession((s) => s.retainedAccounts.length);
  const [accountsOpen, setAccountsOpen] = useState(false);

  const { reload, recent } = data;
  const onRefresh = useCallback(async () => {
    if (isOfflineNow()) {
      // No requests while offline (review F01): just re-read the local library.
      reload();
      return;
    }
    setRefreshing(true);
    await Promise.race([syncLibrary().catch(() => undefined), new Promise((r) => setTimeout(r, REFRESH_SPIN_MS))]);
    reload();
    setRefreshing(false);
  }, [reload]);

  const onPlayRecent = useCallback(
    (index: number) => {
      const ids = recent.map((s) => s.id);
      if (ids.length) void player.playSongs(ids, index, RECENT_CONTEXT);
    },
    [recent],
  );

  const stats = data.stats;
  const statItems: Stat[] = [
    { key: 'liked', value: stats?.likedSongs ?? null, label: 'Liked Songs', onPress: openLiked },
    { key: 'playlists', value: stats?.playlists ?? null, label: 'Playlists', onPress: () => openBrowse('playlists') },
    { key: 'following', value: stats?.following ?? null, label: 'Following', onPress: openFollowing },
    { key: 'downloads', value: stats?.downloads ?? null, label: 'Downloads', onPress: openDownloads },
  ];

  const entries: SettingsEntry[] = [
    { key: 'settings', icon: 'settings', label: 'Settings', value: identity?.server, onPress: () => openSettings() },
    {
      key: 'downloads',
      icon: 'download',
      label: 'Downloads',
      value: downloadsValue({ supported: dlSupported, readyCount: dlReady, readyBytes: dlBytes, activeCount: dlActive, queuedCount: dlQueued }),
      onPress: openDownloads,
    },
    { key: 'history', icon: 'history', label: 'History', onPress: openHistory },
    { key: 'mixes', icon: 'mix', label: 'Mixes', onPress: openMixes },
    accountCount > 1
      ? { key: 'accounts', icon: 'user', label: 'Switch account', value: `${accountCount} on this device`, onPress: () => setAccountsOpen(true) }
      : { key: 'accounts', icon: 'plus', label: 'Add another account', onPress: beginAddAccount },
    { key: 'signout', icon: 'logout', label: 'Sign out', destructive: true, onPress: confirmSignOut },
  ];

  const likedCount = stats?.likedSongs ?? null;
  const loading = data.loading;
  const status: LibraryStatus = { failed: data.failed, synced, syncing };

  return (
    <View style={styles.root}>
      <GlowBackground variant="soft" />
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top, paddingBottom: bottom }}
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
      >
        {identity ? <ProfileHeader name={identity.displayName} username={identity.username} /> : null}
        <StatsRow stats={statItems} />

        <SectionHeader title="Playlists" actionLabel="See all" onAction={() => openBrowse('playlists')} style={styles.sectionPlaylists} />
        {data.playlists.length > 0 ? (
          <PlaylistRail playlists={data.playlists} />
        ) : loading ? null : (
          <Note>{emptySectionNote('playlists', status)}</Note>
        )}

        <SectionHeader title="Liked songs" actionLabel="See all" onAction={openLiked} style={styles.sectionLiked} />
        {likedCount !== null && likedCount > 0 ? (
          <View style={styles.liked}>
            <LikedCard count={likedCount} onPress={openLiked} onPlay={() => void playLiked()} />
          </View>
        ) : likedCount === 0 && status.synced ? (
          // The board's card stays in place with an honest zero and no Play button.
          <View style={styles.liked}>
            <LikedCard count={0} onPress={openLiked} emptyHint={emptySectionNote('liked', status)} />
          </View>
        ) : loading ? null : (
          <Note>{emptySectionNote('liked', status)}</Note>
        )}

        <SectionHeader title="Recently played" actionLabel="See all" onAction={openHistory} style={styles.sectionRecent} />
        {recent.length > 0 ? (
          recent.map((song, i) => (
            <RecentRow
              key={song.id}
              song={song}
              index={i}
              current={song.id === currentId}
              playing={song.id === currentId && isPlaying}
              onPlay={onPlayRecent}
            />
          ))
        ) : loading ? null : (
          <Note>{emptySectionNote('recent', status)}</Note>
        )}

        <View style={[styles.settings, recent.length > 0 && styles.settingsAfterRows]}>
          <SettingsEntries entries={entries} />
        </View>
      </ScrollView>
      <StatusBarScrim variant="soft" />
      <AccountsSheet visible={accountsOpen} onClose={() => setAccountsOpen(false)} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.margin, marginTop: spacing.pageTop },
  identity: { flex: 1, minWidth: 0, marginLeft: spacing.lg, gap: spacing.textPair },
  handle: { color: colors.textSecondary },
  editPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.iconLabel,
    minHeight: metrics.chipHeight,
    paddingHorizontal: metrics.chipPaddingH,
    borderRadius: radii.pill,
    backgroundColor: colors.fillSubtle,
    marginLeft: spacing.sm,
  },
  pressed: { opacity: 0.6 },
  // The stats cells carry `rowPadding` below their labels, so the first section subtracts it to keep `sectionGap`.
  sectionPlaylists: { paddingHorizontal: spacing.margin, marginTop: spacing.sectionGap - spacing.rowPadding, marginBottom: spacing.sectionContent },
  sectionLiked: { paddingHorizontal: spacing.margin, marginTop: spacing.sectionGap, marginBottom: spacing.sectionContent },
  sectionRecent: { paddingHorizontal: spacing.margin, marginTop: spacing.sectionGap, marginBottom: spacing.sectionContent - spacing.rowPadding },
  railContent: { paddingHorizontal: spacing.margin },
  railGap: { width: spacing.cardGap },
  liked: { paddingHorizontal: spacing.margin },
  songRow: { paddingHorizontal: spacing.margin },
  note: { paddingHorizontal: spacing.margin },
  settings: { marginTop: spacing.sectionGap },
  // Song rows already end with `rowPadding`.
  settingsAfterRows: { marginTop: spacing.sectionGap - spacing.rowPadding },
});
