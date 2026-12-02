import { useThemedStyles } from '@/ui/theme';
// Memoized list rows and tiles for the browse screens (song / artist / album / playlist rows,
// album grid tiles, Liked Songs card, genre tiles, recent-search rows). Adapters over the src/ui
// rows (SongRow, ArtistRow, SquareCard, LikedSongsCard, GenreTile): props stay as they were so the
// sibling screens keep compiling; the visuals come from the shared design system.

import { memo, type ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import type { AlbumRow, ArtistRow as DbArtistRow, PlaylistRow, SongRow as DbSongRow } from '@/db/types';
import { useDownloadState } from '@/downloads';
import { useIsCurrentSong, usePlayerStore } from '@/player';
import { useSettings } from '@/state/settings';
import {
  ArtistRow,
  GenreTile as UiGenreTile,
  Icon,
  LikedCover,
  LikedSongsCard,
  SongRow,
  SquareCard,
  Touchable,
  colors,
  genreTints,
  glyphPull,
  metrics,
  palette,
  radii,
  spacing,
  stableIndex,
} from '@/ui';

import { M, Txt, useArt } from './kit';
import { parseCountText } from './logic';

const THUMB = metrics.songThumb.large;
// src/ui rows put their trailing glyph's ink (⋯, ×, chevron) on the row edge (system-changes SC-4), so every row
// uses the plain screen gutter on both sides.
const ROW_PAD = { paddingHorizontal: M } as const;
/** Chevron pull for the local Liked card, matching src/ui LikedSongsCard. */
const CHEVRON_PULL = glyphPull('chevronRight', 'right', 18, 18, 1.6);

// ---------------------------------------------------------------------------
// Song

export interface SongItemProps {
  song: DbSongRow;
  index: number;
  onPress: (song: DbSongRow, index: number) => void;
  onMore?: (song: DbSongRow, index: number) => void;
  onLongPress?: (song: DbSongRow, index: number) => void;
  /** Track number column instead of the cover (album pages). */
  number?: number | null;
  showCover?: boolean;
  subtitle?: string;
  /** Extra trailing controls (playlist editing); rendered after the row. */
  trailing?: ReactNode;
  dimmed?: boolean;
}

export const SongItem = memo(function SongItem({
  song,
  index,
  onPress,
  onMore,
  onLongPress,
  number,
  showCover = true,
  subtitle,
  trailing,
  dimmed,
}: SongItemProps) {
  const themedStyles = useThemedStyles(styles);
  const showExplicit = useSettings((s) => s.showExplicitBadge);
  const active = useIsCurrentSong(song.id);
  const playing = usePlayerStore((s) => s.isPlaying && s.current?.id === song.id);
  const dl = useDownloadState(song.id);
  const cover = useArt(showCover ? song.coverArt : null, null, THUMB);
  const sub = subtitle ?? (song.displayArtist || song.artist);
  const longPress = onLongPress ?? onMore;
  const row = (
    <SongRow
      title={song.title}
      subtitle={sub || undefined}
      coverUri={cover.uri}
      coverCacheKey={cover.cacheKey}
      coverLocalUri={cover.localUri}
      recyclingKey={`song:${song.id}`}
      explicit={song.explicit && showExplicit}
      size="large"
      leading={number !== undefined ? 'index' : showCover ? 'art' : 'none'}
      index={number ?? undefined}
      trailing={onMore ? 'more' : 'none'}
      active={active}
      playing={playing}
      download={dl.status && dl.status !== 'cancelled' ? { status: dl.status, progress: dl.progress } : null}
      onPress={() => onPress(song, index)}
      onLongPress={longPress ? () => longPress(song, index) : undefined}
      onMore={onMore ? () => onMore(song, index) : undefined}
      style={[trailing ? themedStyles.flexRow : themedStyles.row, dimmed ? themedStyles.dimmed : null]}
    />
  );
  if (!trailing) return row;
  return (
    <View style={themedStyles.withTrailing}>
      {row}
      {trailing}
    </View>
  );
});

// ---------------------------------------------------------------------------
// Artist

export const ArtistItem = memo(function ArtistItem({
  artist,
  onPress,
  subtitle,
}: {
  artist: Pick<DbArtistRow, 'id' | 'name' | 'coverArt' | 'artistImageUrl' | 'albumCount'>;
  onPress: (id: string) => void;
  subtitle?: string;
}) {
  const themedStyles = useThemedStyles(styles);
  const art = useArt(artist.coverArt, artist.artistImageUrl, THUMB);
  const sub = subtitle ?? (artist.albumCount > 0 ? `${artist.albumCount} ${artist.albumCount === 1 ? 'album' : 'albums'}` : 'Artist');
  return (
    <ArtistRow
      name={artist.name}
      subtitle={sub}
      imageUri={art.uri}
      imageCacheKey={art.cacheKey}
      imageLocalUri={art.localUri}
      recyclingKey={`artist:${artist.id}`}
      shape="circle"
      size={THUMB}
      trailing="chevron"
      onPress={() => onPress(artist.id)}
      style={themedStyles.artistRow}
    />
  );
});

// ---------------------------------------------------------------------------
// Album

export function albumSubtitle(a: Pick<AlbumRow, 'displayArtist' | 'artist' | 'year'>): string {
  const who = a.displayArtist || a.artist;
  return [who, a.year ? String(a.year) : ''].filter(Boolean).join(' · ');
}

export const AlbumItem = memo(function AlbumItem({
  album,
  onPress,
  onMore,
  subtitle,
}: {
  album: AlbumRow;
  onPress: (id: string) => void;
  onMore?: (id: string) => void;
  subtitle?: string;
}) {
  const themedStyles = useThemedStyles(styles);
  const showExplicit = useSettings((s) => s.showExplicitBadge);
  const cover = useArt(album.coverArt, null, THUMB);
  return (
    <SongRow
      title={album.name}
      subtitle={subtitle ?? albumSubtitle(album)}
      coverUri={cover.uri}
      coverCacheKey={cover.cacheKey}
      coverLocalUri={cover.localUri}
      recyclingKey={`album:${album.id}`}
      explicit={album.explicit && showExplicit}
      size="large"
      trailing={onMore ? 'more' : 'none'}
      onPress={() => onPress(album.id)}
      onLongPress={onMore ? () => onMore(album.id) : undefined}
      onMore={onMore ? () => onMore(album.id) : undefined}
      style={onMore ? themedStyles.row : themedStyles.row}
    />
  );
});

/** Square album tile for grids and carousels. */
export const AlbumTile = memo(function AlbumTile({
  album,
  width,
  onPress,
  onLongPress,
  subtitle,
  style,
}: {
  album: Pick<AlbumRow, 'id' | 'name' | 'coverArt' | 'displayArtist' | 'artist' | 'year'>;
  width: number;
  onPress: (id: string) => void;
  onLongPress?: (id: string) => void;
  subtitle?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const cover = useArt(album.coverArt, null, width);
  return (
    <SquareCard
      title={album.name}
      subtitle={subtitle ?? albumSubtitle(album)}
      coverUri={cover.uri}
      coverCacheKey={cover.cacheKey}
      coverLocalUri={cover.localUri}
      recyclingKey={`tile:${album.id}`}
      width={width}
      fallbackIcon="album"
      onPress={() => onPress(album.id)}
      onLongPress={onLongPress ? () => onLongPress(album.id) : undefined}
      style={style}
    />
  );
});

/** Circular artist tile for carousels (Similar artists). */
export const ArtistTile = memo(function ArtistTile({
  artist,
  width,
  onPress,
}: {
  artist: { id: string; name: string; coverArt: string; artistImageUrl: string };
  width: number;
  onPress: (id: string) => void;
}) {
  const art = useArt(artist.coverArt, artist.artistImageUrl, width);
  return (
    <SquareCard
      title={artist.name}
      coverUri={art.uri}
      coverCacheKey={art.cacheKey}
      coverLocalUri={art.localUri}
      recyclingKey={`artist-tile:${artist.id}`}
      width={width}
      round
      fallbackIcon="artist"
      onPress={() => onPress(artist.id)}
    />
  );
});

// ---------------------------------------------------------------------------
// Playlist

export function playlistSubtitle(p: Pick<PlaylistRow, 'songCount' | 'owner'>, username?: string | null): string {
  const count = `${p.songCount} ${p.songCount === 1 ? 'song' : 'songs'}`;
  return p.owner && p.owner !== username ? `${count} · ${p.owner}` : count;
}

export const PlaylistItem = memo(function PlaylistItem({
  playlist,
  onPress,
  onMore,
  subtitle,
}: {
  playlist: PlaylistRow;
  onPress: (id: string) => void;
  onMore?: (id: string) => void;
  subtitle: string;
}) {
  const themedStyles = useThemedStyles(styles);
  const cover = useArt(playlist.coverArt, null, THUMB);
  return (
    <SongRow
      title={playlist.name}
      subtitle={subtitle}
      coverUri={cover.uri}
      coverCacheKey={cover.cacheKey}
      coverLocalUri={cover.localUri}
      recyclingKey={`pl:${playlist.id}`}
      size="large"
      trailing={onMore ? 'more' : 'none'}
      onPress={() => onPress(playlist.id)}
      onLongPress={onMore ? () => onMore(playlist.id) : undefined}
      onMore={onMore ? () => onMore(playlist.id) : undefined}
      style={onMore ? themedStyles.row : themedStyles.row}
    />
  );
});

// ---------------------------------------------------------------------------
// Cards and tiles

/**
 * "Liked Songs" card (Favorites board): silver heart cover, title, count, chevron.
 * `count` is display text; a plain number string ("1,204") renders through src/ui LikedSongsCard.
 * A custom `icon` or a worded count keeps the local layout (LikedSongsCard has neither slot).
 */
export const LikedCard = memo(function LikedCard({
  title = 'Liked Songs',
  count,
  onPress,
  icon,
  style,
}: {
  title?: string;
  count: string;
  onPress: () => void;
  icon?: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const themedStyles = useThemedStyles(styles);
  const numeric = parseCountText(count);
  if (!icon && numeric !== null) {
    return <LikedSongsCard title={title} count={numeric} onPress={onPress} style={[themedStyles.liked, style]} />;
  }
  return (
    <Touchable accessibilityLabel={count ? `${title}, ${count}` : title} onPress={onPress} style={[themedStyles.liked, themedStyles.likedRow, style]}>
      {icon ? <View style={themedStyles.likedTile}>{icon}</View> : <LikedCover size={metrics.likedTile} radius={radii.thumb} />}
      <View style={themedStyles.likedText}>
        <Txt variant="cardTitle" numberOfLines={1}>
          {title}
        </Txt>
        {count ? (
          <Txt variant="caption" numberOfLines={1}>
            {count}
          </Txt>
        ) : null}
      </View>
      <View style={themedStyles.chevron}>
        <Icon name="chevronRight" size={18} color={colors.iconTertiary} strokeWidth={1.6} />
      </View>
    </Touchable>
  );
});

/** Genre tile: representative album art under a palette tint (src/ui GenreTile). */
export const GenreTile = memo(function GenreTile({
  name,
  coverArt,
  width,
  onPress,
  index,
  tint,
}: {
  name: string;
  coverArt: string;
  width: number;
  onPress: (name: string) => void;
  /** Grid position; rotates the tint through the palette so neighbours never share a colour. */
  index?: number;
  tint?: string;
}) {
  const cover = useArt(coverArt, null, width);
  const color = tint ?? genreTints[index !== undefined ? index % genreTints.length : stableIndex(name.toLowerCase(), genreTints.length)];
  return (
    <UiGenreTile
      label={name}
      imageUri={cover.uri}
      imageCacheKey={cover.cacheKey}
      imageLocalUri={cover.localUri}
      tint={color}
      width={width}
      onPress={() => onPress(name)}
    />
  );
});

/** Recent-search row: circular avatar for artists, rounded square for everything else, trailing ×. */
export const RecentItem = memo(function RecentItem({
  id,
  title,
  subtitle,
  coverArt,
  round,
  onPress,
  onRemove,
}: {
  id: string;
  title: string;
  subtitle: string;
  coverArt?: string;
  round: boolean;
  onPress: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const themedStyles = useThemedStyles(styles);
  const cover = useArt(coverArt, null, THUMB);
  return (
    <ArtistRow
      name={title}
      subtitle={subtitle || undefined}
      imageUri={cover.uri}
      imageCacheKey={cover.cacheKey}
      imageLocalUri={cover.localUri}
      recyclingKey={`recent:${id}`}
      shape={round ? 'circle' : 'square'}
      size={THUMB}
      trailing="remove"
      onPress={() => onPress(id)}
      onRemove={() => onRemove(id)}
      style={themedStyles.artistRow}
    />
  );
});

const styles = StyleSheet.create({
  row: ROW_PAD,
  flexRow: { flex: 1, paddingLeft: M },
  // Playlist editing ends with a 40 pt × button (18 pt glyph, 2 pt stroke): its ink ends on the gutter.
  withTrailing: { flexDirection: 'row', alignItems: 'center', paddingRight: M - glyphPull('close', 'right', 40, 18, 2) },
  artistRow: { ...ROW_PAD, minHeight: metrics.songRowHeight.large },
  dimmed: { opacity: 0.45 },
  liked: { paddingHorizontal: M },
  chevron: { marginRight: -CHEVRON_PULL },
  // Same box as the src/ui LikedSongsCard chevron row (SC-9): a song row.
  likedRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.rowLead, minHeight: metrics.songRowHeight.large, paddingVertical: spacing.rowPadding },
  likedTile: {
    width: metrics.likedTile,
    height: metrics.likedTile,
    borderRadius: radii.sm + 1,
    backgroundColor: palette.orchid,
    alignItems: 'center',
    justifyContent: 'center',
  },
  likedText: { flex: 1, minWidth: 0, gap: spacing.textPair },
});
