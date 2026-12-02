import { memo } from 'react';
import { StyleSheet, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';

import { charsThatFit } from '../textScale';
import { spacing } from '../tokens';
import { typography } from '../typography';
import { AppText, useLabelFit, useTitleLines } from './AppText';

export interface CardCaptionProps {
  title: string;
  subtitle?: string;
  /** Caption width (the card width), so long words shrink just enough instead of breaking at large text. */
  width?: number;
  /** Centred under round artwork (artists). */
  centered?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * Title + subtitle under card artwork. AlbumCard, SquareCard and SkeletonCard share it so every rail has the same
 * caption; `cardCaptionHeight()` reserves exactly this block (captionTop is applied by the card).
 */
function CardCaptionImpl({ title, subtitle, width, centered = false, style }: CardCaptionProps) {
  const lines = useTitleLines();
  const { fontScale } = useWindowDimensions();
  const fit = useLabelFit(title, 1, 2, width ? charsThatFit(width, typography.rowTitle.fontSize, fontScale) : undefined);
  // Android ignores minimumFontScale and shrinks a wrapping phrase until all of it fits (a soundtrack title ends up
  // half the size of its subtitle). Apply the bounded scale as a font size instead and let the rest ellipsize.
  const shrink = fit.adjustsFontSizeToFit && fit.numberOfLines > 1 ? (fit.minimumFontScale ?? 1) : null;
  const titleProps = shrink !== null ? { numberOfLines: fit.numberOfLines } : fit;
  const titleStyle =
    shrink !== null ? { fontSize: typography.rowTitle.fontSize * shrink, lineHeight: Math.round(typography.rowTitle.lineHeight * shrink) } : undefined;
  const align = centered ? 'center' : undefined;
  return (
    <View style={[styles.caption, style]}>
      <AppText variant="rowTitle" {...titleProps} align={align} style={titleStyle}>
        {title}
      </AppText>
      {subtitle ? (
        <AppText variant="rowSubtitle" numberOfLines={lines} align={align}>
          {subtitle}
        </AppText>
      ) : null}
    </View>
  );
}

export const CardCaption = memo(CardCaptionImpl);

const styles = StyleSheet.create({
  caption: { gap: spacing.textPair },
});
