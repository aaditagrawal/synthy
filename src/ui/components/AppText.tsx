import { memo } from 'react';
import { Platform, StyleSheet, Text, useWindowDimensions, type TextProps, type TextStyle } from 'react-native';

import { labelFit, linesForScale, type LabelFit } from '../textScale';
import { typography, type TypographyRole } from '../typography';
import { useColorTheme } from '../theme';
import { themeColor, themedValues } from '../themeModel';

export interface AppTextProps extends TextProps {
  variant?: TypographyRole;
  color?: string;
  align?: TextStyle['textAlign'];
}

/**
 * Text with a Synthy typography role. Font scaling follows the OS setting with no ceiling (parity-r1 W25); callers
 * that truncate should use `useTitleLines()` so long names wrap at large sizes instead of being cut off.
 */
function AppTextImpl({ variant = 'body', color, align, style, ...rest }: AppTextProps) {
  const theme = useColorTheme();
  const roles = themedValues(typography, theme);
  const textStyle = style && typeof style === 'object' ? themedValues(style, theme) : style;
  return (
    <Text
      {...rest}
      style={[roles[variant], styles.base, color !== undefined && { color: themeColor(color, theme) }, align !== undefined && { textAlign: align }, textStyle]}
    />
  );
}

export const AppText = memo(AppTextImpl);

/** Lines a normally single-line title may use at the current font scale (`base` normally, `large` at >= 130 %). */
export function useTitleLines(base = 1, large = 2): number {
  return linesForScale(useWindowDimensions().fontScale, base, large);
}

/** Line/shrink props for a label in a narrow box (`labelFit`): long single words shrink instead of breaking. */
export function useLabelFit(text: string, base = 1, large = 2, fitChars?: number): LabelFit {
  return labelFit(text, useWindowDimensions().fontScale, base, large, fitChars);
}

const styles = StyleSheet.create({
  // DMSans carries its own vertical metrics; Android's extra font padding would misalign rows.
  base: Platform.select({ android: { includeFontPadding: false }, default: {} }),
});
