// Artist detail: image, expandable biography, Top songs (server getTopSongs, falling back to the
// most played local songs), Albums grid by year, Appears on, Similar artists, Artist radio.

import { FlashList } from '@shopify/flash-list';
import { useLocalSearchParams } from 'expo-router';
import LoaderCircle from 'lucide-react-native/icons/loader-circle';
import Radio from 'lucide-react-native/icons/radio';
import { useEffect, useState } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';

import { artistAlbums, artistAppearsOn } from '@/db/repo/albums';
import { getArtist, getArtistInfo } from '@/db/repo/artists';
import { artistSongs, getSongs } from '@/db/repo/songs';
import { refreshArtist } from '@/db/sync';
import type { AlbumRow, ArtistRow, SongRow } from '@/db/types';
import { useIsOffline } from '@/downloads';
import { openAlbumActions, openArtistActions, openSongActions } from '@/features/actions';
import { C, EmptyState, ErrorLine, Loading, M, RHYTHM, ScreenFrame, SectionTitle, TopBar, useBottomInset } from '@/features/library/kit';
import { goBack, openAlbum, openArtist } from '@/features/library/nav';
import { AlbumTile, ArtistTile, SongItem } from '@/features/library/rows';
import { useLive } from '@/features/library/useLive';
import { useRefresh } from '@/features/library/useRefresh';
import { player, type PlayContext } from '@/player';
import { getClientOrNull } from '@/state/session';
import { columnWidth, spacing } from '@/ui/tokens';

import { cleanBiography, countLabel, joinMeta, localTopSongs, resolveServerTopSongs, sortAlbumsByYear } from './logic';
import { ActionRow, DetailHero, DetailMissing, ExpandableText, RoundButton, mixtapeOrder, runOrToast } from './parts';

const TOP_SHOWN = 5;
const TOP_MAX = 10;

type Item =
  | { type: 'section'; key: string; title: string; action?: { label: string; onPress: () => void }; top: number; below: number }
  | { type: 'song'; key: string; song: SongRow; index: number }
  | { type: 'albums'; key: string; pair: AlbumRow[] }
  | { type: 'carousel'; key: string; albums: AlbumRow[] }
  | { type: 'similar'; key: string; artists: { id: string; name: string; coverArt: string; artistImageUrl: string }[] };

/** Top songs: server ranking restricted to songs in the local library, else local play counts. */
function useTopSongs(artist: ArtistRow | null, localSongs: SongRow[], offline: boolean): SongRow[] {
  // Server ranking keyed by artist so a stale result never shows on another artist's page.
  const [server, setServer] = useState<{ id: string; rows: SongRow[] } | null>(null);
  const name = artist?.name;
  const id = artist?.id;
  useEffect(() => {
    const client = getClientOrNull();
    if (!name || !id || !client || offline) return;
    let alive = true;
    client
      .getTopSongs(name, id, TOP_MAX * 2)
      .then(async (songs) => {
        const ids = resolveServerTopSongs(
          songs.map((s) => s.id),
          new Set(),
          TOP_MAX * 2,
        );
        const rows = ids.length ? await getSongs(ids) : [];
        if (alive) setServer({ id, rows: rows.slice(0, TOP_MAX) });
      })
      // getTopSongs is often empty or unavailable on Navidrome; the local ranking is the fallback.
      .catch(() => alive && setServer({ id, rows: [] }));
    return () => {
      alive = false;
    };
  }, [name, id, offline]);
  if (server && server.id === id && server.rows.length > 0) return server.rows;
  return localTopSongs(localSongs, TOP_MAX);
}

export default function ArtistScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const id = String(params.id ?? '');
  const bottom = useBottomInset();
  const { width } = useWindowDimensions();
  const tileWidth = columnWidth(width, 2);
  const [topExpanded, setTopExpanded] = useState(false);
  const [radioPending, setRadioPending] = useState(false);
  const offline = useIsOffline();

  const artist = useLive(`artist:${id}`, ['artists', 'starred'], () => getArtist(id), !!id);
  const info = useLive(`artistInfo:${id}`, ['artist_info'], () => getArtistInfo(id), !!id);
  const albums = useLive(`artistAlbums:${id}`, ['albums'], () => artistAlbums(id), !!id);
  const appearsOn = useLive(`appearsOn:${id}`, ['albums', 'songs'], () => artistAppearsOn(id, 30), !!id);
  // 'plays': the local Top songs fallback ranks by play count.
  const songs = useLive(`artistSongs:${id}`, ['songs', 'starred', 'plays'], () => artistSongs(id, { sort: 'album' }), !!id);
  const refresh = useRefresh(id || null, () => refreshArtist(id, { maxAgeMs: 60 * 60_000 }));

  const a = artist.data ?? null;
  const allSongs = songs.data ?? [];
  const top = useTopSongs(a, allSongs, offline);
  const ctx: PlayContext | null = a ? { kind: 'artist', id: a.id, title: a.name } : null;

  if (!a) {
    return (
      <DetailMissing
        noun="artist"
        loading={artist.loading || refresh.refreshing}
        offline={offline}
        error={refresh.error ?? (artist.error ? 'Could not read this artist on this device.' : null)}
        onRetry={() => {
          artist.reload();
          refresh.retry();
        }}
      />
    );
  }

  const bio = cleanBiography(info.data?.biography);
  // Local read failures stay visible instead of reading as an artist without albums (parity W12).
  const partError = !!(albums.error || appearsOn.error || info.error);
  const albumList = sortAlbumsByYear(albums.data ?? []);
  const appears = appearsOn.data ?? [];
  const similar = (info.data?.similar ?? []).filter((s) => s.inLibrary);
  const heroImage = info.data?.largeImageUrl || a.artistImageUrl || null;

  const playAll = () => {
    if (ctx && allSongs.length) void runOrToast(() => player.playSongs(allSongs.map((s) => s.id), 0, ctx), 'Could not start playback.');
  };
  const playTop = (index: number) => {
    if (ctx) void runOrToast(() => player.playSongs(top.map((s) => s.id), index, { ...ctx, title: `${a.name} · Top songs` }), 'Could not start playback.');
  };
  // Mixtape shuffle of every song by the artist (artist/album spacing, player shuffle off).
  const shuffle = () => {
    if (ctx && allSongs.length) void runOrToast(() => player.playMix({ songIds: mixtapeOrder(allSongs) }, ctx), 'Could not start playback.');
  };
  // Navidrome similar-song radio; its honest "nothing matched" / offline copy is shown as a toast.
  const radio = async () => {
    if (radioPending) return;
    setRadioPending(true);
    // runOrToast never rejects, so no try/finally (which would stop the React Compiler, PERF-05).
    await runOrToast(() => player.startRadio({ artistId: a.id }, { kind: 'radio', id: a.id, title: `${a.name} radio` }), 'Could not start the radio.');
    setRadioPending(false);
  };

  const items: Item[] = [];
  // 24 pt of air above each section title whatever precedes it: the hero leaves `sm` (biography) or `lg`
  // (action row), rows leave their 8 pt padding, grid rows their gutter, carousels nothing.
  const sectionTop = (): number => {
    const prev = items[items.length - 1]?.type;
    if (!prev) return bio ? RHYTHM.sectionTop - spacing.sm : RHYTHM.sectionTop - spacing.lg;
    if (prev === 'song') return RHYTHM.sectionTopAfterRows;
    if (prev === 'albums') return RHYTHM.sectionTop - spacing.gutter;
    return RHYTHM.sectionTop;
  };
  if (top.length > 0) {
    items.push({
      type: 'section',
      key: 's:top',
      title: 'Top songs',
      action: top.length > TOP_SHOWN ? { label: topExpanded ? 'Show less' : 'Show more', onPress: () => setTopExpanded((v) => !v) } : undefined,
      top: sectionTop(),
      below: RHYTHM.titleToRows,
    });
    top.slice(0, topExpanded ? TOP_MAX : TOP_SHOWN).forEach((song, index) => items.push({ type: 'song', key: `top:${song.id}`, song, index }));
  }
  if (albumList.length > 0) {
    items.push({ type: 'section', key: 's:albums', title: 'Albums', top: sectionTop(), below: RHYTHM.titleToBlock });
    for (let i = 0; i < albumList.length; i += 2) items.push({ type: 'albums', key: `al:${albumList[i].id}`, pair: albumList.slice(i, i + 2) });
  }
  if (appears.length > 0) {
    items.push({ type: 'section', key: 's:appears', title: 'Appears on', top: sectionTop(), below: RHYTHM.titleToBlock });
    items.push({ type: 'carousel', key: 'appears', albums: appears });
  }
  if (similar.length > 0) {
    items.push({ type: 'section', key: 's:similar', title: 'Similar artists', top: sectionTop(), below: RHYTHM.titleToBlock });
    items.push({ type: 'similar', key: 'similar', artists: similar });
  }

  const meta = joinMeta([
    albumList.length ? countLabel(albumList.length, 'album', 'albums') : '',
    allSongs.length ? countLabel(allSongs.length, 'song', 'songs') : '',
  ]);

  const header = (
    <DetailHero coverArt={heroImage ? null : a.coverArt} uri={heroImage} round title={a.name} meta={meta}>
      <ActionRow
        onPlay={playAll}
        onShuffle={shuffle}
        disabled={allSongs.length === 0}
        like={{ kind: 'artist', id: a.id, known: !!a.starredAt, label: ['Unfollow', 'Follow'] }}
        extra={
          <RoundButton label={radioPending ? 'Starting artist radio' : 'Artist radio'} onPress={() => void radio()} disabled={radioPending}>
            {radioPending ? <LoaderCircle size={20} color={C.accent} strokeWidth={2} /> : <Radio size={20} color={C.text} strokeWidth={2} />}
          </RoundButton>
        }
        onMore={() => openArtistActions(a.id)}
      />
      {refresh.error && !offline ? <ErrorLine message={refresh.error} onRetry={refresh.retry} /> : null}
      {partError ? (
        <ErrorLine
          message="Part of this artist could not be read on this device."
          onRetry={() => {
            albums.reload();
            appearsOn.reload();
            info.reload();
          }}
        />
      ) : null}
      <ExpandableText text={bio} what="biography" />
    </DetailHero>
  );

  return (
    <ScreenFrame glow={false}>
      <FlashList
        data={items}
        keyExtractor={(i) => i.key}
        getItemType={(i) => i.type}
        renderItem={({ item }) => {
          switch (item.type) {
            case 'section':
              return <SectionTitle title={item.title} action={item.action} style={{ marginTop: item.top, marginBottom: item.below }} />;
            case 'song':
              return (
                <SongItem
                  song={item.song}
                  index={item.index}
                  number={item.index + 1}
                  subtitle={item.song.album}
                  onPress={(_s, index) => playTop(index)}
                  onMore={(s) => openSongActions(s.id, { context: ctx ?? undefined })}
                />
              );
            case 'albums':
              return (
                <View style={styles.gridRow}>
                  {item.pair.map((al) => (
                    <AlbumTile
                      key={al.id}
                      album={al}
                      width={tileWidth}
                      subtitle={al.year ? String(al.year) : ''}
                      onPress={openAlbum}
                      onLongPress={openAlbumActions}
                    />
                  ))}
                </View>
              );
            // Horizontal FlashLists (performance-r1): only the visible cards mount.
            case 'carousel':
              return (
                <FlashList
                  horizontal
                  data={item.albums}
                  keyExtractor={(al) => al.id}
                  renderItem={({ item: al }) => <AlbumTile album={al} width={144} onPress={openAlbum} onLongPress={openAlbumActions} />}
                  ItemSeparatorComponent={RailGap}
                  contentContainerStyle={styles.carousel}
                  showsHorizontalScrollIndicator={false}
                />
              );
            case 'similar':
              return (
                <FlashList
                  horizontal
                  data={item.artists}
                  keyExtractor={(ar) => ar.id}
                  renderItem={({ item: ar }) => <ArtistTile artist={ar} width={104} onPress={openArtist} />}
                  ItemSeparatorComponent={RailGap}
                  contentContainerStyle={styles.carousel}
                  showsHorizontalScrollIndicator={false}
                />
              );
          }
        }}
        ListHeaderComponent={header}
        ListEmptyComponent={
          songs.loading || albums.loading || refresh.refreshing ? (
            <Loading />
          ) : songs.error ? (
            <ErrorLine message="Could not read this artist's songs on this device." onRetry={songs.reload} />
          ) : (
            <EmptyState title="No music yet" body="This artist has no songs in your library." />
          )
        }
        contentContainerStyle={{ paddingBottom: bottom }}
      />
      <View style={styles.topBar}>
        <TopBar onBack={goBack} />
      </View>
    </ScreenFrame>
  );
}

function RailGap() {
  return <View style={styles.railGap} />;
}

const styles = StyleSheet.create({
  // One grid gutter across and down.
  gridRow: { flexDirection: 'row', gap: spacing.gutter, paddingHorizontal: M, marginBottom: spacing.gutter },
  carousel: { paddingHorizontal: M },
  railGap: { width: spacing.cardGap },
  topBar: { position: 'absolute', top: 0, left: 0, right: 0 },
});
