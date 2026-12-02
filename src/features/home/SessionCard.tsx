/**
 * "Recent sessions" card (parity W21): an earlier queue the player kept, with its name, size and age. The board
 * has no such shelf, so it borrows the Mixes card language (gradient tile, round play bubble) at row height.
 * Nothing resumes until the card is tapped.
 */
import { memo } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { formatCount, formatRelative } from '@/lib/format';
import type { QueueSession } from '@/player';
import { AppText, useTitleLines } from '@/ui/components/AppText';
import { GradientView } from '@/ui/gradients';
import { Touchable } from '@/ui/components/Touchable';
import { Icon } from '@/ui/icons';
import { colors, radii, spacing } from '@/ui/tokens';

// 260 pt fits "100 songs · 12 min ago" beside the tile and play bubble at the default text size.
export const SESSION_CARD = { width: 260, minHeight: 64, tile: 44 } as const;

interface Props {
  session: QueueSession;
  busy: boolean;
  onPress(id: string): void;
}

export function sessionSubtitle(session: Pick<QueueSession, 'songCount' | 'savedAt'>, now = Date.now()): string {
  const age = formatRelative(session.savedAt, now);
  const count = formatCount(session.songCount, 'song');
  return age ? `${count} · ${age}` : count;
}

export const SessionCard = memo(function SessionCard({ session, busy, onPress }: Props) {
  const lines = useTitleLines();
  const subtitle = sessionSubtitle(session);
  return (
    <Touchable
      feedback="scale"
      onPress={() => onPress(session.id)}
      disabled={busy}
      accessibilityRole="button"
      accessibilityLabel={`Resume ${session.title}`}
      accessibilityHint={`${subtitle}. Replaces the current queue and starts playing.`}
      accessibilityState={{ busy }}
      style={styles.card}
    >
      <GradientView name="avatar" style={styles.tile}>
        <Icon name="history" size={20} color={colors.text} />
      </GradientView>
      <View style={styles.text}>
        <AppText variant="tileLabel" numberOfLines={lines}>
          {session.title}
        </AppText>
        <AppText variant="captionSmall" numberOfLines={lines}>
          {subtitle}
        </AppText>
      </View>
      <View style={styles.play}>
        {busy ? <ActivityIndicator size="small" color={colors.text} /> : <Icon name="play" size={14} color={colors.text} filled />}
      </View>
    </Touchable>
  );
});

const styles = StyleSheet.create({
  card: {
    width: SESSION_CARD.width,
    minHeight: SESSION_CARD.minHeight,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + spacing.xxs,
    borderRadius: radii.card,
    backgroundColor: colors.fillSubtle,
  },
  tile: {
    width: SESSION_CARD.tile,
    height: SESSION_CARD.tile,
    borderRadius: radii.thumb,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  text: { flex: 1, gap: spacing.textPair },
  play: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.fillButton,
  },
});
