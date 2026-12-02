// /settings/[section]: one settings page. The section key comes from the route; unknown keys get an
// honest not-found page instead of a blank screen. Each section component owns its own data and writes.

import { useLocalSearchParams } from 'expo-router';
import type { ComponentType } from 'react';
import { StyleSheet, View } from 'react-native';

import { goBack, openSettings } from '@/features/library/nav';
import { AppText, GhostButton, Screen, spacing } from '@/ui';

import { parseSection, sectionTitle, type SettingsSection } from './logic';
import { SettingsBody, SettingsHeader } from './rows';
import AboutSection from './sections/AboutSection';
import AppearanceSection from './sections/AppearanceSection';
import AccountSection from './sections/AccountSection';
import DownloadsSection from './sections/DownloadsSection';
import LibrarySection from './sections/LibrarySection';
import ListeningSection from './sections/ListeningSection';
import PlaybackSection from './sections/PlaybackSection';
import StorageSection from './sections/StorageSection';

const SECTIONS: Record<SettingsSection, ComponentType> = {
  account: AccountSection,
  playback: PlaybackSection,
  downloads: DownloadsSection,
  listening: ListeningSection,
  library: LibrarySection,
  storage: StorageSection,
  about: AboutSection,
  appearance: AppearanceSection,
};

export default function SettingsSectionScreen() {
  const params = useLocalSearchParams<{ section?: string | string[] }>();
  const section = parseSection(params.section);

  if (!section) {
    return (
      <Screen padded={false} header={<SettingsHeader title="Settings" onBack={goBack} />}>
        <View style={styles.notFound}>
          <AppText variant="sectionTitle" accessibilityRole="header">
            This settings page does not exist
          </AppText>
          <AppText variant="caption" style={styles.notFoundBody}>
            The link may be from an older version of Synthy.
          </AppText>
          <GhostButton label="All settings" onPress={() => openSettings()} style={styles.notFoundButton} />
        </View>
      </Screen>
    );
  }

  const Section = SECTIONS[section];
  return (
    <Screen padded={false} header={<SettingsHeader title={sectionTitle(section)} onBack={goBack} />}>
      <SettingsBody>
        <Section />
      </SettingsBody>
    </Screen>
  );
}

const styles = StyleSheet.create({
  notFound: { paddingHorizontal: spacing.margin, alignItems: 'flex-start' },
  notFoundBody: { marginTop: spacing.sm },
  notFoundButton: { marginTop: spacing.xl, alignSelf: 'stretch' },
});
