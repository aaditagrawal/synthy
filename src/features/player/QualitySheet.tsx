// Output / quality info sheet opened from the speaker icon on Now Playing: what is playing
// (Downloaded / Original / Transcoded), the file's facts, the connection and the output.

import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type ScrollViewInstance } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { isSubsonicError } from '@/api/errors';
import { downloads } from '@/downloads/manager';
import { isOfflineNow, useIsOffline, useNetwork } from '@/downloads/network';
import { usePlayerStore } from '@/player';
import { useDevices } from '@/player/outputs';
import { getClientOrNull, useSession } from '@/state/session';
import { streamPresetFor, useSettings } from '@/state/settings';
import { Icon } from '@/ui/icons';
import { metrics, radii, spacing } from '@/ui/tokens';
import { typography } from '@/ui/typography';

import { OverlaySheet } from '../actions/OverlaySheet';
import { DevicesPanel } from './DevicesPanel';
import { deviceRowLayout } from './deviceUi';
import { FONTS, PLAYER_COLORS } from './look';
import { describeQuality } from './quality';

// Probed once per server session: Navidrome answers 501 unless the jukebox is enabled. Never
// probed in Offline mode or without a connection (nothing is cached then, so it runs later).
const jukeboxProbe = new Map<string, Promise<boolean>>();
function probeJukebox(accountId: string): Promise<boolean> {
  if (isOfflineNow()) return Promise.resolve(false);
  let p = jukeboxProbe.get(accountId);
  if (!p) {
    const client = getClientOrNull();
    if (!client) return Promise.resolve(false);
    const probe = client.jukeboxControl('status', {}, { timeoutMs: 6000 }).then(
      () => true,
      (e: unknown) => {
        // Only a definite refusal is remembered; a dropped connection is probed again next time.
        if (isSubsonicError(e) && (e.kind === 'network' || e.timedOut)) jukeboxProbe.delete(accountId);
        return false;
      },
    );
    p = probe;
    jukeboxProbe.set(accountId, probe);
  }
  return p;
}

export function QualitySheet({ visible, onClose, modal = false }: { visible: boolean; onClose(): void; modal?: boolean }) {
  const radio = usePlayerStore(s => !!s.liveStream);
  return (
    <OverlaySheet visible={visible} waitForOpen modal={modal} onClose={onClose} sheetStyle={styles.sheet}
      accessibilityLabel={radio ? 'Internet radio' : 'Devices'}>
      <SheetBody radio={radio} onClose={onClose} />
    </OverlaySheet>
  );
}

// Keep a stable viewport while a device joins, leaves or starts reporting volume.
// Extra rows and quality details scroll inside it instead of moving the tapped target.
function SheetBody({ radio, onClose }: { radio: boolean; onClose(): void }) {
  const { width, height, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const count = useDevices(s => s.live?.devices.length ?? 0);
  const [rows, setRows] = useState(count);
  if (Boolean(rows) !== Boolean(count)) setRows(count);
  const [open, setOpen] = useState<'quality' | 'settings' | null>(null);
  const scroll = useRef<ScrollViewInstance>(null);
  const reveal = useRef(false);
  const reducedMotion = useReducedMotion();
  const toggle = (panel: 'quality' | 'settings') => {
    reveal.current = open !== panel;
    setOpen(open === panel ? null : panel);
  };
  const remote = useDevices(s => s.remote);
  const hasSong = usePlayerStore(s => !!s.current);
  const [extraHeight] = useState(!remote && hasSong ? 202 : 154);
  const { rowHeight } = deviceRowLayout(width, fontScale);
  const room = Math.max(120, Math.min(height * 0.87 - insets.bottom - 26, rows * rowHeight + extraHeight));
  return (
    <ScrollView ref={scroll} style={!radio && rows ? { height: room } : undefined} contentContainerStyle={styles.body}
      onContentSizeChange={() => {
        if (!reveal.current) return;
        reveal.current = false;
        scroll.current?.scrollToEnd({ animated: !reducedMotion });
      }}>
      {!radio && <DevicesPanel onClose={onClose} settings={open === 'settings'} onSettings={() => toggle('settings')} />}
      {radio ? <QualityDetails /> : !remote && hasSong && (
        <>
          <Pressable accessibilityRole="button" accessibilityLabel="Playback quality" accessibilityState={{ expanded: open === 'quality' }}
            style={styles.disclosure} onPress={() => toggle('quality')}>
            <Icon name="waveform" size={17} color={PLAYER_COLORS.iconSoft} />
            <Text style={styles.link}>Playback quality</Text>
            <Icon name={open === 'quality' ? 'chevronUp' : 'chevronDown'} size={16} color={PLAYER_COLORS.iconSoft} />
          </Pressable>
          {open === 'quality' && <QualityDetails />}
        </>
      )}
    </ScrollView>
  );
}

function QualityDetails() {
  const current = usePlayerStore((s) => s.current);
  const played = usePlayerStore((s) => s.quality);
  const liveStream = usePlayerStore((s) => s.liveStream);
  const network = useNetwork((s) => s.type);
  const metered = useNetwork((s) => s.metered);
  const wifiPreset = useSettings((s) => s.streamQualityWifi);
  const cellPreset = useSettings((s) => s.streamQualityCellular);
  const accountId = useSession((s) => s.account?.id ?? null);
  const canJukebox = useSession((s) => !!s.account?.isAdmin);
  const offline = useIsOffline();
  const [jukebox, setJukebox] = useState(false);

  useEffect(() => {
    if (!accountId || !canJukebox || offline) return;
    let alive = true;
    void probeJukebox(accountId).then((on) => alive && setJukebox(on));
    return () => {
      alive = false;
    };
  }, [accountId, canJukebox, offline]);

  const cellular = network === 'cellular' || metered === true;
  const info = current
    ? describeQuality({
        song: current,
        played,
        localFile: downloads.localFileFor(current.id),
        streamPreset: streamPresetFor({ streamQualityWifi: wifiPreset, streamQualityCellular: cellPreset }, cellular),
        network,
      })
    : null;

  return (
    <View>
      <Text style={styles.title}>{liveStream ? 'Internet radio' : (info?.source ?? 'Nothing playing')}</Text>
      {liveStream ? (
        <Text style={styles.headline}>{liveStream.name}</Text>
      ) : info ? (
        <Text style={styles.headline}>{info.headline}</Text>
      ) : null}
      {!liveStream && info ? (
        <View style={styles.rows}>
          {info.rows.map((r) => (
            <View key={r.label} style={styles.row}>
              <Text style={styles.label}>{r.label}</Text>
              <Text style={styles.value} numberOfLines={2}>
                {r.value}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      {!liveStream && info
        ? info.notes.map((n) => (
            <Text key={n} style={styles.note}>
              {n}
            </Text>
          ))
        : null}
      {jukebox && !offline ? (
        <Text style={styles.note}>
          Navidrome’s jukebox is enabled on this server. Synthy plays on this device; the jukebox plays through the server’s
          speakers and is controlled from Navidrome.
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { backgroundColor: PLAYER_COLORS.sheetSolid },
  body: { paddingHorizontal: spacing.margin, paddingTop: spacing.xs, paddingBottom: spacing.xl },
  disclosure: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  link: { ...typography.rowTitle, flex: 1, color: PLAYER_COLORS.textSecondary },
  title: { ...typography.sectionTitle, color: PLAYER_COLORS.text },
  headline: { ...typography.body, color: PLAYER_COLORS.textSecondary, marginTop: spacing.textPair },
  rows: { marginTop: spacing.lg, borderRadius: radii.lg, backgroundColor: 'rgba(255,255,255,0.05)', paddingHorizontal: spacing.md },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    minHeight: metrics.hitSlop,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.08)',
    gap: spacing.lg,
  },
  label: { fontFamily: FONTS.regular, fontSize: 14, color: PLAYER_COLORS.textTertiary },
  value: { flex: 1, textAlign: 'right', fontFamily: FONTS.medium, fontSize: 14, color: PLAYER_COLORS.text },
  note: { ...typography.caption, lineHeight: 18, marginTop: spacing.md },
});
