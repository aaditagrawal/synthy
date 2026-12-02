import { router } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { useSession } from '@/state/session';
import { AppText } from '@/ui/components/AppText';
import { Screen } from '@/ui/components/Screen';
import { Touchable } from '@/ui/components/Touchable';
import { Icon } from '@/ui/icons';
import { colors, metrics, radii, spacing } from '@/ui/tokens';

export default function NotFoundRoute() {
  const signedIn = useSession((s) => s.status === 'signedIn');
  return (
    <Screen scroll={false} bottom="safe">
      <View style={styles.body}>
        <Icon name="music" size={36} color={colors.textTertiary} />
        <AppText variant="emptyTitle" align="center">
          This page does not exist
        </AppText>
        <AppText variant="emptyBody" align="center">
          The link may be out of date, or the item was removed from your server.
        </AppText>
        <Touchable
          feedback="scale"
          style={styles.button}
          accessibilityLabel={signedIn ? 'Go to Home' : 'Go to sign in'}
          onPress={() => router.replace(signedIn ? '/(tabs)' : '/(auth)/welcome')}
        >
          <AppText variant="button">{signedIn ? 'Go to Home' : 'Go to sign in'}</AppText>
        </Touchable>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, paddingHorizontal: spacing.xl },
  button: {
    marginTop: spacing.lg,
    minHeight: metrics.buttonHeight,
    paddingHorizontal: spacing.xxxl,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.fillButton,
  },
});
