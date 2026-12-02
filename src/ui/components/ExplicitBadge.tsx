import { memo } from 'react';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { colors, metrics } from '../tokens';
import { fonts } from '../typography';

export interface ExplicitBadgeProps {
  /** 'muted' = gray square in lists (Favorites); 'light' = white square (live activity / mini player). */
  tone?: 'muted' | 'light';
  size?: number;
  /** Hidden from screen readers when the parent already says "Explicit" (rows, mini player). */
  decorative?: boolean;
}

/** The "E" explicit-content badge. */
function ExplicitBadgeImpl({ tone = 'muted', size: baseSize = metrics.explicitBadge, decorative = false }: ExplicitBadgeProps) {
  // The glyph opts out of font scaling, so the badge itself follows the text size (up to 2x) to stay legible.
  const size = Math.round(baseSize * Math.min(2, Math.max(1, useWindowDimensions().fontScale)));
  return (
    <View
      accessible={!decorative}
      accessibilityRole={decorative ? undefined : 'image'}
      accessibilityLabel={decorative ? undefined : 'Explicit'}
      importantForAccessibility={decorative ? 'no-hide-descendants' : 'auto'}
      accessibilityElementsHidden={decorative}
      style={[styles.box, { width: size, height: size, borderRadius: Math.round(size * 0.22) }, tone === 'light' ? styles.light : styles.muted]}
    >
      <Text allowFontScaling={false} style={[styles.glyph, { fontSize: Math.round(size * 0.68 * 2) / 2, lineHeight: size }]}>
        E
      </Text>
    </View>
  );
}

export const ExplicitBadge = memo(ExplicitBadgeImpl);

const styles = StyleSheet.create({
  box: { alignItems: 'center', justifyContent: 'center' },
  muted: { backgroundColor: colors.explicitBg },
  light: { backgroundColor: '#FFFFFF' },
  glyph: { fontFamily: fonts.bold, color: colors.explicitFg, textAlign: 'center', includeFontPadding: false },
});
