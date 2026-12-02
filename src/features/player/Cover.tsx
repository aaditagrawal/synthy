// Cover image for player surfaces: downloaded artwork first, else the server cover at the
// size bucket ≥ 2.5× the display size, cached under a credential-free key.

import { Image, type ImageStyle } from 'expo-image';
import { memo } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { useCoverSource } from '@/features/chrome/Cover';
import { Icon } from '@/ui/icons';

export interface CoverProps {
  coverArtId: string | null | undefined;
  /** Display edge in pt. */
  size: number;
  radius?: number;
  style?: StyleProp<ImageStyle>;
  /** Pass the row id inside recycled lists. */
  recyclingKey?: string;
  priority?: 'low' | 'normal' | 'high';
}

function CoverImpl({ coverArtId, size, radius = 6, style, recyclingKey, priority = 'normal' }: CoverProps) {
  const art = useCoverSource(coverArtId, size);
  const box = { width: size, height: size, borderRadius: radius };
  if (!art.localUri && !art.uri) {
    return (
      <View style={[styles.empty, box, style as StyleProp<ViewStyle>]}>
        <Icon name="music" size={Math.max(14, size * 0.32)} color="rgba(255,255,255,0.35)" />
      </View>
    );
  }
  const source = { uri: art.localUri ?? art.uri ?? '', cacheKey: art.cacheKey ?? undefined };
  return (
    <Image
      source={source}
      style={[styles.image, box, style]}
      contentFit="cover"
      cachePolicy="memory-disk"
      recyclingKey={recyclingKey}
      priority={priority}
      transition={120}
      accessibilityIgnoresInvertColors
    />
  );
}

export const Cover = memo(CoverImpl);

const styles = StyleSheet.create({
  image: { backgroundColor: 'rgba(255,255,255,0.06)', overflow: 'hidden' },
  empty: { backgroundColor: 'rgba(255,255,255,0.08)', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
});
