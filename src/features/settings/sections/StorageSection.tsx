// Storage: what Synthy keeps on this device (saved music, saved artwork, the streamed-artwork image
// cache) against the device's free space, with cache maintenance. Saved music is managed in Downloads.

import { useEffect, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import { storageUsage, useDownloadsStore, useDownloadSummary, useStorageUsage, type StorageUsage } from '@/downloads';
import { useCacheMaintenance } from '@/cache/maintenance';
import { openDownloads } from '@/features/library/nav';
import { formatBytes } from '@/lib/format';
import { AppText, palette, radii, spacing } from '@/ui';
import { useColorTheme } from '@/ui/theme';
import { themeColor } from '@/ui/themeModel';

import { beatlyBytes, freeSpaceValue, imageCacheValue, storageSegments, type StorageSegment } from '../libraryLogic';
import { SettingsGroup, SettingsNote, SettingsRow } from '../rows';
import { CacheControls } from '../CacheControls';

const SEGMENT_COLOR: Record<StorageSegment['key'], string> = {
  music: palette.pink,
  art: palette.violet,
  cache: palette.blue,
  other: 'rgba(255,255,255,0.28)',
  free: 'rgba(255,255,255,0.08)',
};

const LEGEND: { key: StorageSegment['key']; label: string }[] = [
  { key: 'music', label: 'Music' },
  { key: 'art', label: 'Artwork' },
  { key: 'cache', label: 'Image cache' },
  { key: 'other', label: 'Other' },
];

function StorageBar({ usage }: { usage: StorageUsage }) {
  const theme = useColorTheme();
  const segments = storageSegments(usage);
  if (!segments) return null;
  const present = new Set(segments.map((s) => s.key));
  return (
    <View style={styles.barWrap} accessible accessibilityLabel={`Synthy uses ${formatBytes(beatlyBytes(usage))} on this device`}>
      <View style={styles.bar}>
        {segments.map((s) => (
          <View key={s.key} style={{ flex: s.fraction, backgroundColor: themeColor(SEGMENT_COLOR[s.key], theme) }} />
        ))}
      </View>
      <View style={styles.legend}>
        {LEGEND.filter((l) => present.has(l.key)).map((l) => (
          <View key={l.key} style={styles.legendItem}>
            <View style={[styles.dot, { backgroundColor: themeColor(SEGMENT_COLOR[l.key], theme) }]} />
            <AppText variant="caption">{l.label}</AppText>
          </View>
        ))}
      </View>
    </View>
  );
}

export default function StorageSection() {
  const live = useStorageUsage();
  const accountId = useDownloadsStore((s) => s.accountId);
  const supported = useDownloadSummary((s) => s.supported);
  const readyCount = useDownloadSummary((s) => s.readyCount);
  // Re-measured after maintenance (useStorageUsage only re-measures when saved music changes).
  const [measured, setMeasured] = useState<{ basis: StorageUsage | null; usage: StorageUsage } | null>(null);
  const maintenancePhase = useCacheMaintenance(s => s.phase);
  const [signedOutUsage, setSignedOutUsage] = useState<StorageUsage | null>(null);

  // Without an account (or before the engine loads) still measure the image cache and free space.
  useEffect(() => {
    if (accountId || !supported) return;
    const id = setTimeout(() => setSignedOutUsage(storageUsage(null)), 0);
    return () => clearTimeout(id);
  }, [accountId, supported]);

  const usage = measured && measured.basis === live ? measured.usage : (live ?? signedOutUsage);

  useEffect(() => {
    if (maintenancePhase !== 'done' && maintenancePhase !== 'error') return;
    const timer = setTimeout(() => setMeasured({ basis: live, usage: storageUsage(accountId) }), 0);
    return () => clearTimeout(timer);
  }, [maintenancePhase, live, accountId]);

  if (!supported) {
    return (
      <><SettingsGroup title="On this device" footer="The browser manages image caching here.">
        <SettingsRow icon="sliders" label="Storage" value="Not available here" />
      </SettingsGroup><CacheControls /></>
    );
  }

  const free = usage ? freeSpaceValue(usage.freeBytes, usage.totalBytes) : null;

  return (
    <>
      <SettingsGroup title="On this device" footer={usage ? <StorageBar usage={usage} /> : undefined}>
        <SettingsRow
          icon="downloaded"
          label="Saved music"
          value={usage ? (usage.musicBytes > 0 || readyCount > 0 ? formatBytes(usage.musicBytes) : 'None') : null}
          busy={!usage && !!accountId}
          onPress={openDownloads}
          accessibilityHint="Opens your downloads"
        />
        <SettingsRow
          icon="album"
          label="Saved artwork"
          description="Covers kept with saved music."
          value={usage ? (usage.artBytes > 0 ? formatBytes(usage.artBytes) : 'None') : null}
        />
        <SettingsRow icon="sliders" label="Free space" value={free ?? (usage ? 'Unknown' : null)} />
      </SettingsGroup>

      <SettingsGroup title="Image cache" footer="Covers you browse are cached to load faster.">
        <SettingsRow icon="album" label="Cached images" value={usage ? imageCacheValue(usage.imageCacheBytes) : null} busy={!usage} />
      </SettingsGroup>

      <CacheControls />

      <SettingsGroup
        title="Streaming"
        footer={
          <SettingsNote>
            {Platform.OS === 'android'
              ? 'Recently streamed audio is cached to speed up repeat playback and seeking. Save music from an album, playlist or Liked Songs to listen offline.'
              : 'Songs stream from your server each time and are not kept. Save music from an album, playlist or Liked Songs to listen offline.'}
          </SettingsNote>
        }
      >
        <SettingsRow icon="waveform" label="Stream cache" value={Platform.OS === 'android' ? 'Up to 128 MiB' : 'Off'} />
      </SettingsGroup>
    </>
  );
}

const styles = StyleSheet.create({
  barWrap: { marginHorizontal: spacing.margin, marginTop: spacing.md, gap: spacing.sm },
  bar: { height: 6, borderRadius: radii.pill, overflow: 'hidden', flexDirection: 'row', backgroundColor: 'rgba(255,255,255,0.08)' },
  legend: { flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.lg, rowGap: spacing.xs },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
});
