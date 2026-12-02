// "See all" lists (/browse/[kind]) behind Home and Notifications sections: albums as the 2-column
// tile grid, playlists and artists as rows. Renders from SQLite with infinite scroll; pull to refresh
// runs the light library sync (the lists re-read when their tables are invalidated).

import { FlashList } from '@shopify/flash-list';
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { RefreshControl, StyleSheet, View, useWindowDimensions } from 'react-native';

import { albumYears, listAlbums } from '@/db/repo/albums';
import { listArtists } from '@/db/repo/artists';
import { topGenres } from '@/db/repo/genres';
import { listSongIds, listSongs } from '@/db/repo/songs';
import { recentAlbumsFromHistory, trendingAlbums } from '@/db/repo/history';
import { listPlaylists } from '@/db/repo/playlists';
import { randomAlbums } from '@/db/repo/shelves';
import { syncLibrary, useSyncStore } from '@/db/sync';
import type { AlbumRow, ArtistRow, PlaylistRow, SongRow } from '@/db/types';
import { useIsOffline } from '@/downloads';
import { openAlbumActions, openPlaylistActions, openSongActions } from '@/features/actions';
import { player, type PlayContext } from '@/player';
import { useSession } from '@/state/session';
import { showToast } from '@/state/ui';
import { Icon, Touchable, colors, glyphPull } from '@/ui';
import { columnWidth, metrics, spacing } from '@/ui/tokens';

import {
  BROWSE_DEFS,
  BROWSE_PAGE_SIZE,
  browseAlbumSubtitle,
  browsePage,
  chunkRows,
  browseEmptyBody,
  parseBrowseKind,
  parseYearRange,
  yearRangeQuery,
  yearRangeTitle,
  type BrowseDef,
  type BrowseRow,
  type BrowseSources,
  type DecadeEntry,
  type GenreEntry,
  type YearRange,
} from './browse';
import { playsLabel } from './history';
import { C, ChipRow, EmptyState, ErrorLine, GUTTER, Loading, M, RHYTHM, ScreenFrame, TopBar, Txt, useBottomInset } from './kit';
import { countLabel } from './logic';
import { goBack, openAlbum, openArtist, openBrowse, openGenre, openPlaylist } from './nav';
import { AlbumItem, AlbumTile, ArtistItem, GenreTile, PlaylistItem, SongItem, playlistSubtitle } from './rows';
import { usePagedRows } from './usePaged';

/** Pull-to-refresh spins at most this long; a long full sync keeps reporting in the sync banner. */
const REFRESH_SPIN_MS = 8_000;

const SOURCES: BrowseSources = {
  trendingAlbums: (days, limit) => trendingAlbums({ days, limit, fill: true }),
  historyAlbums: (limit) => recentAlbumsFromHistory(limit),
  listAlbums: (q) =>
    listAlbums({
      sort: q.sort,
      dir: q.dir,
      starredOnly: q.starredOnly,
      playedOnly: q.playedOnly,
      fromYear: q.fromYear,
      toYear: q.toYear,
      offset: q.offset,
      limit: q.limit,
    }),
  seededAlbums: (limit) => randomAlbums(limit),
  listPlaylists: (offset, limit) => listPlaylists({ sort: 'changed', offset, limit }),
  listArtists: (offset, limit, albumArtistsOnly) => listArtists({ albumArtistsOnly, sort: 'name', offset, limit }),
  genres: (limit) => topGenres(limit),
  albumYears: () => albumYears(),
};

type Item =
  | { type: 'grid'; key: string; albums: AlbumRow[] }
  | { type: 'album'; key: string; album: AlbumRow }
  | { type: 'playlist'; key: string; playlist: PlaylistRow }
  | { type: 'artist'; key: string; artist: ArtistRow }
  | { type: 'genres'; key: string; genres: GenreEntry[]; start: number }
  | { type: 'decade'; key: string; decade: DecadeEntry }
  | { type: 'song'; key: string; song: SongRow; index: number };

function toItems(def: BrowseDef, rows: BrowseRow[]): Item[] {
  switch (def.shape) {
    case 'genres': {
      const genres = rows as GenreEntry[];
      return chunkRows(genres, 2).map((c, i) => ({ type: 'genres', key: c.key, genres: c.items, start: i * 2 }));
    }
    case 'decades':
      return (rows as DecadeEntry[]).map((decade) => ({ type: 'decade', key: decade.id, decade }));
    case 'albums': {
      const albums = rows as AlbumRow[];
      if (def.layout === 'grid') return chunkRows(albums, 2).map((c) => ({ type: 'grid', key: c.key, albums: c.items }));
      return albums.map((album) => ({ type: 'album', key: album.id, album }));
    }
    case 'playlists':
      return (rows as PlaylistRow[]).map((playlist) => ({ type: 'playlist', key: playlist.id, playlist }));
    case 'artists':
      return (rows as ArtistRow[]).map((artist) => ({ type: 'artist', key: artist.id, artist }));
  }
}

/**
 * Plays the complete year range (not just the loaded pages), starting at the tapped song. Module scope:
 * try/catch inside the component would stop the React Compiler from memoizing it (PERF-05).
 */
async function playRangeFrom(song: SongRow, range: YearRange, ctx: PlayContext): Promise<void> {
  try {
    const ids = await listSongIds({ sort: 'year', ...yearRangeQuery(range) });
    const start = Math.max(0, ids.indexOf(song.id));
    await player.playSongs(ids.length ? ids : [song.id], ids.length ? start : 0, ctx);
  } catch (e) {
    showToast({ message: e instanceof Error && e.message ? e.message : 'Could not start playback.', kind: 'error' });
  }
}

export default function BrowseScreen() {
  const params = useLocalSearchParams<{ kind: string; from?: string; to?: string }>();
  const kind = parseBrowseKind(params.kind);
  const range = parseYearRange(params.from, params.to);
  if (!kind || (kind === 'years' && !range)) return <NotFound />;
  const rangeKey = range ? `${range.from}-${range.to}` : '';
  return <BrowseList key={`${kind}:${rangeKey}`} def={BROWSE_DEFS[kind]} range={kind === 'years' ? range : null} />;
}

type YearTab = 'albums' | 'songs';
const YEAR_TABS: readonly { key: YearTab; label: string }[] = [
  { key: 'albums', label: 'Albums' },
  { key: 'songs', label: 'Songs' },
];
const SONG_PAGE = 150;

function NotFound() {
  return (
    <ScreenFrame>
      <TopBar onBack={goBack} />
      <EmptyState title="List not found" body="This list does not exist. It may have moved in an update." action={{ label: 'Go back', onPress: goBack }} />
    </ScreenFrame>
  );
}

function BrowseList({ def, range }: { def: BrowseDef; range: YearRange | null }) {
  const bottom = useBottomInset();
  const { width } = useWindowDimensions();
  const tileWidth = columnWidth(width, 2);
  const username = useSession((s) => s.account?.username);
  const offline = useIsOffline();
  const [yearTab, setYearTab] = useState<YearTab>('albums');
  const showSongs = !!range && yearTab === 'songs';
  const title = range ? yearRangeTitle(range) : def.title;
  const syncError = useSyncStore((s) => s.error);
  const syncing = useSyncStore((s) => s.running);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);

  const rangeKey = range ? `${range.from}-${range.to}` : '';
  const albumsPaged = usePagedRows<BrowseRow>(
    `browse:${def.kind}:${rangeKey}`,
    def.tables,
    (offset, limit) => browsePage(def.kind, SOURCES, offset, limit, range),
    { pageSize: BROWSE_PAGE_SIZE, singlePage: def.singlePage, enabled: !showSongs },
  );
  // Song year browsing (parity W10): the same range over songs, by year then album order.
  const songsPaged = usePagedRows<SongRow>(
    `browse:years:songs:${rangeKey}`,
    ['songs', 'starred'],
    (offset, limit) => (range ? listSongs({ sort: 'year', ...yearRangeQuery(range), offset, limit }) : Promise.resolve([])),
    { pageSize: SONG_PAGE, enabled: showSongs },
  );
  const paged = showSongs ? songsPaged : albumsPaged;

  const playFrom = (song: SongRow) => (range ? playRangeFrom(song, range, { kind: 'library', title }) : Promise.resolve());

  const onRefresh = async () => {
    setRefreshing(true);
    setRefreshFailed(false);
    // syncLibrary never rejects; a failure lands in the sync store's `error`.
    const sync = syncLibrary().then(() => {
      if (useSyncStore.getState().error) setRefreshFailed(true);
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cap = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, REFRESH_SPIN_MS);
    });
    await Promise.race([sync, cap]);
    clearTimeout(timer);
    setRefreshing(false);
  };

  const items: Item[] = showSongs
    ? songsPaged.rows.map((song, index) => ({ type: 'song', key: song.id, song, index }))
    : toItems(def, albumsPaged.rows);
  const loadError = paged.error ? 'Could not read this list from your library.' : null;

  const renderItem = ({ item }: { item: Item }) => {
    switch (item.type) {
      case 'genres':
        return (
          <View style={styles.genreRow}>
            {item.genres.map((g, j) => (
              <GenreTile key={g.name} name={g.name} coverArt={g.coverArt} width={tileWidth} index={item.start + j} onPress={openGenre} />
            ))}
          </View>
        );
      case 'decade':
        return <DecadeRow decade={item.decade} />;
      case 'song':
        return (
          <SongItem
            song={item.song}
            index={item.index}
            onPress={(s) => void playFrom(s)}
            onMore={(s) => openSongActions(s.id, { context: { kind: 'library', title } })}
          />
        );
      case 'grid':
        return (
          <View style={styles.gridRow}>
            {item.albums.map((al) => (
              <AlbumTile
                key={al.id}
                album={al}
                width={tileWidth}
                onPress={openAlbum}
                onLongPress={openAlbumActions}
                subtitle={browseAlbumSubtitle(def.kind, al, playsLabel) ?? undefined}
              />
            ))}
          </View>
        );
      case 'album':
        return (
          <AlbumItem
            album={item.album}
            onPress={openAlbum}
            onMore={openAlbumActions}
            subtitle={browseAlbumSubtitle(def.kind, item.album, playsLabel) ?? undefined}
          />
        );
      case 'playlist':
        return <PlaylistItem playlist={item.playlist} subtitle={playlistSubtitle(item.playlist, username)} onPress={openPlaylist} onMore={openPlaylistActions} />;
      case 'artist':
        return <ArtistItem artist={item.artist} onPress={openArtist} />;
    }
  };

  const header = (
    <View>
      {range ? <ChipRow items={YEAR_TABS} value={yearTab} onChange={setYearTab} style={styles.chips} /> : null}
      {refreshFailed && syncError && !offline ? <ErrorLine message={syncError} onRetry={() => void onRefresh()} /> : null}
    </View>
  );

  const empty = paged.loading ? (
    <Loading />
  ) : loadError ? (
    <EmptyState title="List unavailable" body={loadError} action={{ label: 'Retry', onPress: paged.reload }} />
  ) : (
    <EmptyState title={showSongs ? 'No songs from these years' : def.empty.title} body={browseEmptyBody(def, { offline, syncing })} />
  );

  return (
    <ScreenFrame>
      <TopBar onBack={goBack} heading={title} />
      <FlashList
        data={items}
        keyExtractor={(i) => i.key}
        getItemType={(i) => i.type}
        renderItem={renderItem}
        ListHeaderComponent={header}
        ListEmptyComponent={empty}
        ListFooterComponent={
          items.length > 0 && loadError ? (
            // A failed re-read of a fully loaded list has no next page: Retry re-reads from the top.
            <ErrorLine message={loadError} onRetry={paged.done ? paged.reload : paged.loadMore} />
          ) : paged.loadingMore ? (
            <Loading style={styles.more} />
          ) : null
        }
        // After a failed page, wait for Retry instead of re-requesting on every end-reached event.
        onEndReached={loadError ? undefined : paged.loadMore}
        onEndReachedThreshold={0.6}
        refreshControl={
          offline ? undefined : (
            <RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={C.textSecondary} colors={[C.accent]} progressBackgroundColor={C.surfaceSolid} />
          )
        }
        contentContainerStyle={{ paddingBottom: bottom }}
      />
    </ScreenFrame>
  );
}

/** A decade in the directory: label, album count, chevron; opens that decade's albums and songs. */
function DecadeRow({ decade }: { decade: DecadeEntry }) {
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={`${decade.label}, ${countLabel(decade.albums, 'album')}`}
      onPress={() => openBrowse('years', { from: decade.from, to: decade.to })}
      style={styles.decade}
    >
      <View style={styles.decadeText}>
        <Txt variant="cardTitle" numberOfLines={1}>
          {decade.label}
        </Txt>
        <Txt variant="caption" numberOfLines={1}>
          {countLabel(decade.albums, 'album')}
        </Txt>
      </View>
      <View style={styles.chevron}>
        <Icon name="chevronRight" size={18} color={colors.iconTertiary} strokeWidth={1.6} />
      </View>
    </Touchable>
  );
}

// PageHeader leaves `titleGap` below the title (+ a row's own 8 pt = 24 to the first thumbnail). Grids and genre
// tiles use one gutter across and down; decade rows share the song-row height, padding and chevron alignment.
const styles = StyleSheet.create({
  chips: { flexGrow: 0, marginBottom: RHYTHM.titleToBlock },
  genreRow: { flexDirection: 'row', gap: GUTTER, paddingHorizontal: M, marginBottom: GUTTER },
  decade: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: metrics.songRowHeight.large,
    paddingVertical: spacing.rowPadding,
    paddingHorizontal: M,
    gap: spacing.rowLead,
  },
  decadeText: { flex: 1, gap: spacing.textPair },
  chevron: { marginRight: -glyphPull('chevronRight', 'right', 18, 18, 1.6) },
  gridRow: { flexDirection: 'row', gap: GUTTER, paddingHorizontal: M, marginBottom: GUTTER },
  more: { paddingVertical: spacing.lg },
});
