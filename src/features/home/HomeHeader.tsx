import { memo } from 'react';
import { StyleSheet, View } from 'react-native';

import { greetingName } from '@/features/chrome/initials';
import { AccountAvatar } from '@/features/chrome/AccountAvatar';
import { AppText, useTitleLines } from '@/ui/components/AppText';
import { IconButton } from '@/ui/components/IconButton';
import { Touchable } from '@/ui/components/Touchable';
import { metrics, spacing } from '@/ui/tokens';

interface Props {
  displayName: string;
  unseen: boolean;
  onAvatar(): void;
  onBell(): void;
}

/** "Hello, Abby" header: 46 pt avatar and glass bell on the screen gutters, greeting `rowLead` after the avatar. */
export const HomeHeader = memo(function HomeHeader({ displayName, unseen, onAvatar, onBell }: Props) {
  const lines = useTitleLines();
  return (
    <View style={styles.row}>
      <Touchable onPress={onAvatar} feedback="opacity" accessibilityLabel="Settings" hitSlop={4}>
        <AccountAvatar size={metrics.avatarHeader} />
      </Touchable>
      <View style={styles.greeting}>
        <AppText variant="caption">Hello, {greetingName(displayName)}</AppText>
        <AppText variant="screenTitle" numberOfLines={lines} accessibilityRole="header">Your music</AppText>
      </View>
      <IconButton
        icon="bell"
        iconSize={20}
        badge={unseen}
        onPress={onBell}
        accessibilityLabel={unseen ? 'Notifications, new activity' : 'Notifications'}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  // The first section adds its own `sectionGap` below this row (sections.ts SECTION_RHYTHM).
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.margin,
    paddingTop: spacing.pageTop,
  },
  greeting: { flex: 1, marginLeft: spacing.rowLead, marginRight: spacing.md, gap: spacing.textPair },
});
