/**
 * Home feed rows (board1 Home phone, measured in pt on the 402 pt reference): section headers,
 * tall artwork carousels (144×187, gap 12, radius 12), song rows (46 pt thumb, 60 pt pitch) and
 * the extra carousels (mixes, playlists) in the same visual language.
 */
import { FlashList } from '@shopify/flash-list';
import { memo, useCallback } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import type { SongRow } from '@/db/types';
import { useCoverSource } from '@/features/chrome/Cover';
import { formatCount, formatDuration } from '@/lib/format';
import type { MixPreset } from '@/mixes';
import { useIsCurrentSong, usePlayerStore, type QueueSession } from '@/player';
import { AlbumCard } from '@/ui/components/AlbumCard';
import { AppText } from '@/ui/components/AppText';
import { SectionHeader } from '@/ui/components/SectionHeader';
import { SongRow as UiSongRow } from '@/ui/components/SongRow';
import { SquareCard } from '@/ui/components/SquareCard';
import { metrics, spacing } from '@/ui/tokens';
import { cardCaptionHeight } from '@/ui/textScale';

import { MixCard } from './MixCard';
import { SESSION_CARD, SessionCard } from './SessionCard';
import type { HomeAlbum, HomePlaylist } from './useHomeData';

const CARD = metrics.albumCard;
const SQUARE = metrics.squareCard;
const GAP = spacing.cardGap;

// ---------------------------------------------------------------------------------------------
// Section header

interface SectionProps {
  title: string;
  /** Space above / below the 24 pt title row (sections.ts SECTION_RHYTHM). */
  top: number;
  bottom: number;
  onSeeAll?: () => void;
  onPlayAll?: () => void;
}

export const SectionRow = memo(function SectionRow({ title, top, bottom, onSeeAll, onPlayAll }: SectionProps) {
  return (
    <SectionHeader
      title={title}
      actionLabel={onPlayAll ? 'Play all' : undefined}
      onAction={onPlayAll ?? onSeeAll}
      style={[styles.section, { paddingTop: top, paddingBottom: bottom }]}
    />
  );
});

// ---------------------------------------------------------------------------------------------
// Album carousels

interface AlbumTileProps {
  album: HomeAlbum;
  variant: 'tall' | 'square';
  onPress(id: string): void;
  onLongPress(id: string): void;
}

const AlbumTile = memo(function AlbumTile({ album, variant, onPress, onLongPress }: AlbumTileProps) {
  const tall = variant === 'tall';
  const cover = useCoverSource(album.coverArt, tall ? CARD.height : SQUARE);
  const common = {
    title: album.name,
    subtitle: album.artist || undefined,
    coverUri: cover.uri,
    coverCacheKey: cover.cacheKey,
    coverLocalUri: cover.localUri,
    recyclingKey: album.id,
    onPress: () => onPress(album.id),
    onLongPress: () => onLongPress(album.id),
  };
  // Tall cards show artwork only (board1); square shelves add the caption.
  return tall ? <AlbumCard {...common} /> : <SquareCard {...common} fallbackIcon="album" />;
});

interface AlbumCarouselProps {
  albums: readonly HomeAlbum[];
  variant: 'tall' | 'square';
  onOpen(id: string): void;
  onMore(id: string): void;
}

export const AlbumCarousel = memo(function AlbumCarousel({ albums, variant, onOpen, onMore }: AlbumCarouselProps) {
  const { fontScale } = useWindowDimensions();
  const captionHeight = cardCaptionHeight(fontScale);
  const renderItem = useCallback(
    ({ item }: { item: HomeAlbum }) => <AlbumTile album={item} variant={variant} onPress={onOpen} onLongPress={onMore} />,
    [variant, onOpen, onMore],
  );
  return (
    <View style={{ height: (variant === 'tall' ? CARD.height : SQUARE) + captionHeight }}>
      <FlashList
        horizontal
        data={albums}
        renderItem={renderItem}
        keyExtractor={(a) => a.id}
        ItemSeparatorComponent={Gap}
        contentContainerStyle={styles.railContent}
        showsHorizontalScrollIndicator={false}
      />
    </View>
  );
});

const Gap = () => <View style={styles.gap} />;

// ---------------------------------------------------------------------------------------------
// Mixes and playlists

interface MixCarouselProps {
  mixes: readonly MixPreset[];
  busyId: string | null;
  onPlay(preset: MixPreset): void;
}

export const MixCarousel = memo(function MixCarousel({ mixes, busyId, onPlay }: MixCarouselProps) {
  const { fontScale } = useWindowDimensions();
  const renderItem = useCallback(
    ({ item }: { item: MixPreset }) => <MixCard preset={item} busy={busyId === item.id} onPress={onPlay} />,
    [busyId, onPlay],
  );
  return (
    <View style={{ height: SQUARE + cardCaptionHeight(fontScale) }}>
      <FlashList
        horizontal
        data={mixes}
        extraData={busyId}
        renderItem={renderItem}
        keyExtractor={(m) => m.id}
        ItemSeparatorComponent={Gap}
        contentContainerStyle={styles.railContent}
        showsHorizontalScrollIndicator={false}
      />
    </View>
  );
});

interface SessionCarouselProps {
  sessions: readonly QueueSession[];
  busyId: string | null;
  onResume(id: string): void;
}

export const SessionCarousel = memo(function SessionCarousel({ sessions, busyId, onResume }: SessionCarouselProps) {
  const renderItem = useCallback(
    ({ item }: { item: QueueSession }) => <SessionCard session={item} busy={busyId === item.id} onPress={onResume} />,
    [busyId, onResume],
  );
  return (
    <View style={styles.sessionRail}>
      <FlashList
        horizontal
        data={sessions}
        extraData={busyId}
        renderItem={renderItem}
        keyExtractor={(s) => s.id}
        ItemSeparatorComponent={Gap}
        contentContainerStyle={styles.railContent}
        showsHorizontalScrollIndicator={false}
      />
    </View>
  );
});

interface PlaylistTileProps {
  playlist: HomePlaylist;
  onPress(id: string): void;
  onMore(id: string): void;
}

export const PlaylistTile = memo(function PlaylistTile({ playlist, onPress, onMore }: PlaylistTileProps) {
  const cover = useCoverSource(playlist.coverArt, SQUARE);
  return (
    <SquareCard
      title={playlist.name}
      subtitle={formatCount(playlist.songCount, 'song')}
      coverUri={cover.uri}
      coverCacheKey={cover.cacheKey}
      coverLocalUri={cover.localUri}
      recyclingKey={playlist.id}
      fallbackIcon="queue"
      onPress={() => onPress(playlist.id)}
      onLongPress={() => onMore(playlist.id)}
      onMore={() => onMore(playlist.id)}
    />
  );
});

interface PlaylistCarouselProps {
  playlists: readonly HomePlaylist[];
  onOpen(id: string): void;
  onMore(id: string): void;
}

export const PlaylistCarousel = memo(function PlaylistCarousel({ playlists, onOpen, onMore }: PlaylistCarouselProps) {
  const { fontScale } = useWindowDimensions();
  const renderItem = useCallback(
    ({ item }: { item: HomePlaylist }) => <PlaylistTile playlist={item} onPress={onOpen} onMore={onMore} />,
    [onOpen, onMore],
  );
  return (
    <View style={{ height: SQUARE + cardCaptionHeight(fontScale) }}>
      <FlashList
        horizontal
        data={playlists}
        renderItem={renderItem}
        keyExtractor={(p) => p.id}
        ItemSeparatorComponent={Gap}
        contentContainerStyle={styles.railContent}
        showsHorizontalScrollIndicator={false}
      />
    </View>
  );
});

// ---------------------------------------------------------------------------------------------
// Song rows (Daily mixtape)

interface SongItemProps {
  song: SongRow;
  index: number;
  onPress(index: number): void;
  onLongPress(songId: string, index: number): void;
}

/** Reads its own now-playing state, so a track change re-renders only the old and new current rows, not the feed. */
export const HomeSongRow = memo(function HomeSongRow({ song, index, onPress, onLongPress }: SongItemProps) {
  const current = useIsCurrentSong(song.id);
  const playing = usePlayerStore((s) => s.isPlaying && s.current?.id === song.id);
  const cover = useCoverSource(song.coverArt, metrics.songThumb.compact);
  return (
    <UiSongRow
      title={song.title}
      subtitle={song.displayArtist || song.artist}
      coverUri={cover.uri}
      coverCacheKey={cover.cacheKey}
      coverLocalUri={cover.localUri}
      recyclingKey={song.id}
      explicit={song.explicit}
      size="compact"
      trailing="duration"
      duration={formatDuration(song.duration)}
      active={current}
      playing={playing}
      liked={song.starredAt !== null}
      onPress={() => onPress(index)}
      onLongPress={() => onLongPress(song.id, index)}
      style={styles.songRow}
    />
  );
});

/** `beforeContent`: a rail follows under the same header (keep the header → content gap); else the next section's own gap applies. */
export const NoteRow = memo(function NoteRow({ message, beforeContent }: { message: string; beforeContent: boolean }) {
  return (
    <AppText variant="emptyBody" style={[styles.note, beforeContent && styles.noteBeforeContent]}>
      {message}
    </AppText>
  );
});

const styles = StyleSheet.create({
  // "See all" / "Play all", durations and the bell all end on the right gutter.
  section: { paddingHorizontal: spacing.margin },
  // Large text lets the two caption lines wrap; the card grows with minHeight, so the rail does too.
  sessionRail: { minHeight: SESSION_CARD.minHeight },
  railContent: { paddingHorizontal: spacing.margin },
  gap: { width: GAP },
  songRow: { paddingHorizontal: spacing.margin },
  // A note reads as the header's subtitle; content after it keeps the usual header → content gap.
  note: { paddingHorizontal: spacing.margin },
  noteBeforeContent: { paddingBottom: spacing.sectionContent },
});
