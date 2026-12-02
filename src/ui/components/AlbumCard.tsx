import { memo } from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import { metrics, radii, spacing } from '../tokens';
import { CardCaption } from './CardCaption';
import { CoverArt } from './CoverArt';
import { Touchable } from './Touchable';

export interface AlbumCardProps {
  title: string;
  subtitle?: string;
  coverUri?: string | null;
  coverCacheKey?: string | null;
  coverLocalUri?: string | null;
  recyclingKey?: string;
  /** Default 144 x 187 (Trending now / Recently played). */
  width?: number;
  height?: number;
  /** Show title + subtitle under the art (the Home boards show art only). */
  showCaption?: boolean;
  onPress?: () => void;
  onLongPress?: () => void;
  style?: StyleProp<ViewStyle>;
}

/** Tall artwork card from the Home "Trending now" / "Recently played" rows. */
function AlbumCardImpl({
  title,
  subtitle,
  coverUri,
  coverCacheKey,
  coverLocalUri,
  recyclingKey,
  width = metrics.albumCard.width,
  height = metrics.albumCard.height,
  showCaption = true,
  onPress,
  onLongPress,
  style,
}: AlbumCardProps) {
  return (
    <Touchable
      feedback="scale"
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={350}
      accessibilityLabel={subtitle ? `${title}, ${subtitle}` : title}
      style={[{ width }, style]}
    >
      <CoverArt uri={coverUri} cacheKey={coverCacheKey} localUri={coverLocalUri} width={width} height={height} radius={radii.card} recyclingKey={recyclingKey} fallbackIcon="album" />
      {showCaption ? (
        <CardCaption title={title} subtitle={subtitle} width={width} style={styles.caption} />
      ) : null}
    </Touchable>
  );
}

export const AlbumCard = memo(AlbumCardImpl);

const styles = StyleSheet.create({
  caption: { marginTop: spacing.captionTop },
});
