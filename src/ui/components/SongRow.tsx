import { useThemedStyles } from '@/ui/theme';
import { memo } from 'react';
import { StyleSheet, View, type AccessibilityActionEvent, type StyleProp, type ViewStyle } from 'react-native';

import { glyphPull } from '../glyphInset';
import { hitSlopFor } from '../hitSlop';
import { Icon } from '../icons';
import { colors, metrics, palette, radii, spacing } from '../tokens';
import { AppText, useTitleLines } from './AppText';
import { CoverArt } from './CoverArt';
import { DOWNLOAD_STATUS_LABELS, DownloadIndicator, type DownloadIndicatorStatus } from './DownloadIndicator';
import { Equalizer } from './Equalizer';
import { ExplicitBadge } from './ExplicitBadge';
import { Touchable } from './Touchable';

export type SongRowSize = 'compact' | 'regular' | 'large';

export interface SongRowProps {
  title: string;
  /** Artists line ("The Weeknd, Daft Punk"). */
  subtitle?: string;
  coverUri?: string | null;
  coverCacheKey?: string | null;
  coverLocalUri?: string | null;
  /** Item id; keeps recycled FlashList cells from flashing stale artwork. */
  recyclingKey?: string;
  explicit?: boolean;
  /** compact = Home playlist rows (46 pt art), regular = 52, large = Favorites / Up Next (55). */
  size?: SongRowSize;
  /** Leading element: artwork (default), track number, or nothing. */
  leading?: 'art' | 'index' | 'none';
  index?: number;
  /** Preformatted duration ("4:32"), shown when `trailing` is 'duration'. */
  duration?: string;
  trailing?: 'duration' | 'more' | 'remove' | 'none';
  /** The row is the current queue item; `playing` animates the equalizer only while audio is audible. */
  active?: boolean;
  playing?: boolean;
  liked?: boolean;
  download?: { status: DownloadIndicatorStatus; progress?: number } | null;
  /** Dimmed and not pressable (e.g. not available offline). */
  unavailable?: boolean;
  onPress?: () => void;
  onLongPress?: () => void;
  onMore?: () => void;
  onRemove?: () => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const THUMB: Record<SongRowSize, number> = metrics.songThumb;
const HEIGHT: Record<SongRowSize, number> = metrics.songRowHeight;
/** Trailing button box; the negative margin puts the visible glyph (not the box) on the right gutter. */
const TRAILING_BOX = 40;
const TRAILING_SLOP = hitSlopFor(TRAILING_BOX);
const MORE_PULL = glyphPull('more', 'right', TRAILING_BOX, 24);
const REMOVE_PULL = glyphPull('close', 'right', TRAILING_BOX, 17, 1.6);

function downloadLabel(download: SongRowProps['download']): string | null {
  const status = download?.status;
  if (!status || status === 'cancelled') return null;
  if (status === 'downloading') return `${DOWNLOAD_STATUS_LABELS.downloading} ${Math.round((download?.progress ?? 0) * 100)}%`;
  return DOWNLOAD_STATUS_LABELS[status];
}

/** Song list row (Home playlist, Favorites, Up Next, search results, album/playlist screens). */
function SongRowImpl({
  title,
  subtitle,
  coverUri,
  coverCacheKey,
  coverLocalUri,
  recyclingKey,
  explicit = false,
  size = 'large',
  leading = 'art',
  index,
  duration,
  trailing = 'more',
  active = false,
  playing = false,
  liked = false,
  download,
  unavailable = false,
  onPress,
  onLongPress,
  onMore,
  onRemove,
  style,
  testID,
}: SongRowProps) {
  const themedStyles = useThemedStyles(styles);
  const thumb = THUMB[size];
  const lines = useTitleLines();
  const a11y = [
    title,
    subtitle,
    explicit ? 'Explicit' : null,
    active ? (playing ? 'Now playing' : 'Current song') : null,
    liked ? 'Liked' : null,
    trailing === 'duration' ? duration : null,
    downloadLabel(download),
    unavailable ? 'Not available offline' : null,
  ]
    .filter(Boolean)
    .join(', ');
  // The trailing buttons stay focusable on their own; the same actions are also offered on the row itself so
  // screen-reader users can reach them without hunting for the small glyph.
  const actions = [
    trailing === 'more' && onMore ? { name: 'more', label: 'More options' } : null,
    trailing === 'remove' && onRemove ? { name: 'remove', label: 'Remove' } : null,
  ].filter((a): a is { name: string; label: string } => a !== null);
  const onAccessibilityAction = (e: AccessibilityActionEvent) => {
    if (e.nativeEvent.actionName === 'more') onMore?.();
    else if (e.nativeEvent.actionName === 'remove') onRemove?.();
  };
  return (
    <Touchable
      onPress={unavailable ? undefined : onPress}
      onLongPress={onLongPress}
      delayLongPress={350}
      accessibilityLabel={a11y}
      accessibilityHint={onLongPress ? 'Long press for more options' : undefined}
      accessibilityState={{ selected: active, disabled: unavailable }}
      accessibilityActions={actions.length ? actions : undefined}
      onAccessibilityAction={actions.length ? onAccessibilityAction : undefined}
      style={[themedStyles.row, { minHeight: HEIGHT[size] }, unavailable && themedStyles.unavailable, style]}
      testID={testID}
    >
      {leading === 'art' ? (
        <View>
          <CoverArt uri={coverUri} cacheKey={coverCacheKey} localUri={coverLocalUri} size={thumb} radius={radii.thumb} recyclingKey={recyclingKey} />
          {active ? (
            <View style={[themedStyles.activeScrim, { borderRadius: radii.thumb }]}>
              <Equalizer playing={playing} bars={4} height={Math.round(thumb * 0.36)} barWidth={2.5} gap={2} color="#FFFFFF" />
            </View>
          ) : null}
        </View>
      ) : leading === 'index' ? (
        <View style={themedStyles.indexBox}>
          {active ? (
            <Equalizer playing={playing} bars={3} height={14} barWidth={2.5} gap={2} />
          ) : (
            <AppText variant="rowMeta" align="right" numberOfLines={1} style={themedStyles.indexText}>
              {index ?? ''}
            </AppText>
          )}
        </View>
      ) : null}
      <View style={themedStyles.text}>
        <View style={themedStyles.titleLine}>
          <AppText variant="rowTitle" numberOfLines={lines} style={[themedStyles.title, active && themedStyles.activeTitle]}>
            {title}
          </AppText>
          {explicit ? <ExplicitBadge decorative /> : null}
        </View>
        {subtitle ? (
          <View style={themedStyles.subLine}>
            {liked ? <Icon name="heart" size={11} color={palette.pink} filled /> : null}
            <AppText variant="rowSubtitle" numberOfLines={lines} style={themedStyles.flexShrink}>
              {subtitle}
            </AppText>
          </View>
        ) : null}
      </View>
      {download?.status ? <DownloadIndicator status={download.status} progress={download.progress} decorative /> : null}
      {trailing === 'duration' ? (
        <AppText variant="rowMeta" style={themedStyles.duration} numberOfLines={1}>
          {duration ?? ''}
        </AppText>
      ) : trailing === 'more' ? (
        <Touchable onPress={onMore} hitSlop={TRAILING_SLOP} accessibilityLabel={`More options for ${title}`} style={[themedStyles.trailingBtn, themedStyles.morePull]}>
          <Icon name="more" size={24} color={colors.icon} />
        </Touchable>
      ) : trailing === 'remove' ? (
        <Touchable onPress={onRemove} hitSlop={TRAILING_SLOP} accessibilityLabel={`Remove ${title}`} style={[themedStyles.trailingBtn, themedStyles.removePull]}>
          <Icon name="close" size={17} color={colors.iconTertiary} strokeWidth={1.6} />
        </Touchable>
      ) : null}
    </Touchable>
  );
}

export const SongRow = memo(SongRowImpl);

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.rowLead, paddingVertical: spacing.rowPadding },
  unavailable: { opacity: 0.4 },
  activeScrim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center' },
  // Track numbers right-align (tabular figures) so 9 and 10 share an edge; the active equalizer stays centred.
  indexBox: { width: 28, alignItems: 'center', justifyContent: 'center' },
  indexText: { alignSelf: 'stretch' },
  text: { flex: 1, minWidth: 0, justifyContent: 'center', gap: spacing.textPair },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  title: { flexShrink: 1 },
  activeTitle: { color: palette.pink },
  subLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  flexShrink: { flexShrink: 1 },
  duration: { minWidth: 34, textAlign: 'right' },
  // The row gap already separates the text; the box overlaps it slightly so the glyph, not its padding, sets the gap.
  trailingBtn: { width: TRAILING_BOX, height: TRAILING_BOX, alignItems: 'center', justifyContent: 'center', marginLeft: -spacing.xs },
  morePull: { marginRight: -MORE_PULL },
  removePull: { marginRight: -REMOVE_PULL },
});
