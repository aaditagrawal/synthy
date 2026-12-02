// Album detail: hero (cover glow, title, artist link, meta line), action row, disc-grouped
// track list with numbers. Renders from SQLite and refreshes with getAlbum on open.

import { FlashList } from '@shopify/flash-list';
import { useLocalSearchParams } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { getAlbum, getAlbumInfo } from '@/db/repo/albums';
import { albumSongs } from '@/db/repo/songs';
import { refreshAlbum } from '@/db/sync';
import type { SongRow } from '@/db/types';
import { downloads, useCollectionDownloadState, useIsOffline } from '@/downloads';
import { openAlbumActions, openSongActions } from '@/features/actions';
import { C, EmptyState, ErrorLine, Loading, M, RHYTHM, ScreenFrame, SectionTitle, TopBar, Txt, useBottomInset } from '@/features/library/kit';
import { goBack, openArtist } from '@/features/library/nav';
import { SongItem } from '@/features/library/rows';
import { useLive } from '@/features/library/useLive';
import { useRefresh } from '@/features/library/useRefresh';
import { player, type PlayContext } from '@/player';
import { spacing } from '@/ui/tokens';

import { albumMetaParts, albumTrackSubtitle, buildTrackList, cleanBiography, joinMeta, type TrackListItem } from './logic';
import { ActionRow, DetailHero, DetailMissing, DiscHeader, ExpandableText, StatusNote, mixtapeOrder, runOrToast, toggleCollectionDownload } from './parts';

/** "October 5, 2016" / "October 2016" / "2016" from YYYY[-MM[-DD]]. */
function releaseDateLabel(date: string | null): string {
  if (!date) return '';
  const [y, m, d] = date.split('-').map((p) => Number(p));
  if (!y) return '';
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  if (!m) return String(y);
  if (!d) return `${months[m - 1]} ${y}`;
  return `${months[m - 1]} ${d}, ${y}`;
}

export default function AlbumScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const id = String(params.id ?? '');
  const bottom = useBottomInset();
  const offline = useIsOffline();

  const album = useLive(`album:${id}`, ['albums', 'starred'], () => getAlbum(id), !!id);
  const songs = useLive(`albumSongs:${id}`, ['songs', 'starred'], () => albumSongs(id), !!id);
  // getAlbum + getAlbumInfo2 (notes); the notes are stored, so they reopen offline (parity W12).
  const refresh = useRefresh(id || null, () => refreshAlbum(id, { maxAgeMs: 10 * 60_000, info: true }));
  const info = useLive(`albumInfo:${id}`, ['album_info'], () => getAlbumInfo(id), !!id);
  const dl = useCollectionDownloadState('album', id);

  const a = album.data ?? null;
  const rows: SongRow[] = songs.data ?? [];
  const ctx: PlayContext | null = a ? { kind: 'album', id: a.id, title: a.name } : null;
  const ids = rows.map((s) => s.id);
  const items: TrackListItem<SongRow>[] = buildTrackList(rows, a?.discTitles);

  const play = (index = 0) => {
    if (ctx && ids.length) void runOrToast(() => player.playSongs(ids, index, ctx), 'Could not start playback.');
  };
  // Mixtape shuffle: uniform order with artist/album spacing, loaded with player shuffle off.
  const shuffle = () => {
    if (ctx && rows.length) void runOrToast(() => player.playMix({ songIds: mixtapeOrder(rows) }, ctx), 'Could not start playback.');
  };

  if (!a) {
    return (
      <DetailMissing
        noun="album"
        loading={album.loading || refresh.refreshing}
        offline={offline}
        error={refresh.error ?? (album.error ? 'Could not read this album on this device.' : null)}
        onRetry={() => {
          album.reload();
          refresh.retry();
        }}
      />
    );
  }

  const meta = joinMeta(albumMetaParts({ ...a, songCount: rows.length || a.songCount, duration: a.duration }));
  const released = releaseDateLabel(a.originalReleaseDate ?? a.releaseDate);
  const footer = [released ? `Released ${released}` : '', ...a.recordLabels.map((l) => `© ${l}`)].filter(Boolean);
  const notes = cleanBiography(info.data?.notes);
  const albumArtist = a.displayArtist || a.artist;

  const header = (
    <DetailHero
      coverArt={a.coverArt}
      title={a.version ? `${a.name} (${a.version})` : a.name}
      subtitle={albumArtist}
      onSubtitle={a.artistId ? () => openArtist(a.artistId) : undefined}
      meta={meta}
    >
      <ActionRow
        onPlay={() => play(0)}
        onShuffle={shuffle}
        disabled={ids.length === 0}
        like={{ kind: 'album', id: a.id, known: !!a.starredAt }}
        download={{
          state: dl,
          onToggle: () =>
            void toggleCollectionDownload(
              dl,
              () => downloads.pin('album', a.id),
              (removeFiles) => downloads.unpin('album', a.id, removeFiles),
            ),
        }}
        onMore={() => openAlbumActions(a.id)}
      />
      {refresh.error && !offline ? <ErrorLine message={refresh.error} onRetry={refresh.retry} /> : null}
      {offline && rows.length === 0 && !songs.loading ? <StatusNote text="You're offline. The songs of this album appear after it syncs." /> : null}
    </DetailHero>
  );

  return (
    <ScreenFrame glow={false}>
      <FlashList
        data={items}
        keyExtractor={(i) => i.key}
        getItemType={(i) => i.type}
        renderItem={({ item, index }) =>
          item.type === 'disc' ? (
            <DiscHeader disc={item.disc} title={item.title} first={index === 0} />
          ) : (
            <SongItem
              song={item.song}
              index={item.index}
              number={item.number}
              subtitle={albumTrackSubtitle(item.song.displayArtist || item.song.artist, albumArtist, item.song.duration)}
              onPress={(_s, index) => play(index)}
              onMore={(s) => openSongActions(s.id, { context: ctx ?? undefined })}
            />
          )
        }
        ListHeaderComponent={header}
        ListEmptyComponent={
          songs.loading || refresh.refreshing ? (
            <Loading />
          ) : songs.error ? (
            <ErrorLine message="Could not read the songs of this album on this device." onRetry={songs.reload} />
          ) : offline ? null : (
            <EmptyState title="No songs" body="This album has no songs on your server." />
          )
        }
        ListFooterComponent={
          footer.length || notes ? (
            <View>
              {footer.length ? (
                <View style={styles.footer}>
                  {footer.map((line) => (
                    <Txt key={line} variant="caption">
                      {line}
                    </Txt>
                  ))}
                </View>
              ) : null}
              {notes ? (
                <>
                  <SectionTitle title="About this album" style={styles.notesTitle} />
                  <ExpandableText text={notes} what="album notes" />
                </>
              ) : null}
            </View>
          ) : null
        }
        contentContainerStyle={{ paddingBottom: bottom }}
      />
      <View style={styles.topBar}>
        <TopBar onBack={goBack} />
      </View>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  footer: { paddingHorizontal: M, paddingTop: RHYTHM.sectionTopAfterRows, gap: spacing.xs },
  // ExpandableText adds `sm` above the notes: xs + sm = the 12 pt title → content gap.
  notesTitle: { marginTop: RHYTHM.sectionTop, marginBottom: spacing.xs },
  topBar: { position: 'absolute', top: 0, left: 0, right: 0, backgroundColor: 'transparent', borderBottomColor: C.divider },
});
