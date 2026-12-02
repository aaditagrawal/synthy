import { memo } from 'react';
import { StyleSheet } from 'react-native';

import { AppText } from '@/ui/components/AppText';
import { GradientView } from '@/ui/gradients';

import { initialsFor } from './initials';

/**
 * The account avatar: initials on the brand gradient. Navidrome's getAvatar serves a generic
 * placeholder unless Gravatar is configured server-side (not detectable from the API), so the
 * initials are the honest default.
 */
export const InitialsAvatar = memo(function InitialsAvatar({ name, size }: { name: string; size: number }) {
  return (
    <GradientView name="avatar" style={[styles.circle, { width: size, height: size, borderRadius: size / 2 }]}>
      <AppText variant="initials" style={{ fontSize: Math.round(size * 0.36), lineHeight: Math.round(size * 0.44) }}>
        {initialsFor(name)}
      </AppText>
    </GradientView>
  );
});

const styles = StyleSheet.create({
  circle: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
});
