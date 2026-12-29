import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { player } from '@/player';
import { outputLabel, outputName, type Live } from '@/player/devices';
import { sharedPlayback, useDevices } from '@/player/outputs';
import { useSession } from '@/state/session';
import { useSettings } from '@/state/settings';
import { Icon } from '@/ui/icons';
import { FONTS, PLAYER_COLORS as c } from './look';

function Action({ name, press, primary, label }: { name: string; press(): void; primary?: boolean; label?: string }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label ?? name} onPress={press}
      style={({ pressed }) => [styles.button, primary && styles.primary, pressed && styles.pressed]}>
      <Text style={[styles.label, primary && styles.dark]}>{name}</Text>
    </Pressable>
  );
}

function clock(ms: number) {
  return Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0');
}

function Transport({ state }: { state: Live }) {
  const [progress, setProgress] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setProgress(sharedPlayback()?.position() ?? 0), 500);
    return () => clearInterval(timer);
  }, []);
  const seek = (by: number) => {
    void sharedPlayback()?.command('seek', { position: Math.max(0, Math.min(progress + by, (state.duration || Infinity) - 1)) });
  };
  return (
    <View style={styles.box}>
      <Text style={styles.track} numberOfLines={2}>{state.title || 'Loading track…'}</Text>
      {!!state.artist && <Text style={styles.caption} numberOfLines={1}>{state.artist}</Text>}
      <Text style={styles.output}>{outputLabel(state)}</Text>
      <View style={styles.row}>
        <Action name="Previous" press={() => void sharedPlayback()?.command('previous')} />
        <Action primary name={state.playing ? 'Pause' : 'Play'} press={() => void sharedPlayback()?.command(state.playing ? 'pause' : 'play')} />
        <Action name="Next" press={() => void sharedPlayback()?.command('next')} />
      </View>
      <View style={styles.row}>
        <Action name="−15s" press={() => seek(-15000)} />
        <Text style={styles.time}>{clock(progress)} / {clock(state.duration)}</Text>
        <Action name="+15s" press={() => seek(15000)} />
      </View>
    </View>
  );
}

export function DevicesPanel() {
  const account = useSession(s => s.account?.username);
  const { live: state, enabled, notice } = useDevices();
  const offline = useSettings(s => s.offlineMode);
  return (
    <View style={styles.panel}>
      <Text style={styles.title}>Devices</Text>
      {!!state?.owner && <Transport state={state} />}
      {!!notice && <Text accessibilityLiveRegion="polite" style={styles.message}>{notice}</Text>}
      {offline ? <Text style={styles.caption}>Turn off Offline mode to connect a device.</Text> : !enabled ? (
        <>
          <Text style={styles.caption}>Move your queue between players signed in as {account} on this server. Only this account sees your device.</Text>
          <View style={styles.row}><Action primary name="Enable on this device" press={() => player.setDevices(true)} /></View>
        </>
      ) : (
        <>
          {state && !state.owner && (
            <>
              <Text style={styles.caption}>Start music on a connected player or share the current queue.</Text>
              <View style={styles.row}><Action primary name="Share this queue" press={() => void sharedPlayback()?.share()} /></View>
            </>
          )}
          {!!state?.move && <View style={styles.row}><Action name="Cancel connection" press={() => void sharedPlayback()?.command('cancel')} /></View>}
          {!!state && <Text style={styles.heading}>{state.owner ? 'Move playback' : 'Available devices'}</Text>}
          {state?.devices.map(item => {
            const current = state.outputs.includes(item.id);
            const pending = item.id === state.target;
            const name = item.id === state.me ? 'This device' : outputName(state, item.id);
            const detail = pending ? 'Connecting…' : current ? state.outputs.length > 1 ? 'Play here only' : state.playing ? 'Playing here' : 'Paused here' : item.app;
            return (
              <View key={item.id}>
              <View style={styles.row}>
                <Pressable accessibilityRole="button" accessibilityLabel={name + ', ' + detail}
                  disabled={!state.owner || pending || (current && state.outputs.length === 1)}
                  onPress={() => void sharedPlayback()?.command('move', { target: item.id })}
                  style={({ pressed }) => [styles.device, pressed && styles.pressed]}>
                  <Icon name="speaker" size={21} color={current ? c.accent : c.iconSoft} />
                  <View style={styles.name}>
                    <Text style={[styles.label, current && styles.lit]} numberOfLines={1}>{name}</Text>
                    <Text style={styles.caption}>{detail}</Text>
                  </View>
                </Pressable>
                {!!state.owner && !pending && (!current || state.outputs.length > 1) && (
                  <View style={styles.join}>
                    <Action name={current ? '−' : '+'} label={(current ? 'Remove ' : 'Play together with ') + name}
                      press={() => void sharedPlayback()?.command(current ? 'leave' : 'join', { target: item.id })} />
                  </View>
                )}
              </View>
              {current && item.volume >= 0 && <View style={styles.row}>
                <Action name="Quieter" label={'Lower volume on ' + name} press={() => void sharedPlayback()?.command('volume', { target: item.id, volume: Math.max(0, item.volume - 5) })} />
                <Text style={styles.time}>{item.volume}%</Text>
                <Action name="Louder" label={'Raise volume on ' + name} press={() => void sharedPlayback()?.command('volume', { target: item.id, volume: Math.min(100, item.volume + 5) })} />
              </View>}
              </View>
            );
          })}
          <Text style={styles.caption}>{(state?.devices.length ?? 0) < 2
            ? 'Enable Devices on another player signed in to this account.'
            : 'Tap a device to move playback. Use + to play together (experimental).'}</Text>
          {state && state.owner === state.me && <View style={styles.row}><Action name="Stop sharing" press={() => void sharedPlayback()?.command('end')} /></View>}
          <View style={styles.row}><Action name="Disable on this device" press={() => player.setDevices(false)} /></View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { marginBottom: 22, gap: 12 },
  title: { fontSize: 23, fontFamily: FONTS.medium, color: c.text },
  heading: { fontSize: 15, fontFamily: FONTS.medium, color: c.textSecondary, marginTop: 8 },
  track: { fontSize: 18, fontFamily: FONTS.medium, color: c.text },
  output: { fontSize: 14, fontFamily: FONTS.medium, color: c.accent, marginBottom: 5 },
  box: { padding: 14, backgroundColor: 'rgba(255,255,255,.06)', borderRadius: 18, gap: 9 },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  device: { flex: 1, flexDirection: 'row', alignItems: 'center', minHeight: 52, gap: 16, paddingHorizontal: 5 },
  join: { width: 46, flexDirection: 'row' },
  name: { flex: 1, gap: 2 },
  button: { flex: 1, minHeight: 46, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center', borderRadius: 23, backgroundColor: 'rgba(255,255,255,.09)' },
  primary: { backgroundColor: c.accent },
  pressed: { opacity: .62 },
  label: { fontFamily: FONTS.medium, fontSize: 15, color: c.text },
  time: { color: c.textSecondary, fontSize: 13, fontVariant: ['tabular-nums'] },
  lit: { color: c.accent },
  dark: { color: '#1b1320' },
  caption: { fontSize: 14, lineHeight: 20, fontFamily: FONTS.regular, color: c.textSecondary },
  message: { color: c.accent, fontSize: 15, lineHeight: 21 },
});
