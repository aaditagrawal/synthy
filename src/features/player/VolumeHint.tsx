import { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { startVolumeKeys, useVolumeHint } from '@/player/volumeKeys';
import { Icon } from '@/ui/icons';
import { colors, palette } from '@/ui/tokens';
import { typography } from '@/ui/typography';

/** Keep feedback visible above the player without enqueuing a toast per repeat. */
export function VolumeHint() {
  const { top } = useSafeAreaInsets();
  const hint = useVolumeHint(s => s.value);
  useEffect(startVolumeKeys, []);
  if (!hint) return null;
  return (
    <View pointerEvents="none" style={[styles.host, { top: top + 10 }]}>
      <View style={styles.card} accessibilityLiveRegion="polite">
        <View style={styles.row}>
          <Icon name="volume" size={18} color={palette.pink} />
          <Text style={[typography.toast, styles.name]} numberOfLines={1}>
            {hint.failed ? 'Volume unavailable' : hint.name}
          </Text>
          <Text style={[typography.toast, styles.level]}>{hint.volume}%</Text>
        </View>
        <View style={styles.track}><View style={[styles.fill, { width: `${hint.volume}%` }]} /></View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  host: { position: 'absolute', left: 20, right: 20, alignItems: 'center', zIndex: 1000 },
  card: { width: '100%', maxWidth: 304, borderRadius: 18, paddingHorizontal: 16, paddingVertical: 13, gap: 10,
    backgroundColor: colors.surface, elevation: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  name: { flex: 1 },
  level: { color: palette.pink, fontVariant: ['tabular-nums'] },
  track: { height: 4, backgroundColor: '#464646', borderRadius: 2, overflow: 'hidden' },
  fill: { height: 4, backgroundColor: palette.pink, borderRadius: 2 },
});
