// /settings: a short directory of settings pages. Each entry shows one useful current value
// (prior-art f.2): server host, Wi-Fi stream quality, saved music size, play count, last sync, storage
// used and app version. Values come from confirmed state only; unknown values stay blank.

import { useHistoryCount, useSyncStore } from '@/db';
import { downloadsSupported, useDownloadSummary, useStorageUsage } from '@/downloads';
import { goBack, openBookmarks, openDownloads, openHistory, openSettings, openShares } from '@/features/library/nav';
import { useSession } from '@/state/session';
import { useSettings } from '@/state/settings';
import { Screen } from '@/ui';
import { useColorTheme } from '@/ui/theme';

import { SETTINGS_SECTIONS, directoryValue, type DirectoryInputs, type SectionDef } from './logic';
import { SettingsBody, SettingsGroup, SettingsHeader, SettingsRow, useNow } from './rows';
import { APP_VERSION } from './sections/AboutSection';

const DEFS = new Map(SETTINGS_SECTIONS.map((s) => [s.key, s]));

/** Account first, then what you hear, what you keep, and the app itself. */
const GROUPS: readonly (readonly SectionDef[])[] = [
  ['account'],
  ['playback', 'downloads', 'listening'],
  ['library', 'storage'],
  ['appearance', 'about'],
].map((keys) => keys.flatMap((k) => DEFS.get(k as SectionDef['key']) ?? []));

export default function SettingsScreen({ tabRoot = false }: { tabRoot?: boolean }) {
  const theme = useColorTheme();
  const now = useNow(30_000);
  const baseUrl = useSession((s) => s.account?.baseUrl ?? null);
  const authRejected = useSession((s) => !!s.authError);
  const streamQualityWifi = useSettings((s) => s.streamQualityWifi);
  const personalizedMixes = useSettings((s) => s.personalizedMixes);
  const sendPlayReports = useSettings((s) => s.sendPlayReports);
  const offlineMode = useSettings((s) => s.offlineMode);
  const readyCount = useDownloadSummary((s) => s.readyCount);
  const readyBytes = useDownloadSummary((s) => s.readyBytes);
  const history = useHistoryCount();
  const syncRunning = useSyncStore((s) => s.running);
  const syncPhase = useSyncStore((s) => s.phase);
  const syncDone = useSyncStore((s) => s.done);
  const syncTotal = useSyncStore((s) => s.total);
  const lastSyncedAt = useSyncStore((s) => s.lastSyncedAt);
  const usage = useStorageUsage();

  const inputs: DirectoryInputs = {
    baseUrl,
    authRejected,
    settings: { streamQualityWifi, personalizedMixes, sendPlayReports, offlineMode },
    downloads: { supported: downloadsSupported, readyCount, readyBytes },
    historyCount: history.error ? undefined : history.data,
    sync: { running: syncRunning, phase: syncPhase, done: syncDone, total: syncTotal, lastSyncedAt },
    storageBytes: usage ? usage.musicBytes + usage.artBytes + (usage.imageCacheBytes ?? 0) : null,
    appVersion: APP_VERSION,
  };

  return (
    <Screen padded={false} header={<SettingsHeader title="Settings" onBack={tabRoot ? undefined : goBack} />}>
      <SettingsBody>
        <SettingsGroup>
          <SettingsRow icon="download" label="Downloaded music" value={`${readyCount} songs`} onPress={openDownloads} />
          <SettingsRow icon="history" label="Listening history" onPress={openHistory} />
        </SettingsGroup>
        {GROUPS.map((defs) => (
          <SettingsGroup key={defs.map((d) => d.key).join('-')}>
            {defs.map((def) => (
              <SettingsRow
                key={def.key}
                icon={def.icon}
                label={def.title}
                value={def.key === 'appearance' ? theme.name : directoryValue(def.key, inputs, now)}
                onPress={() => openSettings(def.key)}
                testID={`settings-${def.key}`}
              />
            ))}
          </SettingsGroup>
        ))}
        {/* Server-side things you made: shared links (W18) and saved places in long tracks (W17). */}
        <SettingsGroup>
          <SettingsRow icon="share" label="Shared links" onPress={openShares} testID="settings-shares" />
          <SettingsRow icon="timer" label="Bookmarks" onPress={openBookmarks} testID="settings-bookmarks" />
        </SettingsGroup>
      </SettingsBody>
    </Screen>
  );
}
