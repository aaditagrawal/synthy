// The device sheet only chooses outputs. Transport and scrubbing stay in Now Playing.
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { player, usePlayerStore } from '@/player';
import type { Device, Live } from '@/player/devices';
import { sharedPlayback, useDevices } from '@/player/outputs';
import { useSession } from '@/state/session';
import { useSettings } from '@/state/settings';
import { Equalizer } from '@/ui/components/Equalizer';
import { Icon } from '@/ui/icons';
import { colors, radii, spacing } from '@/ui/tokens';
import { typography } from '@/ui/typography';

import { choices, chooseDevice, deviceIcon, deviceName, deviceOrder, deviceRowLayout, deviceStatus, outputStatus, playingSeparately, type Choice } from './deviceUi';
import { DeviceVolume } from './DeviceVolume';
import { FONTS, PLAYER_COLORS as c } from './look';

type ButtonProps = {
  text: string;
  label?: string;
  onPress(): void;
  primary?: boolean;
  quiet?: boolean;
  action?: boolean;
};

function Button({ text, label, onPress, primary, quiet, action }: ButtonProps) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label ?? text} onPress={onPress}
      style={({ pressed }) => [styles.button, primary && styles.primary, pressed && styles.pressed]}>
      <Text style={[styles.buttonText, primary && styles.dark, quiet && styles.quiet, action && styles.action]}>{text}</Text>
    </Pressable>
  );
}

type RowProps = { state: Live; item: Device; choose(op: Choice, id: string): void };

function DeviceRow({ state, item, choose }: RowProps) {
  const { width, fontScale } = useWindowDimensions();
  const name = deviceName(state, item.id);
  const active = state.outputs.includes(item.id);
  const pending = !!state.move && item.id === state.target;
  const localIntent = usePlayerStore(s => item.id === state.me && !s.liveStream && s.playIntent);
  const independent = playingSeparately(state, localIntent);
  const actions = independent ? [] : choices(state, item.id);
  const move = actions.includes('move');
  const level = active && item.volume >= 0;
  const status = independent ? 'Playing separately' : deviceStatus(state, item);
  const { stacked, wrap, rowHeight } = deviceRowLayout(width, fontScale);
  const info = (
    <>
      <View style={styles.icon}>
        <Icon name={deviceIcon(item.app)} size={22} color={active ? c.accent : c.iconSoft} />
      </View>
      <View style={styles.name}>
        <Text style={styles.deviceName} numberOfLines={wrap ? 2 : 1} ellipsizeMode={wrap ? 'tail' : 'middle'}>{name}</Text>
        <View style={styles.detail}>
          {active && (state.playing
            ? <Equalizer playing bars={4} height={11} barWidth={2} gap={2} color={c.accent} />
            : <Icon name="pause" size={12} color={c.accent} />)}
          <Text style={[styles.subtitle, active && styles.selected]} numberOfLines={1}>{status}</Text>
        </View>
      </View>
    </>
  );
  const showControls = level || actions.includes('solo') || (independent && stacked);
  const pauseHere = independent && (
    <Button action text="Pause here" label="Pause here, local music only" onPress={() => player.pauseIndependent(state)} />
  );
  return (
    <View style={[styles.device, { minHeight: rowHeight }]}>
      <View style={styles.row}>
        {move ? (
          <Pressable onPress={() => choose('move', item.id)} accessibilityRole="button"
            accessibilityLabel={'Move playback to ' + name}
            accessibilityHint="Plays on this device alone"
            style={({ pressed }) => [styles.target, pressed && styles.pressed]}>
            {info}
          </Pressable>
        ) : (
          <View style={styles.target} accessible accessibilityLabel={name + ', ' + status}
            accessibilityState={{ selected: active, busy: pending }}>
            {info}
          </View>
        )}
        {!stacked && pauseHere}
        {actions.includes('join') && <Button action text="Add" label={'Add ' + name + ' to group'} onPress={() => choose('join', item.id)} />}
        {actions.includes('leave') && <Button action text="Remove" label={'Remove ' + name + ' from group'} onPress={() => choose('leave', item.id)} />}
        {actions.includes('cancel') && <Button action text="Cancel" label={'Cancel connection to ' + name} onPress={() => choose('cancel', item.id)} />}
      </View>
      {showControls && (
        <View style={[styles.controls, stacked && styles.stacked]}>
          {stacked && pauseHere}
          {level && <DeviceVolume key={state.epoch} state={state} item={item} />}
          {actions.includes('solo') && <Button quiet text="Play only here" label={'Play only on ' + name} onPress={() => choose('solo', item.id)} />}
        </View>
      )}
    </View>
  );
}

type PanelProps = { onClose(): void; settings: boolean; onSettings(): void };

function ConnectedDevices({ state, onClose, settings, onSettings }: PanelProps & { state: Live }) {
  const current = usePlayerStore(s => !!s.current);
  const [order, setOrder] = useState(() => deviceOrder(state));
  const ids = deviceOrder(state, order);
  if (ids.length > order.length) setOrder(ids);
  const byId = new Map(state.devices.map(item => [item.id, item]));
  const sending = useRef<Promise<boolean> | null>(null);
  const destination = useRef<string | null>(null);

  useEffect(() => () => { sending.current = null; }, []);

  // Stay on the list for group edits. A confirmed handoff returns to the same player.
  useEffect(() => {
    if (!destination.current || state.move || sending.current) return;
    if (state.outputs.length === 1 && state.outputs[0] === destination.current) onClose();
    destination.current = null;
  }, [state, onClose]);

  const choose = async (op: Choice, id: string) => {
    if (sending.current && op !== 'cancel') return;
    const client = sharedPlayback();
    const task = chooseDevice(client, state, op, id);
    if (!task || !client) return;
    sending.current = task;
    destination.current = null;
    try {
      if (!await task || sending.current !== task || client !== sharedPlayback() || (op !== 'move' && op !== 'solo')) return;
      const live = client.live;
      if (live?.outputs.length === 1 && live.outputs[0] === id) onClose();
      else if (live?.target === id) destination.current = id;
    } finally {
      if (sending.current === task) sending.current = null;
    }
  };
  return (
    <>
      {!state.owner ? (
        <View style={styles.setup}>
          <Text style={styles.caption}>Start music on a device signed in to this account.</Text>
          {current && <Button primary text="Share this queue" onPress={() => void sharedPlayback()?.share()} />}
        </View>
      ) : (
        <Text style={styles.summary} numberOfLines={1} ellipsizeMode="middle" accessibilityLiveRegion="polite">
          {outputStatus(state)}
        </Text>
      )}
      {ids.map(id => {
        const item = byId.get(id);
        return item && <DeviceRow key={id} item={item} state={state} choose={choose} />;
      })}
      {state.devices.length < 2 && <Text style={styles.hint}>Enable Devices on another player signed in to this account.</Text>}
      <Pressable accessibilityRole="button" accessibilityLabel="Device settings" accessibilityState={{ expanded: settings }}
        onPress={onSettings} style={({ pressed }) => [styles.disclosure, pressed && styles.pressed]}>
        <Icon name="settings" size={17} color={c.iconSoft} />
        <Text style={styles.link}>Device settings</Text>
        <Icon name={settings ? 'chevronUp' : 'chevronDown'} size={16} color={c.iconSoft} />
      </Pressable>
      {settings && (
        <View style={styles.settings}>
          {state.owner === state.me && (
            <Button text="Stop sharing" onPress={() => void sharedPlayback()?.command('end')} />
          )}
          <Button text="Disable on this device" onPress={() => player.setDevices(false)} />
        </View>
      )}
    </>
  );
}

export function DevicesPanel({ onClose, settings, onSettings }: PanelProps) {
  const account = useSession(s => s.account?.username);
  const { live: state, enabled, notice } = useDevices();
  const offline = useSettings(s => s.offlineMode);
  return (
    <View>
      <View style={styles.row}>
        <Text style={styles.title} accessibilityRole="header">Devices</Text>
        <Button text="Done" onPress={onClose} />
      </View>
      {offline ? <Text style={styles.caption}>Turn off Offline mode to connect a device.</Text> : !enabled ? (
        <View style={styles.setup}>
          <Text style={styles.caption}>Move music between players signed in as {account} or play on several at once.</Text>
          <Button primary text="Enable on this device" onPress={() => player.setDevices(true)} />
        </View>
      ) : state ? (
        <ConnectedDevices key={state.me} state={state} onClose={onClose} settings={settings} onSettings={onSettings} />
      ) : (
        <Button text="Cancel" onPress={() => player.setDevices(false)} />
      )}
      {!!notice && !state?.move && <Text accessibilityLiveRegion="polite" style={styles.message}>{notice}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  title: { flex: 1, fontFamily: FONTS.semibold, fontSize: 22, color: c.text },
  setup: { gap: spacing.lg, paddingVertical: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  device: { justifyContent: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.hairline },
  target: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 52 },
  name: { flex: 1, minWidth: 0, gap: spacing.xxs },
  deviceName: { ...typography.sheetTitle },
  detail: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  subtitle: { ...typography.rowSubtitle, flexShrink: 1 },
  selected: { color: c.accent },
  icon: { width: 24, alignItems: 'center' },
  controls: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, justifyContent: 'flex-end', minHeight: 48 },
  stacked: { flexDirection: 'column', alignItems: 'stretch', height: 96, gap: 0 },
  button: { minHeight: 48, minWidth: 52, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 4 },
  buttonText: { ...typography.rowTitleLarge, color: c.accent },
  action: { ...typography.rowTitle, color: c.accent, paddingVertical: 5, paddingHorizontal: 10,
    borderRadius: radii.sm, overflow: 'hidden', backgroundColor: 'rgba(255,255,255,0.085)' },
  primary: { backgroundColor: c.accent, borderRadius: radii.pill, paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  quiet: { ...typography.rowTitle, color: c.textSecondary },
  dark: { color: colors.bg },
  caption: { ...typography.caption, color: c.textSecondary, lineHeight: 19, paddingBottom: spacing.xs },
  summary: { ...typography.rowTitle, color: c.textSecondary, paddingBottom: spacing.xs },
  hint: { ...typography.caption, color: c.textSecondary, lineHeight: 19, paddingVertical: spacing.md },
  message: { ...typography.body, color: c.accent, paddingVertical: spacing.sm },
  pressed: { opacity: 0.6 },
  disclosure: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  link: { ...typography.rowTitle, flex: 1, color: c.textSecondary },
  settings: { paddingBottom: spacing.sm },
});
