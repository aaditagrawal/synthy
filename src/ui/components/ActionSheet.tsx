// Synthy action menu: a solid Sheet with an optional item header (artwork, title + E badge, subtitle) and a list of
// icon + label rows. Destructive rows are red; `selected` rows (sort options, current choice) show a pink check.
// Pressing a row closes the sheet and runs its action, unless the row asks to keep the sheet open (toggles).

import { memo } from 'react';
import { StyleSheet, View } from 'react-native';

import { glyphInk } from '../glyphInset';
import { Icon, type IconName } from '../icons';
import { colors, palette, spacing } from '../tokens';
import { AppText, useTitleLines } from './AppText';
import { CoverArt } from './CoverArt';
import { Divider } from './Divider';
import { ExplicitBadge } from './ExplicitBadge';
import { Sheet } from './Sheet';
import { Touchable } from './Touchable';

export interface ActionSheetItem {
  key: string;
  label: string;
  icon?: IconName;
  /** Secondary line under the label ("Saved offline · 8.4 MB"). */
  detail?: string;
  destructive?: boolean;
  disabled?: boolean;
  /** Current choice: pink label + check mark. */
  selected?: boolean;
  /** Keep the sheet open after the press (toggles that update in place). */
  keepOpen?: boolean;
  onPress: () => void;
}

export interface ActionSheetHeader {
  title: string;
  subtitle?: string;
  coverUri?: string | null;
  coverCacheKey?: string | null;
  coverLocalUri?: string | null;
  /** Circular artwork (artists). */
  round?: boolean;
  explicit?: boolean;
}

export interface ActionSheetProps {
  visible: boolean;
  onClose: () => void;
  actions: readonly ActionSheetItem[];
  /** Item summary at the top (song / album / artist / playlist). */
  header?: ActionSheetHeader;
  /** Plain title instead of an item header ("Sort by"). */
  title?: string;
  /** Adds a final "Cancel" row. */
  cancelLabel?: string;
  onDismissed?: () => void;
  presentation?: 'modal' | 'inline';
  testID?: string;
}

const ROW_HEIGHT = 52;
/** The selected-row check's ink ends on the right gutter (lucide check spans x 4..20 of 24). */
const CHECK_PULL = glyphInk('check', 'right', 18, 2);
const HEADER_ART = 52;

interface RowProps {
  item: ActionSheetItem;
  onClose: () => void;
}

const ActionRow = memo(function ActionRow({ item, onClose }: RowProps) {
  const tint = item.destructive ? colors.danger : item.selected ? palette.pink : colors.text;
  const iconTint = item.destructive ? colors.danger : item.selected ? palette.pink : colors.iconSecondary;
  const lines = useTitleLines();
  const press = () => {
    if (!item.keepOpen) onClose();
    item.onPress();
  };
  return (
    <Touchable
      onPress={press}
      disabled={item.disabled}
      haptic="selection"
      accessibilityLabel={item.label}
      accessibilityHint={item.detail}
      accessibilityState={{ disabled: !!item.disabled, selected: !!item.selected }}
      style={styles.row}
      testID={`action-${item.key}`}
    >
      {item.icon ? (
        <View style={styles.iconBox}>
          <Icon name={item.icon} size={22} color={iconTint} strokeWidth={1.7} />
        </View>
      ) : null}
      <View style={styles.rowText}>
        <AppText variant="rowTitleLarge" color={tint} numberOfLines={lines}>
          {item.label}
        </AppText>
        {item.detail ? (
          <AppText variant="captionSmall" numberOfLines={lines}>
            {item.detail}
          </AppText>
        ) : null}
      </View>
      {item.selected ? (
        <View style={styles.check}>
          <Icon name="check" size={18} color={palette.pink} strokeWidth={2} />
        </View>
      ) : null}
    </Touchable>
  );
});

const HeaderBlock = memo(function HeaderBlock({ header }: { header: ActionSheetHeader }) {
  const lines = useTitleLines();
  return (
    <View
      style={styles.header}
      accessible
      accessibilityRole="header"
      accessibilityLabel={[header.title, header.explicit ? 'Explicit' : null, header.subtitle].filter(Boolean).join(', ')}
    >
      <CoverArt
        uri={header.coverUri}
        cacheKey={header.coverCacheKey}
        localUri={header.coverLocalUri}
        size={HEADER_ART}
        round={header.round}
        fallbackIcon={header.round ? 'artist' : 'music'}
      />
      <View style={styles.headerText}>
        <View style={styles.titleLine}>
          <AppText variant="cardTitle" numberOfLines={lines} style={styles.shrink}>
            {header.title}
          </AppText>
          {header.explicit ? <ExplicitBadge decorative /> : null}
        </View>
        {header.subtitle ? (
          <AppText variant="rowSubtitle" numberOfLines={lines}>
            {header.subtitle}
          </AppText>
        ) : null}
      </View>
    </View>
  );
});

function ActionSheetImpl({ visible, onClose, actions, header, title, cancelLabel, onDismissed, presentation, testID }: ActionSheetProps) {
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      onDismissed={onDismissed}
      title={header ? undefined : title}
      header={header ? <HeaderBlock header={header} /> : undefined}
      variant="solid"
      scrollable={actions.length > 8}
      presentation={presentation}
      accessibilityLabel={header?.title ?? title ?? 'Actions'}
      testID={testID}
    >
      {header ? <Divider style={styles.divider} /> : null}
      <View style={styles.list}>
        {actions.map((item) => (
          <ActionRow key={item.key} item={item} onClose={onClose} />
        ))}
        {cancelLabel ? (
          <Touchable onPress={onClose} accessibilityLabel={cancelLabel} style={[styles.row, styles.cancel]}>
            <AppText variant="button" color={colors.textSecondary}>
              {cancelLabel}
            </AppText>
          </Touchable>
        ) : null}
      </View>
    </Sheet>
  );
}

export const ActionSheet = memo(ActionSheetImpl);

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.rowLead, paddingHorizontal: spacing.lg, paddingTop: spacing.xs, paddingBottom: spacing.md },
  headerText: { flex: 1, minWidth: 0, gap: spacing.textPair },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  shrink: { flexShrink: 1 },
  divider: { marginHorizontal: spacing.lg },
  list: { paddingTop: spacing.xs },
  row: { minHeight: ROW_HEIGHT, flexDirection: 'row', alignItems: 'center', gap: spacing.rowLead, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  iconBox: { width: 24, alignItems: 'center' },
  rowText: { flex: 1, minWidth: 0, gap: spacing.textPair },
  cancel: { justifyContent: 'center' },
  check: { marginRight: -CHECK_PULL },
});
