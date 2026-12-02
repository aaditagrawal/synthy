import { FlashList, type FlashListRef } from '@shopify/flash-list';
import { useRef, useState, type ReactNode } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { listSongIds } from '@/db/repo/songs';
import type { AlbumRow, ArtistRow, PlaylistRow, SongRow } from '@/db/types';
import { openAlbumActions, openPlaylistActions, openSongActions } from '@/features/actions';
import { useLibrarySynced } from '@/features/search/useSearch';
import { player, type PlayContext } from '@/player';
import { useSession } from '@/state/session';
import { showToast } from '@/state/ui';
import { Icon, IconButton, LikedSongsCard, columnWidth, palette, spacing, typography } from '@/ui';

import { AlphaRail } from './AlphaRail';
import { ChipRow, EmptyState, ErrorLine, Loading, M, RHYTHM, ScreenFrame, SectionTitle, Txt, useBottomInset } from './kit';
import {
  LIBRARY_TABS,
  LIBRARY_VIEWS,
  buildAlphaSections,
  countLabel,
  effectiveSort,
  nextSort,
  songRepoSort,
  sortLabel,
  sortsFor,
  viewMeta,
  type IndexedItem,
  type LibrarySort,
  type LibraryTab,
  type LibraryView,
} from './logic';
import { openAlbum, openArtist, openBookmarks, openBrowse, openDownloads, openHistory, openLiked, openPlaylist, openRadio, openSettings } from './nav';
import { OptionSheet } from './OptionSheet';
import { AlbumTile, ArtistItem, LikedCard, PlaylistItem, SongItem, playlistSubtitle } from './rows';
import { useLibraryAlbums, useLibraryArtists, useLibraryPlaylists, useLibrarySongs, useSongCount, type ArtistScope } from './useLibraryData';

const EMPTY: Record<LibraryView, Record<LibraryTab, { title: string; body: string }>> = {
  favorites: {
    songs: { title: 'No liked songs yet', body: 'Tap the heart on any song to keep it here.' },
    artists: { title: 'No liked artists yet', body: 'Tap the heart on an artist page to keep them here.' },
    albums: { title: 'No liked albums yet', body: 'Tap the heart on an album to keep it here.' },
    playlists: { title: 'No playlists', body: 'Playlists from your Navidrome account show up here.' },
  },
  library: {
    songs: { title: 'Your library is empty', body: 'Songs appear here after your library syncs.' },
    artists: { title: 'No artists yet', body: 'Artists appear here after your library syncs.' },
    albums: { title: 'No albums yet', body: 'Albums appear here after your library syncs.' },
    playlists: { title: 'No playlists', body: 'Playlists from your Navidrome account show up here.' },
  },
  downloaded: {
    songs: { title: 'No saved music yet', body: 'Download an album or mixtape to listen offline.' },
    artists: { title: 'No saved music yet', body: 'Download an album or mixtape to listen offline.' },
    albums: { title: 'No saved albums', body: 'Download an album to listen offline.' },
    playlists: { title: 'No saved playlists', body: 'Download a playlist to listen offline.' },
  },
};

function playContextFor(view: LibraryView): PlayContext {
  switch (view) {
    case 'favorites':
      return { kind: 'liked', title: 'Liked Songs' };
    case 'downloaded':
      return { kind: 'downloads', title: 'Downloads' };
    default:
      return { kind: 'library', title: 'Your library' };
  }
}

type AlbumPair = { key: string; albums: AlbumRow[] };

/**
 * Plays the whole visible list (same filter + sort as the screen) starting at the tapped song. Module scope:
 * try/catch inside the component would stop the React Compiler from memoizing it (PERF-05).
 */
async function playLibraryFrom(song: SongRow, view: LibraryView, sort: LibrarySort): Promise<void> {
  try {
    const ids = await listSongIds({
      starredOnly: view === 'favorites',
      downloadedOnly: view === 'downloaded',
      sort: songRepoSort(sort, view),
    });
    const start = Math.max(0, ids.indexOf(song.id));
    await player.playSongs(ids.length ? ids : [song.id], ids.length ? start : 0, playContextFor(view));
  } catch (e) {
    showToast({ message: e instanceof Error && e.message ? e.message : 'Could not start playback.', kind: 'error' });
  }
}

export default function LibraryScreen() {
  const insets = useSafeAreaInsets();
  const bottom = useBottomInset();
  const { width } = useWindowDimensions();
  const tileWidth = columnWidth(width, 2);
  const username = useSession((s) => s.account?.username);
  const synced = useLibrarySynced();

  const [view, setView] = useState<LibraryView>('library');
  const [tab, setTab] = useState<LibraryTab>('songs');
  const [sortPref, setSortPref] = useState<LibrarySort>('recent');
  const [menuOpen, setMenuOpen] = useState(false);
  const [artistScope, setArtistScope] = useState<ArtistScope>('albumArtists');
  const [likedPlaylistsOnly, setLikedPlaylistsOnly] = useState(false);
  const sort = effectiveSort(sortPref, tab, view);
  const meta = viewMeta(view);
  const sorts = sortsFor(tab, view);

  const songs = useLibrarySongs(view, sort, tab === 'songs');
  const albums = useLibraryAlbums(view, sort, tab === 'albums');
  const artists = useLibraryArtists(view, sort, tab === 'artists', artistScope);
  const showArtistScope = tab === 'artists' && view === 'library';
  const playlists = useLibraryPlaylists(view, sort, tab === 'playlists');
  const showPlaylistScope = tab === 'playlists' && view !== 'downloaded';
  const playlistRows =
    showPlaylistScope && likedPlaylistsOnly ? playlists.rows.filter((p) => !!p.starredAt) : playlists.rows;
  const likedCount = useSongCount({ starredOnly: true });
  const downloadedCount = useSongCount({ downloadedOnly: true });

  const artistListRef = useRef<FlashListRef<IndexedItem<ArtistRow>>>(null);

  // ---------------------------------------------------------------------------
  // Actions

  const playFrom = (song: SongRow) => void playLibraryFrom(song, view, sort);

  const cycleSort = () => setSortPref(nextSort(sort, tab, view));

  // ---------------------------------------------------------------------------
  // Header (chips, card, section title + sort)

  const header = (
    <View>
      <ChipRow items={LIBRARY_TABS} value={tab} onChange={setTab} layout="fill" style={styles.kindChips} />
      {tab === 'songs' ? (
        view === 'downloaded' ? (
          <LikedCard
            title="Downloads"
            count={downloadedCount == null ? '' : countLabel(downloadedCount, 'song')}
            onPress={openDownloads}
            icon={<Icon name="download" size={26} color="#FFFFFF" strokeWidth={2} />}
            style={styles.liked}
          />
        ) : (
          <LikedSongsCard count={likedCount ?? undefined} onPress={openLiked} style={styles.liked} />
        )
      ) : null}
      <SectionTitle
        title={
          showArtistScope
            ? artistScope === 'all'
              ? 'All artists'
              : 'Album artists'
            : showPlaylistScope && likedPlaylistsOnly
              ? 'Liked playlists'
              : meta.header
        }
        action={sorts.length > 1 ? { label: sortLabel(sort), onPress: cycleSort, icon: 'filter' } : undefined}
        style={[tab === 'albums' ? styles.gridHeader : styles.listHeader, tab === 'songs' && styles.afterCard]}
      />
    </View>
  );

  // ---------------------------------------------------------------------------
  // Lists

  const empty = (loading: boolean, error: unknown, reload: () => void) => {
    if (loading) return <Loading />;
    if (error) return <ErrorLine message="Could not read your library on this device." onRetry={reload} />;
    const copy = EMPTY[view][tab];
    const notSynced = view !== 'downloaded' && tab !== 'playlists' && synced === false;
    const body = notSynced ? 'Your library has not synced yet. It syncs automatically when you are online.' : copy.body;
    return <EmptyState title={copy.title} body={body} />;
  };

  const footer = (loadingMore: boolean) => (loadingMore ? <Loading style={styles.footerLoading} /> : null);

  let list: ReactNode;
  if (tab === 'songs') {
    list = (
      <FlashList
        key={`songs:${view}`}
        data={songs.rows}
        keyExtractor={(s) => s.id}
        renderItem={({ item, index }) => (
          <SongItem
            song={item}
            index={index}
            onPress={(s) => void playFrom(s)}
            onMore={(s) => openSongActions(s.id, { context: playContextFor(view) })}
          />
        )}
        ListHeaderComponent={header}
        ListEmptyComponent={empty(songs.loading, songs.error, songs.reload)}
        ListFooterComponent={footer(songs.loadingMore)}
        onEndReached={songs.loadMore}
        onEndReachedThreshold={0.6}
        contentContainerStyle={{ paddingBottom: bottom }}
      />
    );
  } else if (tab === 'albums') {
    const pairs: AlbumPair[] = [];
    for (let i = 0; i < albums.rows.length; i += 2) pairs.push({ key: albums.rows[i].id, albums: albums.rows.slice(i, i + 2) });
    list = (
      <FlashList
        key={`albums:${view}`}
        data={pairs}
        keyExtractor={(p) => p.key}
        renderItem={({ item }) => (
          <View style={styles.gridRow}>
            {item.albums.map((a) => (
              <AlbumTile key={a.id} album={a} width={tileWidth} onPress={openAlbum} onLongPress={openAlbumActions} />
            ))}
          </View>
        )}
        ListHeaderComponent={header}
        ListEmptyComponent={empty(albums.loading, albums.error, albums.reload)}
        ListFooterComponent={footer(albums.loadingMore)}
        onEndReached={albums.loadMore}
        onEndReachedThreshold={0.6}
        contentContainerStyle={{ paddingBottom: bottom }}
      />
    );
  } else if (tab === 'artists') {
    const indexed = view !== 'favorites' && sort === 'title' ? buildAlphaSections(artists.rows) : null;
    const items: IndexedItem<ArtistRow>[] = indexed
      ? indexed.items
      : artists.rows.map((a) => ({ type: 'item' as const, key: a.id, item: a }));
    list = (
      <View style={styles.flex}>
        <FlashList
          ref={artistListRef}
          key={`artists:${view}`}
          data={items}
          keyExtractor={(i) => i.key}
          getItemType={(i) => i.type}
          renderItem={({ item }) =>
            item.type === 'section' ? (
              <Txt variant="section" color={palette.pink} style={styles.letter} accessibilityRole="header">
                {item.letter}
              </Txt>
            ) : (
              <ArtistItem artist={item.item} onPress={openArtist} />
            )
          }
          ListHeaderComponent={header}
          ListEmptyComponent={empty(artists.loading, artists.error, artists.reload)}
          // The A–Z rail is 24 pt wide, 2 pt from the edge: chevrons end `md` inside the gutter, clear of its letters.
          contentContainerStyle={{ paddingBottom: bottom, paddingRight: indexed ? spacing.md : 0 }}
        />
        {indexed ? (
          <AlphaRail
            letters={indexed.letters}
            top={120}
            bottom={bottom}
            onSelect={(index) => artistListRef.current?.scrollToIndex({ index, animated: false })}
          />
        ) : null}
      </View>
    );
  } else {
    list = (
      <FlashList
        key={`playlists:${view}`}
        data={playlistRows}
        keyExtractor={(p: PlaylistRow) => p.id}
        renderItem={({ item }) => (
          <PlaylistItem playlist={item} subtitle={playlistSubtitle(item, username)} onPress={openPlaylist} onMore={openPlaylistActions} />
        )}
        ListHeaderComponent={header}
        ListEmptyComponent={
          likedPlaylistsOnly && showPlaylistScope && !playlists.loading && !playlists.error && playlists.rows.length > 0 ? (
            <EmptyState title="No liked playlists yet" body="Tap the heart on a playlist to keep it here." />
          ) : (
            empty(playlists.loading, playlists.error, playlists.reload)
          )
        }
        contentContainerStyle={{ paddingBottom: bottom }}
      />
    );
  }

  return (
    <ScreenFrame>
      <View style={[styles.titleRow, { paddingTop: insets.top + spacing.pageTop }]}>
        <Txt variant="title" accessibilityRole="header" style={styles.flex}>
          {meta.title}
        </Txt>
        <IconButton
          icon="more"
          accessibilityLabel="Library options"
          variant="plain"
          size={MORE_BOX}
          iconSize={MORE_GLYPH}
          alignGlyph="trailing"
          onPress={() => setMenuOpen(true)}
          style={styles.more}
        />
      </View>
      <ChipRow items={LIBRARY_VIEWS} value={view} onChange={setView} style={styles.viewChips} />
      {list}
      <OptionSheet
        visible={menuOpen}
        onClose={() => setMenuOpen(false)}
        sections={[
          ...(showArtistScope
            ? [
                {
                  title: 'Show',
                  options: [
                    { key: 'albumArtists', label: 'Album artists', selected: artistScope === 'albumArtists', onSelect: () => setArtistScope('albumArtists') },
                    {
                      key: 'all',
                      label: 'All artists',
                      description: 'Includes artists who only appear on tracks',
                      selected: artistScope === 'all',
                      onSelect: () => setArtistScope('all'),
                    },
                  ],
                },
              ]
            : []),
          ...(showPlaylistScope
            ? [
                {
                  title: 'Show',
                  options: [
                    { key: 'allPlaylists', label: 'All playlists', selected: !likedPlaylistsOnly, onSelect: () => setLikedPlaylistsOnly(false) },
                    { key: 'likedPlaylists', label: 'Liked playlists', selected: likedPlaylistsOnly, onSelect: () => setLikedPlaylistsOnly(true) },
                  ],
                },
              ]
            : []),
          {
            title: 'Sort by',
            options: sorts.map((s) => ({
              key: s,
              label: sortLabel(s),
              selected: s === sort,
              onSelect: () => setSortPref(s),
            })),
          },
          {
            title: 'Browse',
            options: [
              { key: 'genres', label: 'Genres', icon: 'libraryStack', onSelect: () => openBrowse('genres') },
              { key: 'decades', label: 'Decades', icon: 'clock', onSelect: () => openBrowse('decades') },
              { key: 'highest', label: 'Highest rated', icon: 'star', onSelect: () => openBrowse('highest') },
              { key: 'all-artists', label: 'All artists', icon: 'artists', onSelect: () => openBrowse('all-artists') },
            ],
          },
          {
            title: 'Go to',
            options: [
              { key: 'downloads', label: 'Downloads', icon: 'download', onSelect: openDownloads },
              { key: 'history', label: 'Listening history', icon: 'history', onSelect: openHistory },
              { key: 'bookmarks', label: 'Bookmarks', icon: 'timer', onSelect: openBookmarks },
              { key: 'radio', label: 'Internet radio', icon: 'radio', onSelect: openRadio },
              { key: 'settings', label: 'Settings', icon: 'settings', onSelect: () => openSettings() },
            ],
          },
        ]}
      />
    </ScreenFrame>
  );
}

const MORE_BOX = 44;
const MORE_GLYPH = 28;

// Same header geometry as Search: title text top at inset + pageTop, title → first control `titleGap`, then
// the shared section rhythm (RHYTHM). Grids use one gutter across and down.
const styles = StyleSheet.create({
  flex: { flex: 1 },
  // The ⋯ ink (not its 44 pt box) ends on the right gutter via alignGlyph.
  titleRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: M },
  // The 44 pt target overhangs the 34 pt title line instead of making the row taller than Search's title.
  more: { marginVertical: -(MORE_BOX - typography.screenTitle.lineHeight) / 2 },
  viewChips: { marginTop: spacing.titleGap, flexGrow: 0 },
  kindChips: { marginTop: spacing.sm },
  // The Liked Songs card is a song-row box (8 pt padding, SC-9): chips → its tile = 24, like Search's chips → rows.
  liked: { paddingHorizontal: M, marginTop: RHYTHM.sectionTopAfterRows },
  listHeader: { marginTop: RHYTHM.sectionTop, marginBottom: RHYTHM.titleToRows },
  gridHeader: { marginTop: RHYTHM.sectionTop, marginBottom: RHYTHM.titleToBlock },
  afterCard: { marginTop: RHYTHM.sectionTopAfterRows },
  footerLoading: { paddingVertical: spacing.lg },
  gridRow: { flexDirection: 'row', gap: spacing.gutter, paddingHorizontal: M, marginBottom: spacing.gutter },
  letter: { paddingHorizontal: M, paddingTop: RHYTHM.sectionTopAfterRows, paddingBottom: RHYTHM.titleToRows },
});
