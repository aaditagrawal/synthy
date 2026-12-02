import { memo } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { hitSlopFor } from '../hitSlop';
import { Icon, type IconName } from '../icons';
import { colors } from '../tokens';
import { AppText, useTitleLines } from './AppText';
import { Touchable } from './Touchable';

export interface SectionHeaderProps {
  title: string;
  /** Trailing action label (default "See all" when `onAction` is set). */
  actionLabel?: string;
  onAction?: () => void;
  /** Optional icon after the action label (e.g. 'filter' for "Recently added"). */
  actionIcon?: IconName;
  /** Spoken label for the action (default "See all {title}", or "{label}, change" with an icon). */
  actionAccessibilityLabel?: string;
  /** Custom trailing element instead of the text action. */
  right?: React.ReactNode;
  /** 'screen' = 16 pt title + 13.5 pt action (Home, Search); 'sheet' = white title + 12 pt action (Up Next). */
  size?: 'screen' | 'sheet';
  style?: StyleProp<ViewStyle>;
}

/** Section title with a trailing "See all" (or sort) action. */
function SectionHeaderImpl({ title, actionLabel, onAction, actionIcon, actionAccessibilityLabel, right, size = 'screen', style }: SectionHeaderProps) {
  const label = actionLabel ?? (onAction ? 'See all' : undefined);
  const lines = useTitleLines();
  return (
    <View style={[styles.row, style]}>
      <AppText variant={size === 'sheet' ? 'sheetTitle' : 'sectionTitle'} accessibilityRole="header" numberOfLines={lines} style={styles.title}>
        {title}
      </AppText>
      {right ??
        (label ? (
          <Touchable
            onPress={onAction}
            disabled={!onAction}
            hitSlop={hitSlopFor(64, 24)}
            accessibilityLabel={actionAccessibilityLabel ?? (actionIcon ? `${label}, change` : `${label} ${title}`)}
            style={styles.action}
          >
            <AppText variant={size === 'sheet' ? 'seeAllSmall' : 'seeAll'} numberOfLines={1}>
              {label}
            </AppText>
            {actionIcon ? <Icon name={actionIcon} size={15} color={colors.iconSecondary} strokeWidth={1.6} /> : null}
          </Touchable>
        ) : null)}
    </View>
  );
}

export const SectionHeader = memo(SectionHeaderImpl);

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 24, gap: 12 },
  title: { flexShrink: 1 },
  action: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 24 },
});
