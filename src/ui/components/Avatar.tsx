import { useThemeGradients } from '@/ui/theme';
import { LinearGradient } from 'expo-linear-gradient';
import { memo } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { initialsFor } from '../text';
import { metrics } from '../tokens';
import { AppText } from './AppText';
import { CoverArt } from './CoverArt';
import { Touchable } from './Touchable';

export interface AvatarProps {
  /** Display name or username; used for initials and the accessibility label. */
  name: string;
  uri?: string | null;
  cacheKey?: string | null;
  size?: number;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
}

/** Circular user avatar: image when available, otherwise initials on the brand gradient. */
function AvatarImpl({ name, uri, cacheKey, size = metrics.avatarHeader, onPress, style }: AvatarProps) {
  const gradients = useThemeGradients();
  const g = gradients.avatar;
  const content = uri ? (
    <CoverArt uri={uri} cacheKey={cacheKey} size={size} round fallbackIcon="user" />
  ) : (
    <LinearGradient colors={g.colors} start={g.start} end={g.end} style={[styles.circle, { width: size, height: size, borderRadius: size / 2 }]}>
      <AppText variant="initials" style={{ fontSize: Math.round(size * 0.36), lineHeight: Math.round(size * 0.44) }} maxFontSizeMultiplier={1}>
        {initialsFor(name)}
      </AppText>
    </LinearGradient>
  );
  if (onPress) {
    return (
      <Touchable onPress={onPress} accessibilityLabel={`${name}, profile`} style={style}>
        {content}
      </Touchable>
    );
  }
  return (
    <View style={style} accessible accessibilityRole="image" accessibilityLabel={name}>
      {content}
    </View>
  );
}

export const Avatar = memo(AvatarImpl);

const styles = StyleSheet.create({
  circle: { alignItems: 'center', justifyContent: 'center' },
});
