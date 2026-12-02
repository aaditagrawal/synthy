import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { useCallback } from 'react';
import { RefreshControl, StyleSheet, View } from 'react-native';

import { syncLibrary } from '@/db/sync';
import { useHasMiniPlayer } from '@/features/chrome/useMiniPlayer';
import { openAlbum, openBrowse, openDownloads } from '@/features/library/nav';
import { AppText } from '@/ui/components/AppText';
import { PageHeader } from '@/ui/components/PageHeader';
import { Screen, useBottomInset } from '@/ui/components/Screen';
import { Icon } from '@/ui/icons';
import { colors, spacing } from '@/ui/tokens';

import type { ActivityItem } from './activity';
import { ActivityRow } from './ActivityRow';
import { HomeBanner } from './HomeBanner';
import { useActivityFeed } from './useActivity';

function onItemPress(item: ActivityItem): void {
  switch (item.kind) {
    case 'nowPlaying':
      if (item.albumId) openAlbum(item.albumId);
      return;
    case 'newAlbums':
      if (item.albums.length === 1) openAlbum(item.albums[0].id);
      else openBrowse('newest');
      return;
    case 'downloadsSaved':
    case 'downloadFailed':
      openDownloads();
      return;
    case 'syncError':
      void syncLibrary({ force: false });
      return;
    default:
      return;
  }
}

function isPressable(item: ActivityItem): boolean {
  return item.kind !== 'scanning' && item.kind !== 'scanned' && item.kind !== 'scanError' && !(item.kind === 'nowPlaying' && !item.albumId);
}

export function NotificationsScreen() {
  const feed = useActivityFeed();
  const bottom = useBottomInset(useHasMiniPlayer() ? 'chrome' : 'tabs');
  // Relative times are based on the last refresh (every 30 s while the screen is open).
  const now = feed.refreshedAt;

  const renderItem = useCallback(
    ({ item }: { item: ActivityItem }) => (
      <ActivityRow item={item} now={now} onPress={isPressable(item) ? onItemPress : undefined} />
    ),
    [now],
  );

  const { error, refresh } = feed;
  const header = error ? (
    <HomeBanner
      icon="offline"
      title="Some activity could not be loaded"
      message={error}
      actions={[{ label: 'Retry', onPress: () => void refresh(), primary: true }]}
    />
  ) : null;

  return (
    <Screen scroll={false} padded={false} glow="soft">
      {/* Rows pad `rowPadding` above their art, so the header leaves the rest of `titleGap`. */}
      <PageHeader
        title="Notifications"
        onBack={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)'))}
        bottomGap={spacing.titleGap - spacing.rowPadding}
      />
      <FlashList
        data={feed.items}
        keyExtractor={(item) => item.key}
        getItemType={(item) => item.kind}
        renderItem={renderItem}
        ListHeaderComponent={header}
        // Shelves and banners load above the fold; keep the feed at the top instead of anchoring a lower row.
        maintainVisibleContentPosition={{ disabled: true }}
        ListEmptyComponent={
          feed.loading ? null : (
            <View style={styles.empty}>
              <Icon name="bell" size={34} color={colors.textTertiary} />
              <AppText variant="emptyTitle" align="center">
                Nothing new
              </AppText>
              <AppText variant="emptyBody" align="center">
                Playback on your other devices, new albums on your server and finished downloads will show up here.
              </AppText>
            </View>
          )
        }
        contentContainerStyle={{ paddingBottom: bottom }}
        refreshControl={
          <RefreshControl
            refreshing={feed.refreshing && !feed.loading}
            onRefresh={() => void feed.refresh()}
            tintColor={colors.text}
            colors={[colors.magenta]}
            progressBackgroundColor={colors.sheet}
          />
        }
        showsVerticalScrollIndicator={false}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  empty: {
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.xxxl,
    paddingTop: 120,
  },
});
