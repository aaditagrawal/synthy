import { Image } from 'expo-image';
import { memo } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { Icon, type IconName } from '../icons';
import { colors, motion, radii } from '../tokens';

export interface CoverArtProps {
  /** Remote artwork URL (credentialed; build it at render time, never persist it). */
  uri?: string | null;
  /** Stable cache key without credentials (`coverCacheKey`). Required with `uri` so the cache survives token changes. */
  cacheKey?: string | null;
  /** Downloaded artwork file (preferred when present, works offline). */
  localUri?: string | null;
  /** Square size in pt; use `width`/`height` for non-square cards. */
  size?: number;
  width?: number;
  height?: number;
  radius?: number;
  /** Pass the item id in lists so recycled cells never flash the previous image. */
  recyclingKey?: string | null;
  /** Glyph shown on the placeholder when there is no artwork. */
  fallbackIcon?: IconName;
  round?: boolean;
  priority?: 'low' | 'normal' | 'high';
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}

/** expo-image wrapper with the Synthy placeholder surface, 150 ms fade and memory-disk caching. */
function CoverArtImpl({
  uri,
  cacheKey,
  localUri,
  size = 48,
  width,
  height,
  radius = radii.thumb,
  recyclingKey,
  fallbackIcon = 'music',
  round = false,
  priority = 'normal',
  style,
  accessibilityLabel,
}: CoverArtProps) {
  const w = width ?? size;
  const h = height ?? size;
  const borderRadius = round ? Math.max(w, h) / 2 : radius;
  const source = localUri ? { uri: localUri, cacheKey: cacheKey ?? undefined } : uri ? { uri, cacheKey: cacheKey ?? undefined } : null;
  return (
    <View
      style={[styles.box, { width: w, height: h, borderRadius }, style]}
      accessible={!!accessibilityLabel}
      accessibilityRole={accessibilityLabel ? 'image' : undefined}
      accessibilityLabel={accessibilityLabel}
    >
      {source ? (
        <Image
          source={source}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          transition={motion.imageTransitionMs}
          cachePolicy="memory-disk"
          recyclingKey={recyclingKey ?? cacheKey ?? undefined}
          priority={priority}
          accessible={false}
        />
      ) : (
        <View style={styles.fallback}>
          <Icon name={fallbackIcon} size={Math.max(14, Math.round(Math.min(w, h) * 0.34))} color={colors.textDisabled} />
        </View>
      )}
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius, borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.10)' }]} />
    </View>
  );
}

export const CoverArt = memo(CoverArtImpl);

const styles = StyleSheet.create({
  box: { overflow: 'hidden', backgroundColor: colors.surface },
  fallback: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
});
