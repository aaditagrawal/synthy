import { LinearGradient } from 'expo-linear-gradient';
import { memo } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { withAlpha } from '../color';
import { genreTints, metrics, radii, stableIndex } from '../tokens';
import { AppText, useLabelFit } from './AppText';
import { CoverArt } from './CoverArt';
import { Touchable } from './Touchable';

export interface GenreTileProps {
  label: string;
  /** Representative album artwork for the genre (real library art; no stock photos). */
  imageUri?: string | null;
  imageCacheKey?: string | null;
  imageLocalUri?: string | null;
  /** Hex tint; defaults to a stable pick from the Synthy tints by label. */
  tint?: string;
  width?: number;
  height?: number;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
}

/** "Browse all" genre tile: artwork tinted with a color wash and a bold label (2 per row, gutter 20). */
function GenreTileImpl({ label, imageUri, imageCacheKey, imageLocalUri, tint, width, height = metrics.genreTile.height, onPress, style }: GenreTileProps) {
  const color = tint ?? genreTints[stableIndex(label.toLowerCase(), genreTints.length)];
  const fit = useLabelFit(label);
  return (
    <Touchable feedback="scale" onPress={onPress} accessibilityLabel={`${label} genre`} style={[styles.tile, { minHeight: height }, width !== undefined ? { width } : styles.flex, style]}>
      <View style={[StyleSheet.absoluteFill, { backgroundColor: color }]} />
      {imageUri || imageLocalUri ? (
        <CoverArt uri={imageUri} cacheKey={imageCacheKey} localUri={imageLocalUri} size={52} radius={8} style={styles.art} />
      ) : null}
      <LinearGradient
        colors={[withAlpha(color, 1), withAlpha(color, 0.88), withAlpha(color, 0.1)]}
        locations={[0, 0.48, 1]}
        start={{ x: 0, y: 0.5 }}
        end={{ x: 1, y: 0.5 }}
        style={StyleSheet.absoluteFill}
      />
      <AppText variant="tileLabel" {...fit} style={styles.label}>
        {label}
      </AppText>
    </Touchable>
  );
}

export const GenreTile = memo(GenreTileImpl);

const styles = StyleSheet.create({
  tile: { borderRadius: radii.tile, overflow: 'hidden', justifyContent: 'center' },
  flex: { flex: 1 },
  art: { position: 'absolute', right: 10, top: 14, opacity: 0.72, transform: [{ rotate: '8deg' }] },
  label: { marginLeft: 14, marginRight: 52, marginVertical: 12 },
});
