import { memo } from 'react';
import { StyleSheet, View, type AccessibilityActionEvent, type StyleProp, type ViewStyle } from 'react-native';

import { glyphPull } from '../glyphInset';
import { hitSlopFor } from '../hitSlop';
import { Icon } from '../icons';
import { colors, metrics, spacing } from '../tokens';
import { AppText, useTitleLines } from './AppText';
import { CoverArt } from './CoverArt';
import { Touchable } from './Touchable';

export interface ArtistRowProps {
  name: string;
  /** "Artists", "12 albums", "Song · The Weeknd" ... */
  subtitle?: string;
  imageUri?: string | null;
  imageCacheKey?: string | null;
  imageLocalUri?: string | null;
  recyclingKey?: string;
  /** Circular avatar (artists, default) or rounded square (albums/songs in mixed search results). */
  shape?: 'circle' | 'square';
  size?: number;
  trailing?: 'chevron' | 'remove' | 'more' | 'none';
  onPress?: () => void;
  onLongPress?: () => void;
  onRemove?: () => void;
  onMore?: () => void;
  style?: StyleProp<ViewStyle>;
}

/** Trailing button box; the negative margin puts the visible glyph (not the box) on the right gutter, like SongRow. */
const TRAILING_BOX = 40;
const TRAILING_SLOP = hitSlopFor(TRAILING_BOX);
const MORE_PULL = glyphPull('more', 'right', TRAILING_BOX, 24);
const REMOVE_PULL = glyphPull('close', 'right', TRAILING_BOX, 17, 1.6);
const CHEVRON_PULL = glyphPull('chevronRight', 'right', 18, 18, 1.6);

/** Row with a circular artist avatar (Search "Recent searches", artist lists). */
function ArtistRowImpl({
  name,
  subtitle,
  imageUri,
  imageCacheKey,
  imageLocalUri,
  recyclingKey,
  shape = 'circle',
  size = metrics.songThumb.large,
  trailing = 'none',
  onPress,
  onLongPress,
  onRemove,
  onMore,
  style,
}: ArtistRowProps) {
  const lines = useTitleLines();
  const actions = [
    trailing === 'remove' && onRemove ? { name: 'remove', label: 'Remove from recent searches' } : null,
    trailing === 'more' && onMore ? { name: 'more', label: 'More options' } : null,
  ].filter((a): a is { name: string; label: string } => a !== null);
  const onAccessibilityAction = (e: AccessibilityActionEvent) => {
    if (e.nativeEvent.actionName === 'remove') onRemove?.();
    else if (e.nativeEvent.actionName === 'more') onMore?.();
  };
  return (
    <Touchable
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={350}
      accessibilityLabel={subtitle ? `${name}, ${subtitle}` : name}
      accessibilityActions={actions.length ? actions : undefined}
      onAccessibilityAction={actions.length ? onAccessibilityAction : undefined}
      style={[styles.row, { minHeight: Math.max(metrics.songRowHeight.large, size + spacing.rowPadding * 2) }, style]}
    >
      <CoverArt
        uri={imageUri}
        cacheKey={imageCacheKey}
        localUri={imageLocalUri}
        size={size}
        round={shape === 'circle'}
        recyclingKey={recyclingKey}
        fallbackIcon={shape === 'circle' ? 'artist' : 'music'}
      />
      <View style={styles.text}>
        <AppText variant="rowTitle" numberOfLines={lines}>
          {name}
        </AppText>
        {subtitle ? (
          <AppText variant="rowSubtitle" numberOfLines={lines}>
            {subtitle}
          </AppText>
        ) : null}
      </View>
      {trailing === 'chevron' ? <View style={styles.chevron}>
          <Icon name="chevronRight" size={18} color={colors.iconTertiary} strokeWidth={1.6} />
        </View> : null}
      {trailing === 'remove' ? (
        <Touchable onPress={onRemove} hitSlop={TRAILING_SLOP} accessibilityLabel={`Remove ${name} from recent searches`} style={[styles.btn, styles.removePull]}>
          <Icon name="close" size={17} color={colors.iconTertiary} strokeWidth={1.6} />
        </Touchable>
      ) : null}
      {trailing === 'more' ? (
        <Touchable onPress={onMore} hitSlop={TRAILING_SLOP} accessibilityLabel={`More options for ${name}`} style={[styles.btn, styles.morePull]}>
          <Icon name="more" size={24} color={colors.icon} />
        </Touchable>
      ) : null}
    </Touchable>
  );
}

export const ArtistRow = memo(ArtistRowImpl);

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.rowLead, paddingVertical: spacing.rowPadding },
  text: { flex: 1, minWidth: 0, gap: spacing.textPair },
  chevron: { marginRight: -CHEVRON_PULL },
  btn: { width: TRAILING_BOX, height: TRAILING_BOX, alignItems: 'center', justifyContent: 'center', marginLeft: -spacing.xs },
  morePull: { marginRight: -MORE_PULL },
  removePull: { marginRight: -REMOVE_PULL },
});
