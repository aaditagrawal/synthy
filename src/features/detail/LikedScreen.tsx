import { useThemedStyles } from '@/ui/theme';
// Liked Songs: every starred song, sortable, with Play / Shuffle and the "liked" download pin
// (keeps every liked song saved offline as likes change).

import { FlashList } from '@shopify/flash-list';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { listSongIds, listSongs } from '@/db/repo/songs';
import { downloads, useCollectionDownloadState } from '@/downloads';
import { openSongActions } from '@/features/actions';
import { EmptyState, ErrorLine, Loading, RHYTHM, ScreenFrame, SectionTitle, TopBar, useBottomInset } from '@/features/library/kit';
import { nextSort, songRepoSort, sortLabel, type LibrarySort } from '@/features/library/logic';
import { goBack } from '@/features/library/nav';
import { SongItem } from '@/features/library/rows';
import { useSongCount } from '@/features/library/useLibraryData';
import { usePagedRows } from '@/features/library/usePaged';
import { player, type PlayContext } from '@/player';
import { LikedCover } from '@/ui/components/LikedCover';
import { radii, spacing } from '@/ui/tokens';

import { songCountLabel } from './logic';
import { ActionRow, DetailHero, mixtapeOrder, runOrToast, toggleCollectionDownload } from './parts';

const CTX: PlayContext = { kind: 'liked', title: 'Liked Songs' };

export default function LikedScreen() {
  const themedStyles = useThemedStyles(styles);
  const bottom = useBottomInset();
  const [sort, setSort] = useState<LibrarySort>('recent');
  const count = useSongCount({ starredOnly: true });
  const dl = useCollectionDownloadState('liked', 'all');
  const repoSort = songRepoSort(sort, 'favorites');
  const songs = usePagedRows(
    `liked:${sort}`,
    sort === 'mostPlayed' ? ['songs', 'starred', 'plays'] : ['songs', 'starred'],
    (offset, limit) => listSongs({ starredOnly: true, sort: repoSort, offset, limit }),
    { pageSize: 150 },
  );

  // Plays every liked song in the shown order (not only the loaded page), starting at the tapped one.
  const playFrom = (songId: string | null) =>
    runOrToast(async () => {
      const ids = await listSongIds({ starredOnly: true, sort: repoSort });
      if (!ids.length) return;
      await player.playSongs(ids, songId ? Math.max(0, ids.indexOf(songId)) : 0, CTX);
    }, 'Could not start playback.');
  // Mixtape shuffle: artist/album spacing, loaded with player shuffle off.
  const shuffle = () =>
    runOrToast(async () => {
      const all = await listSongs({ starredOnly: true, limit: 100_000 });
      if (all.length) await player.playMix({ songIds: mixtapeOrder(all) }, CTX);
    }, 'Could not start playback.');

  const header = (
    <DetailHero
      title="Liked Songs"
      meta={count == null ? undefined : songCountLabel(count)}
      art={(size) => (
        // Same silver heart cover as the Library row, Profile card and Android Auto tile.
        <LikedCover size={size} radius={radii.card} />
      )}
    >
      <ActionRow
        onPlay={() => void playFrom(null)}
        onShuffle={() => void shuffle()}
        disabled={!count}
        download={{
          state: dl,
          onToggle: () =>
            void toggleCollectionDownload(
              dl,
              () => downloads.pin('liked', 'all'),
              (removeFiles) => downloads.unpin('liked', 'all', removeFiles),
            ),
        }}
      />
      {/* Same sort control as the Favorites tab header ("Recently added" + filter lines). */}
      <SectionTitle
        title="Your favorites"
        action={{ label: sortLabel(sort), onPress: () => setSort(nextSort(sort, 'songs')), icon: 'filter' }}
        style={themedStyles.section}
      />
    </DetailHero>
  );

  return (
    <ScreenFrame glow={false}>
      <FlashList
        data={songs.rows}
        keyExtractor={(s) => s.id}
        renderItem={({ item, index }) => (
          <SongItem song={item} index={index} onPress={(s) => void playFrom(s.id)} onMore={(s) => openSongActions(s.id, { context: CTX })} />
        )}
        ListHeaderComponent={header}
        ListEmptyComponent={
          songs.loading ? (
            <Loading />
          ) : songs.error ? (
            <ErrorLine message="Could not read your liked songs on this device." onRetry={songs.reload} />
          ) : (
            <EmptyState title="No liked songs yet" body="Tap the heart on any song to keep it here." />
          )
        }
        ListFooterComponent={songs.loadingMore ? <Loading style={{ paddingVertical: 16 }} /> : null}
        onEndReached={songs.loadMore}
        onEndReachedThreshold={0.6}
        contentContainerStyle={{ paddingBottom: bottom }}
      />
      <View style={themedStyles.topBar}>
        <TopBar onBack={goBack} />
      </View>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  topBar: { position: 'absolute', top: 0, left: 0, right: 0 },
  // The action row leaves `lg` below it: lg + sm = the 24 pt section gap.
  section: { marginTop: spacing.sm, marginBottom: RHYTHM.titleToRows },
});
