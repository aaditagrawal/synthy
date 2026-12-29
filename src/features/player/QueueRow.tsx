import { useThemedStyles } from '@/ui/theme';
// One queue/Up Next row (board1 Up Next callout): 56 pt rounded thumb, title, artists, ⋯.

import { memo, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, type AccessibilityActionEvent, type AccessibilityActionInfo } from 'react-native';

import type { SongRow } from '@/db/repo/songs';
import { haptics } from '@/ui/haptics';
import { glyphPull } from '@/ui/glyphInset';
import { Icon } from '@/ui/icons';
import { spacing } from '@/ui/tokens';
import { typography } from '@/ui/typography';

import { toggleLike, useLikePending, useLiked } from '../actions/likes';
import { Cover } from './Cover';
import { FONTS, PLAYER_COLORS, UPNEXT } from './look';

const MORE_BOX = 44;
const MORE_ICON = 22;

export interface QueueRowProps {
  song: SongRow | undefined;
  /** A controller can know the queue order before the song is indexed on this phone. */
  fallbackTitle?: string;
  /** Queue occurrence index (passed back to callbacks). */
  index: number;
  recyclingKey: string;
  current?: boolean;
  /** Secondary line override (e.g. autoplay reason). */
  subtitle?: string;
  thumb?: number;
  onPress?: (index: number) => void;
  onMore?: (index: number) => void;
  /** Rendered before the ⋯ button (e.g. a drag handle). */
  trailing?: ReactNode;
  /** Queue screen: confirmed Like heart with a Saving state (the Up Next sheet keeps the board's row). */
  showLike?: boolean;
  /** Extra screen-reader actions on the row (e.g. Move up / Move down / Remove). */
  accessibilityActions?: readonly AccessibilityActionInfo[];
  onAccessibilityAction?: (e: AccessibilityActionEvent) => void;
  accessibilityHint?: string;
}

function QueueRowImpl({
  song,
  fallbackTitle,
  index,
  recyclingKey,
  current,
  subtitle,
  thumb = UPNEXT.thumb,
  onPress,
  onMore,
  trailing,
  showLike,
  accessibilityActions,
  onAccessibilityAction,
  accessibilityHint,
}: QueueRowProps) {
  const themedStyles = useThemedStyles(styles);
  const title = song?.title || fallbackTitle;
  const sub = subtitle ?? song?.displayArtist ?? song?.artist;
  return (
    <Pressable
      onPress={onPress ? () => onPress(index) : undefined}
      style={({ pressed }) => [themedStyles.row, { minHeight: thumb }, pressed && onPress ? themedStyles.pressed : null]}
      accessibilityRole="button"
      accessibilityLabel={title ? `${title}${sub ? `, ${sub}` : ''}${current ? ', now playing' : ''}` : 'Loading song'}
      accessibilityHint={accessibilityHint}
      accessibilityActions={accessibilityActions}
      onAccessibilityAction={onAccessibilityAction}
    >
      <Cover coverArtId={song?.coverArt} size={thumb} radius={UPNEXT.thumbRadius} recyclingKey={recyclingKey} priority="low" />
      <View style={themedStyles.text}>
        {title ? (
          <>
            <Text style={[themedStyles.title, current && themedStyles.titleCurrent]} numberOfLines={1}>
              {title}
            </Text>
            {sub ? (
              <Text style={themedStyles.subtitle} numberOfLines={1}>
                {sub}
              </Text>
            ) : null}
          </>
        ) : (
          <>
            <View style={[themedStyles.skeleton, { width: '58%' }]} />
            <View style={[themedStyles.skeleton, { width: '36%', marginTop: 8 }]} />
          </>
        )}
      </View>
      {showLike && song ? <QueueHeart songId={song.id} knownStarred={!!song.starredAt} title={song.title} /> : null}
      {trailing}
      {onMore ? (
        <Pressable
          onPress={() => onMore(index)}
          hitSlop={10}
          style={themedStyles.more}
          accessibilityRole="button"
          accessibilityLabel={title ? `More actions for ${title}` : 'More actions'}
        >
          <Icon name="more" size={MORE_ICON} color={PLAYER_COLORS.icon} />
        </Pressable>
      ) : null}
    </Pressable>
  );
}

export const QueueRow = memo(QueueRowImpl);

/** Heart that changes only after the server confirms; a failed write keeps the previous state. */
function QueueHeart({ songId, knownStarred, title }: { songId: string; knownStarred: boolean; title: string }) {
  const themedStyles = useThemedStyles(styles);
  const liked = useLiked('song', songId, knownStarred);
  const pending = useLikePending('song', songId);
  return (
    <Pressable
      onPress={() => {
        haptics.tap();
        void toggleLike('song', songId, knownStarred);
      }}
      disabled={pending}
      hitSlop={4}
      style={themedStyles.heart}
      accessibilityRole="button"
      accessibilityLabel={liked ? `Unlike ${title}` : `Like ${title}`}
      accessibilityState={{ selected: liked, busy: pending }}
      accessibilityHint={pending ? 'Saving' : undefined}
    >
      <View style={pending ? themedStyles.heartPending : undefined}>
        <Icon name="heart" size={18} color={liked ? PLAYER_COLORS.accent : PLAYER_COLORS.iconMuted} filled={liked} />
      </View>
      {pending ? <Text style={themedStyles.saving}>Saving…</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  pressed: { opacity: 0.7 },
  text: { flex: 1, marginLeft: UPNEXT.textGap, justifyContent: 'center' },
  title: { fontFamily: FONTS.medium, fontSize: UPNEXT.rowTitle, lineHeight: typography.rowTitleLarge.lineHeight, color: PLAYER_COLORS.text },
  titleCurrent: { color: PLAYER_COLORS.accent },
  subtitle: { fontFamily: FONTS.regular, fontSize: UPNEXT.rowSubtitle, lineHeight: typography.rowSubtitle.lineHeight, color: PLAYER_COLORS.textTertiary, marginTop: spacing.textPair },
  // The dots end on the row's right edge (the cover edge in Up Next, the gutter in Queue).
  more: { width: MORE_BOX, height: MORE_BOX, alignItems: 'center', justifyContent: 'center', marginRight: -glyphPull('more', 'right', MORE_BOX, MORE_ICON) },
  heart: { minWidth: 40, height: 44, alignItems: 'center', justifyContent: 'center' },
  heartPending: { opacity: 0.45 },
  saving: { fontFamily: FONTS.regular, fontSize: 9, color: PLAYER_COLORS.textTertiary, marginTop: 1 },
  skeleton: { height: 10, borderRadius: 5, backgroundColor: 'rgba(255,255,255,0.10)' },
});
