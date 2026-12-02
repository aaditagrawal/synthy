import * as Clipboard from 'expo-clipboard';
import * as Sharing from 'expo-sharing';
import { useEffect, useRef, useState, type ComponentRef, type RefObject } from 'react';
import { ActivityIndicator, BackHandler, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { captureRef } from 'react-native-view-shot';

import { notify } from '@/features/actions/notify';
import { OverlaySheet } from '@/features/actions/OverlaySheet';
import { useThemedStyles } from '@/ui/theme';

import { LyricsShareCard } from './LyricsShareCard';
import { FONTS, PLAYER_COLORS } from './look';
import { shareCaption } from './lyricsView';

interface LyricsSharePreviewProps {
  visible: boolean;
  onClose(): void;
  onShared(): void;
  lines: string[];
  attribution: string;
  title: string;
  artist: string;
  coverArtId: string | null | undefined;
  width: number;
}

/** Renders the card to a PNG and opens the share sheet. Kept outside the component (try/catch). */
async function shareCardImage(card: RefObject<ComponentRef<typeof View> | null>): Promise<'shared' | 'unavailable' | 'failed'> {
  try {
    const available = Platform.OS !== 'web' && (await Sharing.isAvailableAsync().catch(() => false));
    if (!available) return 'unavailable';
    const uri = await captureRef(card, { format: 'png', quality: 1, result: 'tmpfile', width: 1080 });
    await Sharing.shareAsync(uri, { mimeType: 'image/png', UTI: 'public.png', dialogTitle: 'Share lyrics' });
    return 'shared';
  } catch {
    return 'failed';
  }
}

export function LyricsSharePreview({ visible, onClose, onShared, lines, attribution, title, artist, coverArtId, width }: LyricsSharePreviewProps) {
  const themedStyles = useThemedStyles(styles);
  const card = useRef<ComponentRef<typeof View>>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [visible, onClose]);

  const copyText = async (copiedMessage = 'Lyrics copied') => {
    const ok = await Clipboard.setStringAsync(`${shareCaption(lines, title, artist)}\n${attribution}`).catch(() => false);
    if (ok) {
      notify(copiedMessage);
      onShared();
    } else {
      notify('Could not copy the lyrics.', 'error');
    }
  };

  const shareImage = async () => {
    if (busy) return;
    setBusy(true);
    const outcome = await shareCardImage(card);
    setBusy(false);
    if (outcome === 'shared') onShared();
    else if (outcome === 'unavailable') await copyText('Sharing is not available here, so the lyrics were copied instead.');
    else notify('Could not create the image. Copy the lyrics instead.', 'error');
  };

  return (
    <OverlaySheet visible={visible} onClose={onClose} sheetStyle={themedStyles.previewSheet} accessibilityLabel="Share lyrics">
      <View style={themedStyles.previewBody}>
        <LyricsShareCard ref={card} lines={lines} attribution={attribution} title={title} artist={artist} coverArtId={coverArtId} width={width} />
        <View style={themedStyles.previewActions}>
          <Pressable onPress={() => void copyText()} style={[themedStyles.previewButton, themedStyles.previewGhost]} accessibilityRole="button">
            <Text style={themedStyles.previewGhostText}>Copy text</Text>
          </Pressable>
          <Pressable
            onPress={shareImage}
            disabled={busy}
            style={[themedStyles.previewButton, themedStyles.previewPrimary]}
            accessibilityRole="button"
            accessibilityState={{ busy }}
          >
            {busy ? <ActivityIndicator color="#FFFFFF" /> : <Text style={themedStyles.previewPrimaryText}>Share image</Text>}
          </Pressable>
        </View>
      </View>
    </OverlaySheet>
  );
}

const styles = StyleSheet.create({
  previewSheet: { backgroundColor: '#202020' },
  previewBody: { alignItems: 'center', paddingHorizontal: 24, paddingTop: 8, paddingBottom: 16 },
  previewActions: { flexDirection: 'row', gap: 12, marginTop: 20, alignSelf: 'stretch' },
  previewButton: { flex: 1, height: 50, borderRadius: 25, alignItems: 'center', justifyContent: 'center' },
  previewGhost: { backgroundColor: 'rgba(255,255,255,0.10)' },
  previewGhostText: { fontFamily: FONTS.semibold, fontSize: 15, color: '#FFFFFF' },
  previewPrimary: { backgroundColor: PLAYER_COLORS.accentDeep },
  previewPrimaryText: { fontFamily: FONTS.semibold, fontSize: 15, color: '#111111' },
});
