import { FlashList } from '@shopify/flash-list';
import { RefreshControl, StyleSheet, View, useWindowDimensions } from 'react-native';

import type { Album } from '@/api/types';
import { useIsOffline } from '@/downloads';
import { useCoverSource } from '@/features/chrome/Cover';
import { useSession } from '@/state/session';
import { SquareCard } from '@/ui/components/SquareCard';
import { columnWidth, spacing } from '@/ui/tokens';

import { EmptyState, Loading, M, ScreenFrame, TextAction, TopBar, Txt, useBottomInset } from './kit';
import { goBack, openAlbum } from './nav';
import { usePagedRows } from './usePaged';

function RecentAlbum({ album, width }: { album: Album; width: number }) {
  const cover = useCoverSource(album.coverArt, width);
  return (
    <View style={styles.album}>
      <SquareCard title={album.name} subtitle={album.displayArtist || album.artist}
        coverUri={cover.uri} coverCacheKey={cover.cacheKey} coverLocalUri={cover.localUri}
        recyclingKey={album.id} width={width} onPress={() => openAlbum(album.id)} />
    </View>
  );
}

export function ServerHistoryScreen({ onDevice }: { onDevice(): void }) {
  const bottom = useBottomInset();
  const { width } = useWindowDimensions();
  const client = useSession(s => s.client);
  const offline = useIsOffline();
  const paged = usePagedRows<Album>('server-recent-albums', [], async (offset, limit) => {
    if (!client) return [];
    return client.getAlbumList2('recent', { offset, size: limit });
  }, { enabled: !offline && !!client, pageSize: 50 });
  return (
    <ScreenFrame>
      <TopBar onBack={goBack} heading="Recent server albums" />
      <View style={styles.note}>
        <Txt variant="rowMeta">Albums played through any client that reports to your Navidrome account. The server does not provide a complete song-by-song history.</Txt>
        <TextAction label="Plays on this device" onPress={onDevice} />
      </View>
      <FlashList data={paged.rows} numColumns={2} keyExtractor={a => a.id}
        renderItem={({ item }) => <RecentAlbum album={item} width={columnWidth(width, 2, spacing.cardGap, M)} />}
        contentContainerStyle={{ paddingHorizontal: M - spacing.cardGap / 2, paddingBottom: bottom }}
        refreshControl={<RefreshControl refreshing={paged.loading && !!paged.rows.length} onRefresh={paged.reload} />}
        onEndReached={paged.error ? undefined : paged.loadMore}
        ListEmptyComponent={offline ? <EmptyState title="Connect to Navidrome" body="Server listening activity needs a connection. Your device history is available offline." />
          : paged.loading ? <Loading /> : paged.error ? <EmptyState title="Server history unavailable" body="Could not load recently played albums." action={{ label: 'Retry', onPress: paged.reload }} />
          : <EmptyState title="No recent server albums" body="Albums appear here when a client reports playback to Navidrome." />}
        ListFooterComponent={paged.loadingMore ? <Loading /> : paged.error && paged.rows.length ? <TextAction label="Retry" onPress={paged.done ? paged.reload : paged.loadMore} /> : null}
      />
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  note: { paddingHorizontal: M, paddingBottom: spacing.lg, gap: spacing.sm },
  album: { paddingHorizontal: spacing.cardGap / 2, paddingBottom: spacing.lg },
});
