// Genre page: hero, Play / Shuffle (mixtape shuffle of the genre's songs), "Genre mix" (the src/mixes
// genre recipe, played through Home's playPreset with its intent and offline scope rules) with a
// scope caption, then Songs / Albums chips over paged lists, so every song and album tagged with the
// genre is reachable (parity W10). Local read errors stay visible next to what was loaded (W12).

import { FlashList } from '@shopify/flash-list';
import { useLocalSearchParams } from 'expo-router';
import Sparkles from 'lucide-react-native/icons/sparkles';
import { useState } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';

import { listAlbums } from '@/db/repo/albums';
import { getGenre } from '@/db/repo/genres';
import { listSongIds, listSongs } from '@/db/repo/songs';
import type { AlbumRow, SongRow } from '@/db/types';
import { useIsOffline } from '@/downloads';
import { openAlbumActions, openSongActions } from '@/features/actions';
import { playPreset } from '@/features/home/playPreset';
import { useMusicFolderName } from '@/features/home/useMusicFolderName';
import { C, ChipRow, EmptyState, ErrorLine, GhostButton, Loading, M, RHYTHM, ScreenFrame, SectionTitle, TopBar, Txt, useBottomInset } from '@/features/library/kit';
import { goBack, openAlbum } from '@/features/library/nav';
import { AlbumTile, SongItem } from '@/features/library/rows';
import { settle } from '@/features/library/settle';
import { useLive } from '@/features/library/useLive';
import { usePagedRows } from '@/features/library/usePaged';
import { player, type PlayContext } from '@/player';
import { useSettings } from '@/state/settings';
import { showToast } from '@/state/ui';
import { columnWidth, spacing } from '@/ui/tokens';

import { countLabel, genreMixPreset, genreSongsTitle, joinMeta, mixScopeCaption } from './logic';
import { ActionRow, DetailHero, errorText, mixtapeOrder, runOrToast } from './parts';

type GenreTab = 'songs' | 'albums';
const TABS: readonly { key: GenreTab; label: string }[] = [
  { key: 'songs', label: 'Songs' },
  { key: 'albums', label: 'Albums' },
];
const SONG_PAGE = 150;
const ALBUM_PAGE = 60;

type Item = { type: 'song'; key: string; song: SongRow; index: number } | { type: 'albums'; key: string; pair: AlbumRow[] };

export default function GenreScreen() {
  const params = useLocalSearchParams<{ name: string }>();
  const name = String(params.name ?? '');
  const bottom = useBottomInset();
  const { width } = useWindowDimensions();
  const tileWidth = columnWidth(width, 2);
  const [tab, setTab] = useState<GenreTab>('songs');
  const [mixing, setMixing] = useState(false);
  const offline = useIsOffline();
  const musicFolderId = useSettings((s) => s.musicFolderId);
  const folderName = useMusicFolderName(musicFolderId);

  const genre = useLive(`genre:${name}`, ['genres'], () => getGenre(name), !!name);
  // Everything here is ordered by play count, so local play bumps ('plays') re-read it.
  const cover = useLive(`genreCover:${name}`, ['albums', 'plays'], () => listAlbums({ genre: name, sort: 'playCount', limit: 1 }), !!name);
  const songs = usePagedRows<SongRow>(
    `genreSongs:${name}`,
    ['songs', 'starred', 'plays'],
    (offset, limit) => listSongs({ genre: name, sort: 'playCount', offset, limit }),
    { pageSize: SONG_PAGE, enabled: !!name && tab === 'songs' },
  );
  const albums = usePagedRows<AlbumRow>(
    `genreAlbums:${name}`,
    ['albums', 'starred', 'plays'],
    (offset, limit) => listAlbums({ genre: name, sort: 'playCount', offset, limit }),
    { pageSize: ALBUM_PAGE, enabled: !!name && tab === 'albums' },
  );
  const paged = tab === 'songs' ? songs : albums;

  const g = genre.data;
  const hasSongs = (g?.songCount ?? 0) > 0 || songs.rows.length > 0;
  const ctx: PlayContext = { kind: 'genre', id: name, title: name };

  /** Plays every song of the genre in the list's order (not only loaded pages), from `songId`. */
  const playFrom = (songId?: string) =>
    void runOrToast(async () => {
      const ids = await listSongIds({ genre: name, sort: 'playCount' });
      if (!ids.length) return;
      const start = songId ? Math.max(0, ids.indexOf(songId)) : 0;
      await player.playSongs(ids, start, ctx);
    }, 'Could not start playback.');
  // Mixtape shuffle over every song tagged with the genre.
  const shuffle = () =>
    void runOrToast(async () => {
      const all = await listSongs({ genre: name, limit: 100_000 });
      if (all.length) await player.playMix({ songIds: mixtapeOrder(all) }, ctx);
    }, 'Could not start playback.');
  const genreMix = async () => {
    if (mixing) return;
    setMixing(true);
    // playPreset reserves the playback intent first (a newer choice or account switch wins) and,
    // offline, mixes only downloaded songs; it resolves with an honest message when nothing fits.
    // settle() instead of try/finally keeps this component compiled (PERF-05).
    const r = await settle(() => playPreset(genreMixPreset(name)));
    setMixing(false);
    if (!r.ok) showToast({ message: errorText(r.error, 'Could not make this mix.'), kind: 'error' });
    else if (r.value) showToast({ message: r.value, kind: 'info' });
  };

  const items: Item[] = [];
  if (tab === 'songs') songs.rows.forEach((song, index) => items.push({ type: 'song', key: song.id, song, index }));
  else for (let i = 0; i < albums.rows.length; i += 2) items.push({ type: 'albums', key: `al:${albums.rows[i].id}`, pair: albums.rows.slice(i, i + 2) });

  const meta = joinMeta([g ? countLabel(g.songCount, 'song', 'songs') : '', g ? countLabel(g.albumCount, 'album', 'albums') : '']);
  const readError = paged.error ? 'Could not read this genre on this device.' : null;

  const header = (
    <DetailHero coverArt={cover.data?.[0]?.coverArt ?? null} title={name} meta={meta}>
      <ActionRow onPlay={() => playFrom()} onShuffle={shuffle} disabled={!hasSongs} />
      <GhostButton
        label={mixing ? 'Making your mix…' : 'Genre mix'}
        icon={<Sparkles size={18} color={C.accent} strokeWidth={2} />}
        onPress={() => void genreMix()}
        disabled={mixing || !hasSongs}
        style={styles.mix}
      />
      <Txt variant="caption" style={styles.scope}>
        {mixScopeCaption({ offline, musicFolderId, folderName })}
      </Txt>
      <ChipRow items={TABS} value={tab} onChange={setTab} style={styles.chips} />
      {tab === 'songs' && songs.rows.length > 0 ? <SectionTitle title={genreSongsTitle(songs.rows)} style={styles.section} /> : null}
      {readError && paged.rows.length > 0 ? <ErrorLine message={readError} onRetry={paged.done ? paged.reload : paged.loadMore} /> : null}
    </DetailHero>
  );

  return (
    <ScreenFrame glow={false}>
      <FlashList
        data={items}
        keyExtractor={(i) => i.key}
        getItemType={(i) => i.type}
        renderItem={({ item }) =>
          item.type === 'song' ? (
            <SongItem song={item.song} index={item.index} onPress={(s) => playFrom(s.id)} onMore={(s) => openSongActions(s.id, { context: ctx })} />
          ) : (
            <View style={styles.gridRow}>
              {item.pair.map((al) => (
                <AlbumTile key={al.id} album={al} width={tileWidth} onPress={openAlbum} onLongPress={openAlbumActions} />
              ))}
            </View>
          )
        }
        ListHeaderComponent={header}
        ListEmptyComponent={
          paged.loading ? (
            <Loading />
          ) : readError ? (
            <ErrorLine message={readError} onRetry={paged.reload} />
          ) : (
            <EmptyState
              title={tab === 'songs' ? `No ${name} songs` : `No ${name} albums`}
              body={`Nothing in your library carries this genre${tab === 'albums' ? ' at album level' : ''}.`}
            />
          )
        }
        ListFooterComponent={paged.loadingMore ? <Loading /> : null}
        // After a failed page, wait for Retry instead of re-requesting on every end-reached event.
        onEndReached={readError ? undefined : paged.loadMore}
        onEndReachedThreshold={0.6}
        contentContainerStyle={{ paddingBottom: bottom }}
      />
      <View style={styles.topBar}>
        <TopBar onBack={goBack} />
      </View>
    </ScreenFrame>
  );
}

// Under the action row: Genre mix, its scope caption (`sm`), then a section gap to the Songs / Albums chips, `lg`
// to the list title (or straight to the album grid), and the usual title → rows gap.
const styles = StyleSheet.create({
  mix: { marginHorizontal: M, marginBottom: spacing.sm },
  scope: { paddingHorizontal: M, textAlign: 'center' },
  chips: { flexGrow: 0, marginTop: RHYTHM.sectionTop, marginBottom: spacing.lg },
  section: { marginBottom: RHYTHM.titleToRows },
  gridRow: { flexDirection: 'row', gap: spacing.gutter, paddingHorizontal: M, marginBottom: spacing.gutter },
  topBar: { position: 'absolute', top: 0, left: 0, right: 0 },
});
