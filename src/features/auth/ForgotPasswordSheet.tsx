import * as WebBrowser from 'expo-web-browser';
import { memo } from 'react';
import { StyleSheet, View } from 'react-native';

import { AppText } from '@/ui/components/AppText';
import { GhostButton } from '@/ui/components/GhostButton';
import { GradientButton } from '@/ui/components/GradientButton';
import { Sheet } from '@/ui/components/Sheet';
import { spacing } from '@/ui/tokens';

import { serverDisplayName, webUiUrl } from './form';

interface Props {
  visible: boolean;
  server: string;
  onClose(): void;
}

/** Navidrome has no self-service reset: an administrator sets a new password in the web UI (Users). */
export const ForgotPasswordSheet = memo(function ForgotPasswordSheet({ visible, server, onClose }: Props) {
  const url = webUiUrl(server);
  const name = serverDisplayName(server);
  return (
    <Sheet visible={visible} onClose={onClose} title="Forgot your password?" accessibilityLabel="Password help">
      <View style={styles.body}>
        <AppText variant="body">
          Navidrome passwords are managed by your server. Ask the administrator of {name} to set a new one in the
          Navidrome web interface under Users. If you are the administrator, sign in to the web interface with an admin
          account to change it.
        </AppText>
        {url ? (
          <GradientButton
            label="Open the server's web interface"
            icon="external"
            onPress={() => {
              void WebBrowser.openBrowserAsync(url).catch(() => {});
            }}
          />
        ) : (
          <AppText variant="caption">Enter your server address first to open its web interface.</AppText>
        )}
        <GhostButton label="Close" onPress={onClose} />
      </View>
    </Sheet>
  );
});

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.xl, paddingTop: spacing.sm, paddingBottom: spacing.xxl, gap: spacing.lg },
});
