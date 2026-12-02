// About: app version, the server this device talks to, and third-party licenses.

import * as Application from 'expo-application';
import Constants from 'expo-constants';
import * as Clipboard from 'expo-clipboard';
import { Linking } from 'react-native';

import { useSession } from '@/state/session';
import { Icon, colors } from '@/ui';
import { showToast } from '@/state/ui';
import { diagnosticsText } from '@/lib/diagnostics';

import { LICENSES, appVersionLabel, serverHost, serverLabelFor } from '../logic';
import { SettingsGroup, SettingsRow } from '../rows';

/** "1.0.0 (3)" from the native binary; falls back to the app config version (web, Expo Go). */
export const APP_VERSION: string = appVersionLabel(
  Application.nativeApplicationVersion ?? Constants.expoConfig?.version ?? null,
  Application.nativeBuildVersion,
);

async function openLink(url: string): Promise<void> {
  try {
    await Linking.openURL(url);
  } catch {
    showToast({ kind: 'error', message: 'Could not open the link.' });
  }
}

export default function AboutSection() {
  const account = useSession((s) => s.account);

  return (
    <>
      <SettingsGroup title="Synthy">
        <SettingsRow icon="info" label="Version" value={APP_VERSION} selectable />
      </SettingsGroup>

      <SettingsGroup title="Server">
        {account ? (
          // Version below the host: a long host and "Navidrome 0.64.2" do not both fit on one line.
          <SettingsRow
            icon="server"
            label={serverHost(account.baseUrl)}
            value={serverLabelFor(account.serverType, account.serverVersion)}
            valuePosition="below"
            selectable
          />
        ) : (
          <SettingsRow icon="server" label="Not signed in" />
        )}
        {account ? (
          <SettingsRow
            icon="globe"
            label="OpenSubsonic"
            value={account.openSubsonic ? `Supported, ${Object.keys(account.extensions ?? {}).length} extensions` : 'Not supported'}
          />
        ) : null}
      </SettingsGroup>

      <SettingsGroup title="Support" footer="Error reports stay on this device. Copy a report to help diagnose a crash.">
        <SettingsRow icon="info" label="Copy error report" description="App version, device software and recent errors" onPress={() => {
          void Clipboard.setStringAsync(diagnosticsText()).then(copied => showToast(copied ? 'Error report copied' : 'Could not copy the report')).catch(() => showToast('Could not copy the report'));
        }} />
      </SettingsGroup>

      <SettingsGroup title="Licenses" footer="Synthy is an independent client and is not affiliated with Navidrome.">
        {LICENSES.map((l) => (
          <SettingsRow
            key={l.name}
            label={l.name}
            value={l.license}
            valuePosition="below"
            onPress={() => void openLink(l.url)}
            chevron={false}
            right={<Icon name="external" size={18} color={colors.iconTertiary} />}
            accessibilityHint="Opens the license in your browser"
          />
        ))}
      </SettingsGroup>
    </>
  );
}
