// Shared header for pushed pages (Settings, Mixes, Browse, History, Bookmarks, Downloads; ui-spacing-r1 library-1 /
// settings-1). One metric set: `pageTop` below the safe area (or the Screen header slot), 52 pt minimum row, the
// back chevron's stroke on the left gutter, the 28 pt page title right after it, trailing actions ending on the right
// gutter, and `titleGap` before the first content.

import { memo } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { glyphPull } from '../glyphInset';
import { defaultStroke } from '../icons';
import { spacing } from '../tokens';
import { typography } from '../typography';
import { AppText, useLabelFit, useTitleLines } from './AppText';
import { IconButton } from './IconButton';

/** Back button box and glyph (44 pt target, 26 pt chevron). */
export const PAGE_BACK_BOX = 44;
export const PAGE_BACK_ICON = 26;
export const PAGE_HEADER_MIN_HEIGHT = 52;
/** Layout width the back button occupies after IconButton pulls its glyph onto the gutter. */
const BACK_WIDTH = PAGE_BACK_BOX - glyphPull('chevronLeft', 'left', PAGE_BACK_BOX, PAGE_BACK_ICON, defaultStroke(PAGE_BACK_ICON));
/** The page title's line box; the back button and trailing actions centre on it without making the row taller. */
const TITLE_LINE = typography.screenTitle.lineHeight;

export interface PageHeaderProps {
  /** 28 pt page title next to the back button. */
  title?: string;
  /** Compact centred title (row-title size) for pages whose hero carries the real title (album, artist, playlist). */
  compactTitle?: string;
  onBack?: () => void;
  backLabel?: string;
  /** Trailing actions; pass IconButtons with `alignGlyph="trailing"` on the last one so its glyph ends on the gutter. */
  right?: React.ReactNode;
  /** Add the safe-area top inset (default false: `Screen`'s `header` slot already does). */
  safeTop?: boolean;
  /** Space below the header (default `titleGap`; 0 when the page draws its own first gap). */
  bottomGap?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

function PageHeaderImpl({ title, compactTitle, onBack, backLabel = 'Back', right, safeTop = false, bottomGap = spacing.titleGap, style, testID }: PageHeaderProps) {
  const insets = useSafeAreaInsets();
  const titleFit = useLabelFit(title ?? '');
  const lines = useTitleLines();
  return (
    <View style={[styles.row, { paddingTop: (safeTop ? insets.top : 0) + spacing.pageTop, paddingBottom: bottomGap }, style]} testID={testID}>
      {onBack ? (
        <IconButton
          icon="chevronLeft"
          accessibilityLabel={backLabel}
          variant="plain"
          size={PAGE_BACK_BOX}
          iconSize={PAGE_BACK_ICON}
          alignGlyph="leading"
          onPress={onBack}
          style={title ? styles.backOnTitle : undefined}
        />
      ) : null}
      <View style={[styles.title, compactTitle !== undefined && styles.compact]}>
        {title ? (
          <AppText variant="screenTitle" accessibilityRole="header" {...titleFit}>
            {title}
          </AppText>
        ) : compactTitle ? (
          <AppText variant="rowTitle" accessibilityRole="header" align="center" numberOfLines={lines}>
            {compactTitle}
          </AppText>
        ) : null}
      </View>
      {right ? <View style={[styles.right, title ? styles.rightOnTitle : null]}>{right}</View> : compactTitle !== undefined && onBack ? <View style={styles.balance} /> : null}
    </View>
  );
}

export const PageHeader = memo(PageHeaderImpl);

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: PAGE_HEADER_MIN_HEIGHT,
    paddingHorizontal: spacing.margin,
    gap: spacing.xs,
  },
  // With a page title, its first line starts at `pageTop` exactly like the tab screens' titles (Search, Library, Queue):
  // the 44 pt back box overhangs the 34 pt line into the padding above and below instead of pushing it 5 pt down.
  backOnTitle: { marginVertical: -(PAGE_BACK_BOX - TITLE_LINE) / 2 },
  title: { flex: 1, minWidth: 0 },
  compact: { alignItems: 'center' },
  right: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  rightOnTitle: { height: TITLE_LINE },
  // Keeps a compact title centred on the screen when there is a back button but no trailing action.
  balance: { width: BACK_WIDTH },
});
