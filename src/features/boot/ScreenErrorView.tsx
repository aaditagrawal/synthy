import type { ErrorBoundaryProps } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { diagnosticsText, recordError } from '@/lib/diagnostics';
import { useMountEffect } from '@/lib/useMountEffect';
import { colors, spacing } from '@/ui/tokens';
import { fonts } from '@/ui/typography';

/** Keep route-render failures recoverable and leave a report on the device for diagnosis. */
export function ScreenErrorView({ error, retry }: ErrorBoundaryProps) {
  const [copied, setCopied] = useState(false);
  useMountEffect(() => { recordError(error, 'screen'); });
  return (
    <View style={styles.root}>
      <Text style={styles.title} accessibilityRole="header">This screen could not open</Text>
      <Text style={styles.body}>Try opening it again. A local error report is available if it keeps happening.</Text>
      <Pressable onPress={() => void retry()} style={styles.button} accessibilityRole="button">
        <Text style={styles.buttonText}>Try again</Text>
      </Pressable>
      <Pressable onPress={() => { void Clipboard.setStringAsync(diagnosticsText()).then(setCopied).catch(() => setCopied(false)); }} style={styles.secondary} accessibilityRole="button">
        <Text style={styles.body}>{copied ? 'Report copied' : 'Copy error report'}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'center', alignItems: 'stretch', backgroundColor: colors.bg, padding: spacing.xxl, gap: spacing.lg },
  title: { fontFamily: fonts.semibold, fontSize: 24, lineHeight: 30, color: colors.text },
  body: { fontFamily: fonts.regular, fontSize: 15, lineHeight: 22, color: colors.textSecondary },
  button: { minHeight: 48, borderRadius: 24, backgroundColor: '#DCDCDC', alignItems: 'center', justifyContent: 'center', marginTop: spacing.sm },
  buttonText: { fontFamily: fonts.semibold, fontSize: 15, color: '#111111' },
  secondary: { minHeight: 48, alignItems: 'center', justifyContent: 'center' },
});
