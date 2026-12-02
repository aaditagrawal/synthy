// Search tab (board3 "Search"): title, search field, kind chips; recent searches + Browse all
// genre tiles when the field is empty, instant grouped results while typing.

import { FlashList } from '@shopify/flash-list';
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState, type ComponentRef } from 'react';
import { Keyboard, Platform, StyleSheet, TextInput, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { AlbumRow, ArtistRow, GenreWithCoverRow, PlaylistRow, SongRow } from '@/db/types';
import { topGenres } from '@/db/repo/genres';
import { openAlbumActions, openPlaylistActions, openSongActions } from '@/features/actions';
import { startSongRadio } from '@/features/actions/runners';
import { ChipRow, EmptyState, ErrorLine, Loading, M, RHYTHM, ScreenFrame, SearchInput, SectionTitle, Txt, useBottomInset } from '@/features/library/kit';
import { openAlbum, openArtist, openBrowse, openGenre, openPlaylist } from '@/features/library/nav';
import { AlbumItem, ArtistItem, GenreTile, PlaylistItem, RecentItem, SongItem, playlistSubtitle } from '@/features/library/rows';
import { useLive } from '@/features/library/useLive';
import { useIsOffline } from '@/downloads';
import { player } from '@/player';
import { useSession } from '@/state/session';
import { recentKey, useSettings, type RecentSearch } from '@/state/settings';
import { columnWidth, spacing } from '@/ui/tokens';

import { SearchSongSwipe } from './SearchSongSwipe';
import { prewarmFuzzyIndex } from './fuzzyCatalog';
import { onSearchFocus } from './focus';
import { ALL_VIEW_LIMITS, SEARCH_FILTERS, kindsForFilter, recentSubtitle, toResultItems, type ResultListItem, type SearchFilter } from './logic';
import { addRecentSearch as addRecent, clearRecentSearches as clearRecents, removeRecentSearch as removeRecent, useRecentSearches } from './recents';
import { useLibrarySynced, useSearchResults } from './useSearch';

type EntityRecent = Exclude<RecentSearch, { kind: 'query' }>;

type IdleItem =
  | { type: 'recentHeader'; key: string }
  | { type: 'recent'; key: string; recent: RecentSearch }
  | { type: 'browseHeader'; key: string }
  | { type: 'genres'; key: string; pair: GenreWithCoverRow[]; start: number }
  | { type: 'empty'; key: string };

type ResultItem = ResultListItem<SongRow, AlbumRow, ArtistRow, PlaylistRow>;

/** Genre tiles under Browse all; "See all" opens the full directory. */
const GENRE_TILES = 24;

export default function SearchScreen() {
  const insets = useSafeAreaInsets();
  const bottom = useBottomInset();
  const { width } = useWindowDimensions();
  const tileWidth = columnWidth(width, 2);
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<SearchFilter>('all');
  const { outcome, loading, error, retry, loadMore } = useSearchResults(query, filter);

  // Per account (parity W03): another account's entity ids never show here.
  const recents = useRecentSearches();
  const username = useSession((s) => s.account?.username);
  const genres = useLive('topGenres', ['genres', 'albums'], () => topGenres(GENRE_TILES));
  const synced = useLibrarySynced();
  const offline = useIsOffline();
  const offlineMode = useSettings((s) => s.offlineMode);

  useFocusEffect(
    useCallback(() => {
      prewarmFuzzyIndex();
      let frame: number | null = null;
      const unsubscribe = onSearchFocus(() => {
        if (frame !== null) cancelAnimationFrame(frame);
        frame = null;
        const input = inputRef.current;
        if (!input) return;
        // Android Back can hide the IME while leaving the input focused; focus() alone then does nothing.
        if (Platform.OS === 'android' && input.isFocused() && !Keyboard.isVisible()) {
          input.blur();
          frame = requestAnimationFrame(() => {
            frame = null;
            inputRef.current?.focus();
          });
        } else input.focus();
      });
      return () => {
        unsubscribe();
        if (frame !== null) cancelAnimationFrame(frame);
      };
    }, []),
  );

  const typing = query.trim().length > 0;

  // ---------------------------------------------------------------------------
  // Actions

  const remember = (r: Omit<EntityRecent, 'at'>) => addRecent(r);

  const onSong = (song: SongRow) => {
    remember({ kind: 'song', id: song.id, title: song.title, subtitle: recentSubtitle('song', song.displayArtist), coverArt: song.coverArt || undefined });
    void startSongRadio(song);
  };
  const onArtist = (a: ArtistRow) => {
    remember({ kind: 'artist', id: a.id, title: a.name, subtitle: recentSubtitle('artist'), coverArt: a.coverArt || undefined });
    openArtist(a.id);
  };
  const onAlbum = (a: AlbumRow) => {
    remember({ kind: 'album', id: a.id, title: a.name, subtitle: recentSubtitle('album', a.displayArtist), coverArt: a.coverArt || undefined });
    openAlbum(a.id);
  };
  const onPlaylist = (p: PlaylistRow) => {
    remember({ kind: 'playlist', id: p.id, title: p.name, subtitle: recentSubtitle('playlist', null, p.owner), coverArt: p.coverArt || undefined });
    openPlaylist(p.id);
  };
  const onSubmit = () => {
    const q = query.trim();
    if (q) addRecent({ kind: 'query', query: q });
  };

  const openRecent = (r: RecentSearch) => {
    switch (r.kind) {
      case 'query':
        setQuery(r.query);
        inputRef.current?.focus();
        return;
      case 'song':
        addRecent(r);
        void player.playSongs([r.id], 0, { kind: 'search', title: 'Search' });
        return;
      case 'artist':
        addRecent(r);
        openArtist(r.id);
        return;
      case 'album':
        addRecent(r);
        openAlbum(r.id);
        return;
      case 'playlist':
        addRecent(r);
        openPlaylist(r.id);
        return;
      case 'genre':
        addRecent(r);
        openGenre(r.id);
        return;
    }
  };

  const onGenre = (name: string) => {
    addRecent({ kind: 'genre', id: name, title: name, subtitle: 'Genre' });
    openGenre(name);
  };

  // ---------------------------------------------------------------------------
  // Idle list (recent searches + Browse all)

  const idleItems: IdleItem[] = [];
  if (recents.length > 0) {
    idleItems.push({ type: 'recentHeader', key: 'recentHeader' });
    for (const r of recents) idleItems.push({ type: 'recent', key: recentKey(r), recent: r });
  }
  const genreRows = genres.data ?? [];
  if (genreRows.length > 0) {
    idleItems.push({ type: 'browseHeader', key: 'browseHeader' });
    for (let i = 0; i < genreRows.length; i += 2) {
      idleItems.push({ type: 'genres', key: `g:${genreRows[i].name}`, pair: genreRows.slice(i, i + 2), start: i });
    }
  }
  if (idleItems.length === 0 && !genres.loading) idleItems.push({ type: 'empty', key: 'empty' });

  const renderIdle = ({ item }: { item: IdleItem }) => {
    switch (item.type) {
      case 'recentHeader':
        return <SectionTitle title="Recent searches" action={{ label: 'Clear all', onPress: () => clearRecents() }} style={styles.recentHeader} />;
      case 'recent': {
        const r = item.recent;
        const key = item.key;
        if (r.kind === 'query') {
          return (
            <RecentItem id={key} title={r.query} subtitle="Search" round={false} onPress={() => openRecent(r)} onRemove={() => removeRecent(key)} />
          );
        }
        return (
          <RecentItem
            id={key}
            title={r.title}
            subtitle={r.subtitle ?? ''}
            coverArt={r.coverArt}
            round={r.kind === 'artist'}
            onPress={() => openRecent(r)}
            onRemove={() => removeRecent(key)}
          />
        );
      }
      case 'browseHeader':
        return (
          <SectionTitle
            title="Browse all"
            // The tiles show the top genres; the directory pages through every genre (parity W10).
            action={genreRows.length >= GENRE_TILES ? { label: 'See all', onPress: () => openBrowse('genres') } : undefined}
            style={recents.length > 0 ? styles.browseHeader : styles.browseHeaderFirst}
          />
        );
      case 'genres':
        return (
          <View style={styles.genreRow}>
            {item.pair.map((g, j) => (
              <GenreTile key={g.name} name={g.name} coverArt={g.coverArt} width={tileWidth} index={item.start + j} onPress={onGenre} />
            ))}
          </View>
        );
      case 'empty':
        return <EmptyState title="Search your library" body="Find artists, songs, albums and playlists on your Navidrome server." />;
    }
  };

  // ---------------------------------------------------------------------------
  // Results

  const results: ResultItem[] = outcome ? toResultItems(outcome.buckets, filter) : [];
  const songIndex = new Map((outcome?.buckets.songs ?? []).map((s, i) => [s.id, i]));

  const renderResult = ({ item, index }: { item: ResultItem; index: number }) => {
    switch (item.type) {
      case 'header':
        return (
          <SectionTitle
            title={item.title}
            style={index === 0 ? styles.resultHeaderFirst : styles.resultHeader}
            action={item.count > ALL_VIEW_LIMITS[kindsForFilter(item.filter)[0]] ? { label: 'See all', onPress: () => setFilter(item.filter) } : undefined}
          />
        );
      case 'song':
        return (
          <SearchSongSwipe key={item.item.id} id={item.item.id}>
            <SongItem
              song={item.item}
              index={songIndex.get(item.item.id) ?? 0}
              onPress={onSong}
              onMore={(s) => openSongActions(s.id, { context: { kind: 'search', title: 'Search' } })}
            />
          </SearchSongSwipe>
        );
      case 'artist':
        return <ArtistItem artist={item.item} onPress={() => onArtist(item.item)} subtitle="Artist" />;
      case 'album':
        return <AlbumItem album={item.item} onPress={() => onAlbum(item.item)} onMore={openAlbumActions} />;
      case 'playlist':
        return (
          <PlaylistItem
            playlist={item.item}
            subtitle={playlistSubtitle(item.item, username)}
            onPress={() => onPlaylist(item.item)}
            onMore={openPlaylistActions}
          />
        );
    }
  };

  const noMatches = typing && outcome && outcome.query === query.trim() && results.length === 0 && !loading;

  return (
    <ScreenFrame>
      <View style={{ paddingTop: insets.top + spacing.pageTop }}>
        <Txt variant="title" style={styles.title} accessibilityRole="header">
          Search
        </Txt>
        <SearchInput inputRef={inputRef} value={query} onChangeText={setQuery} placeholder="Artists, songs, albums..." onSubmit={onSubmit} />
        <ChipRow items={SEARCH_FILTERS} value={filter} onChange={setFilter} style={styles.chips} />
      </View>
      {typing ? (
        <FlashList
          key="results"
          data={results}
          renderItem={renderResult}
          keyExtractor={(i) => i.key}
          getItemType={(i) => i.type}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          // Same air below the chips as the idle list: a section header sits where "Recent searches" does;
          // a filtered list's first thumbnail is 24 pt under the chips too (rows carry 8 pt of their own).
          contentContainerStyle={{ paddingTop: filter === 'all' ? RHYTHM.sectionTop : RHYTHM.sectionTopAfterRows, paddingBottom: bottom }}
          onEndReached={filter === 'all' ? undefined : loadMore}
          onEndReachedThreshold={0.5}
          ListFooterComponent={loading && outcome && results.length > 0 ? <Loading /> : null}
          ListHeaderComponent={
            <>
              {/* Persistent until Retry succeeds; the query, keyboard and any cached results stay. */}
              {error ? <ErrorLine message={error} onRetry={retry} /> : null}
              {outcome?.source === 'fuzzy' && results.length > 0 ? (
                <Txt variant="caption" style={styles.note}>
                  No exact matches. Showing close matches.
                </Txt>
              ) : null}
              {synced === false && (offline || offlineMode) ? (
                <Txt variant="caption" style={styles.note}>
                  {offlineMode ? 'Offline mode is on.' : 'You’re offline.'} Results cover what has synced to this device so far.
                </Txt>
              ) : null}
              {outcome?.source === 'server' ? (
                <Txt variant="caption" style={styles.note}>
                  Results from your server while the library syncs.
                </Txt>
              ) : null}
            </>
          }
          ListEmptyComponent={
            noMatches && !error ? (
              <EmptyState title={`No results for “${query.trim()}”`} body="Check the spelling or try fewer words." />
            ) : loading && !outcome ? (
              <Loading />
            ) : null
          }
        />
      ) : (
        <FlashList
          key="idle"
          data={idleItems}
          renderItem={renderIdle}
          keyExtractor={(i) => i.key}
          getItemType={(i) => i.type}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={{ paddingBottom: bottom }}
        />
      )}
    </ScreenFrame>
  );
}

// Title → field `titleGap`, field → chips `lg`, then the shared section rhythm (RHYTHM): 24 pt above every
// section title, 12 pt from a title to its rows / tiles. Genre tiles use one gutter across and down.
const styles = StyleSheet.create({
  title: { paddingHorizontal: M, marginBottom: spacing.titleGap },
  chips: { flexGrow: 0, marginTop: spacing.lg },
  recentHeader: { marginTop: RHYTHM.sectionTop, marginBottom: RHYTHM.titleToRows },
  browseHeader: { marginTop: RHYTHM.sectionTopAfterRows, marginBottom: RHYTHM.titleToBlock },
  browseHeaderFirst: { marginTop: RHYTHM.sectionTop, marginBottom: RHYTHM.titleToBlock },
  genreRow: { flexDirection: 'row', gap: spacing.gutter, paddingHorizontal: M, marginBottom: spacing.gutter },
  resultHeaderFirst: { marginBottom: RHYTHM.titleToRows },
  resultHeader: { marginTop: RHYTHM.sectionTopAfterRows, marginBottom: RHYTHM.titleToRows },
  note: { paddingHorizontal: M, paddingBottom: spacing.md },
});
