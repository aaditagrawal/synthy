import { memo } from 'react';
import { StyleSheet, View } from 'react-native';

import { Cover } from '@/features/chrome/Cover';
import { AppText } from '@/ui/components/AppText';
import { Touchable } from '@/ui/components/Touchable';
import { Icon, type IconName } from '@/ui/icons';
import { colors, metrics, radii, spacing } from '@/ui/tokens';
import { typography } from '@/ui/typography';

import { relativeTime, type ActivityItem } from './activity';

interface Props {
  item: ActivityItem;
  now: number;
  onPress?(item: ActivityItem): void;
}

interface RowCopy {
  icon: IconName;
  title: string;
  body: string;
  coverArt?: string;
  tone?: 'error';
}

function copyFor(item: ActivityItem): RowCopy {
  switch (item.kind) {
    case 'nowPlaying':
      return {
        icon: 'speaker',
        title: item.paused ? `Paused on ${item.device}` : `Playing on ${item.device}`,
        body: item.artist ? `${item.title} · ${item.artist}` : item.title,
        coverArt: item.coverArt,
      };
    case 'scanning':
      return {
        icon: 'refresh',
        title: 'Your server is scanning the library',
        body: item.count > 0 ? `${item.count.toLocaleString('en-US')} files scanned so far` : 'New music will appear when it finishes.',
      };
    case 'scanned':
      return {
        icon: 'check',
        title: 'Library scan finished',
        body: `${item.count.toLocaleString('en-US')} files on the server`,
      };
    case 'scanError':
      return { icon: 'alert', title: 'Library scan reported a problem', body: item.message, tone: 'error' };
    case 'newAlbums': {
      const first = item.albums[0];
      const more = item.albums.length - 1;
      return {
        icon: 'album',
        title: item.albums.length === 1 ? 'New album on your server' : `${item.albums.length} new albums on your server`,
        body: more > 0 ? `${first.name} and ${more} more` : first.artist ? `${first.name} · ${first.artist}` : first.name,
        coverArt: first.coverArt,
      };
    }
    case 'downloadsSaved':
      return {
        icon: 'downloaded',
        title: item.count === 1 ? 'Saved for offline listening' : `${item.count} songs saved for offline listening`,
        body: item.count === 1 ? item.lastTitle : `Latest: ${item.lastTitle}`,
      };
    case 'downloadFailed':
      return { icon: 'alert', title: `Download failed: ${item.title}`, body: item.message, tone: 'error' };
    case 'syncError':
      return { icon: 'offline', title: 'Library sync stopped', body: item.message, tone: 'error' };
  }
}

export const ActivityRow = memo(function ActivityRow({ item, now, onPress }: Props) {
  const c = copyFor(item);
  const content = (
    <>
      {c.coverArt ? (
        <Cover coverArt={c.coverArt} size={THUMB} radius={radii.thumb} recyclingKey={item.key} />
      ) : (
        <View style={[styles.iconTile, c.tone === 'error' && styles.iconTileError]}>
          <Icon name={c.icon} size={22} color={c.tone === 'error' ? colors.danger : colors.text} />
        </View>
      )}
      <View style={styles.text}>
        <AppText variant="rowTitle" numberOfLines={2}>
          {c.title}
        </AppText>
        <AppText variant="rowSubtitle" numberOfLines={3} style={styles.body}>
          {c.body}
        </AppText>
      </View>
      <AppText variant="captionSmall" style={styles.time}>
        {item.kind === 'scanning' ? 'Now' : relativeTime(item.at, now)}
      </AppText>
    </>
  );
  if (!onPress) {
    return (
      <View style={styles.row} accessible accessibilityLabel={`${c.title}. ${c.body}`}>
        {content}
      </View>
    );
  }
  return (
    <Touchable onPress={() => onPress(item)} style={styles.row} accessibilityLabel={`${c.title}. ${c.body}`}>
      {content}
    </Touchable>
  );
});

const THUMB = metrics.songThumb.compact;

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    // Same rhythm as the compact SongRow: 46 pt thumb, text `rowLead` after it, 64 pt minimum.
    gap: spacing.rowLead,
    paddingHorizontal: spacing.margin,
    paddingVertical: spacing.rowPadding,
    minHeight: metrics.songRowHeight.compact,
  },
  iconTile: {
    width: THUMB,
    height: THUMB,
    borderRadius: radii.thumb,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.fillButton,
  },
  iconTileError: { backgroundColor: 'rgba(255,107,107,0.12)' },
  text: { flex: 1 },
  body: { marginTop: spacing.textPair },
  // Top-aligned with the title's first line (rowTitle 18 vs captionSmall 15).
  time: { alignSelf: 'flex-start', paddingTop: (typography.rowTitle.lineHeight - typography.captionSmall.lineHeight) / 2 },
});
