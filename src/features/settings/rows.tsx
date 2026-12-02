// Settings building blocks: header, titled group card, value row, switch, select (option sheet) and
// note. Every settings page (directory and sections) is built from these so the pages share one look:
// 16 pt margins, 18 pt section-title group headers, 14 pt Medium labels, 13 pt grey values, trailing
// glyphs aligned by their visible stroke. Presentational only: props in, callbacks out.

import { Children, Fragment, isValidElement, useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useReducedMotion } from 'react-native-reanimated';

import { OptionSheet } from '@/features/library/OptionSheet';
import { AppText, Icon, PageHeader, colors, defaultStroke, glyphInk, haptics, isLargeText, radii, spacing, type IconName } from '@/ui';
import { useColorTheme } from '@/ui/theme';

import { optionKey, optionLabel, type Option } from './logic';

const M = spacing.margin;
/** Leading row icon and its gap to the text; separators start where the text does. */
const ICON = 20;
const TEXT_INSET = ICON + spacing.rowLead;
/**
 * The trailing chevron's box is pulled by its empty sides (~6 pt each at 18 pt), so its stroke ends on the row's
 * 16 pt padding like a switch or value, and the value → chevron gap reads as the row gap.
 */
const CHEVRON = 18;
const CHEVRON_SIDE = glyphInk('chevronRight', 'right', CHEVRON, defaultStroke(CHEVRON));

// ---------------------------------------------------------------------------
// Header

/** The shared pushed-page header: back chevron stroke on the gutter, 28 pt title, titleGap before the first group. */
export function SettingsHeader({ title, onBack, right }: { title: string; onBack?: () => void; right?: ReactNode }) {
  return <PageHeader title={title} onBack={onBack} right={right} />;
}

// ---------------------------------------------------------------------------
// Body

/**
 * Page content under SettingsHeader. Groups space themselves from below; this cancels the last group's gap so the
 * final card or footnote clears the dock by the same measured inset as every other screen.
 */
export function SettingsBody({ children }: { children: ReactNode }) {
  return <View style={styles.body}>{children}</View>;
}

// ---------------------------------------------------------------------------
// Group

/** Titled card of rows separated by hairlines; `footer` renders a note under the card. */
export function SettingsGroup({
  title,
  footer,
  children,
  style,
}: {
  title?: string;
  footer?: ReactNode;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const items = Children.toArray(children).filter(isValidElement);
  return (
    <View style={[styles.group, style]}>
      {title ? (
        <AppText variant="sectionTitle" accessibilityRole="header" style={styles.groupTitle}>
          {title}
        </AppText>
      ) : null}
      {items.length ? (
        <View style={styles.card}>
          {items.map((child, i) => (
            <Fragment key={child.key ?? i}>
              {i > 0 ? <View style={[styles.divider, hasIcon(items[i - 1]) && hasIcon(child) && styles.dividerText]} /> : null}
              {child}
            </Fragment>
          ))}
        </View>
      ) : null}
      {typeof footer === 'string' ? <SettingsNote>{footer}</SettingsNote> : footer}
    </View>
  );
}

/** Rows passed with a leading `icon` (SettingsRow, SettingsSwitch, SettingsSelect). */
function hasIcon(el: ReactNode): boolean {
  return isValidElement<{ icon?: unknown }>(el) && !!el.props.icon;
}

// ---------------------------------------------------------------------------
// Row

export interface SettingsRowProps {
  icon?: IconName;
  label: string;
  /** One useful value (prior-art f.2). */
  value?: string | null;
  /**
   * 'end' = trailing grey value (default); 'below' = under the label (long values such as URLs). At large text a
   * trailing value also moves below, so it cannot squeeze the label into breaking mid-word ("Download / s").
   */
  valuePosition?: 'end' | 'below';
  /** Short explanation of the effect under the label. */
  description?: string;
  onPress?: () => void;
  onLongPress?: () => void;
  /** Trailing chevron; defaults to true for pressable, non-destructive rows. */
  chevron?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  /** Shows a spinner in place of the chevron and blocks presses. */
  busy?: boolean;
  /**
   * Let the value be selected/copied (server URL, versions). Android cannot ellipsize selectable text (it cuts it off
   * mid-glyph instead), so selectable values wrap in full rather than being clamped.
   */
  selectable?: boolean;
  /** Replaces the value/chevron area. */
  right?: ReactNode;
  accessibilityHint?: string;
  testID?: string;
}

export function SettingsRow({
  icon,
  label,
  value,
  valuePosition = 'end',
  description,
  onPress,
  onLongPress,
  chevron,
  destructive,
  disabled,
  busy,
  selectable,
  right,
  accessibilityHint,
  testID,
}: SettingsRowProps) {
  const pressable = !!(onPress || onLongPress);
  const showChevron = chevron ?? (pressable && !destructive);
  const labelColor = destructive ? colors.danger : colors.textPrimary;
  const largeText = isLargeText(useWindowDimensions().fontScale);
  const below = !!value && (valuePosition === 'below' || (largeText && !right));
  const content = (
    <>
      {icon ? <Icon name={icon} size={ICON} color={destructive ? colors.danger : colors.iconSecondary} /> : null}
      <View style={styles.texts}>
        <AppText variant="rowTitle" color={labelColor} numberOfLines={2}>
          {label}
        </AppText>
        {below ? (
          <AppText variant="caption" selectable={selectable} numberOfLines={selectable ? undefined : 3} style={styles.below}>
            {value}
          </AppText>
        ) : null}
        {description ? (
          <AppText variant="caption" style={styles.below}>
            {description}
          </AppText>
        ) : null}
      </View>
      {right ??
        (value && !below ? (
          <AppText variant="caption" selectable={selectable} numberOfLines={selectable ? undefined : 1} style={styles.value}>
            {value}
          </AppText>
        ) : null)}
      {busy ? (
        <ActivityIndicator size="small" color={colors.iconSecondary} />
      ) : showChevron ? (
        <View style={styles.chevron}>
          <Icon name="chevronRight" size={CHEVRON} color={colors.iconTertiary} />
        </View>
      ) : null}
    </>
  );
  const a11yLabel = value ? `${label}, ${value}` : label;
  if (!pressable) {
    return (
      <View style={[styles.row, disabled && styles.disabled]} accessible accessibilityLabel={a11yLabel} testID={testID}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled || busy}
      accessibilityRole="button"
      accessibilityLabel={a11yLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!disabled, busy: !!busy }}
      testID={testID}
      style={({ pressed }) => [styles.row, pressed && styles.pressed, disabled && styles.disabled]}
    >
      {content}
    </Pressable>
  );
}

// ---------------------------------------------------------------------------
// Switch

const TRACK_W = 46;
const TRACK_H = 28;
const THUMB = 22;
const THUMB_INSET = (TRACK_H - THUMB) / 2;

/** Pink-track toggle drawn in the app's own style (no platform switch look). */
export function Toggle({ value, disabled }: { value: boolean; disabled?: boolean }) {
  const theme = useColorTheme();
  const reduced = useReducedMotion();
  const duration = reduced ? 0 : 160;
  return (
    <Animated.View
      style={[
        styles.track,
        {
          backgroundColor: value ? theme.selectedFill : 'rgba(255,255,255,0.16)',
          transitionProperty: 'backgroundColor',
          transitionDuration: duration,
        },
        disabled && styles.disabled,
      ]}
    >
      <Animated.View
        style={[
          styles.thumb,
          {
            transform: [{ translateX: value ? TRACK_W - THUMB - THUMB_INSET * 2 : 0 }],
            transitionProperty: 'transform',
            transitionDuration: duration,
            transitionTimingFunction: 'ease-out',
          },
        ]}
      />
    </Animated.View>
  );
}

export function SettingsSwitch({
  icon,
  label,
  description,
  value,
  onChange,
  disabled,
  testID,
}: {
  icon?: IconName;
  label: string;
  description?: string;
  value: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  testID?: string;
}) {
  return (
    <Pressable
      onPress={() => {
        haptics.selection();
        onChange(!value);
      }}
      disabled={disabled}
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityHint={description}
      accessibilityState={{ checked: value, disabled: !!disabled }}
      testID={testID}
      style={({ pressed }) => [styles.row, pressed && styles.pressed, disabled && styles.disabled]}
    >
      {icon ? <Icon name={icon} size={ICON} color={colors.iconSecondary} /> : null}
      <View style={styles.texts}>
        <AppText variant="rowTitle" numberOfLines={2}>
          {label}
        </AppText>
        {description ? (
          <AppText variant="caption" style={styles.below}>
            {description}
          </AppText>
        ) : null}
      </View>
      <Toggle value={value} />
    </Pressable>
  );
}

// ---------------------------------------------------------------------------
// Select

/** Row showing the current option label; opens an option sheet to pick another. */
export function SettingsSelect<T>({
  icon,
  label,
  description,
  options,
  value,
  onChange,
  sheetTitle,
  valueLabel,
  disabled,
  testID,
}: {
  icon?: IconName;
  label: string;
  description?: string;
  options: readonly Option<T>[];
  value: T;
  onChange: (next: T) => void;
  sheetTitle?: string;
  /** Overrides the shown value (e.g. a custom value not in `options`). */
  valueLabel?: string;
  disabled?: boolean;
  testID?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <SettingsRow
        icon={icon}
        label={label}
        description={description}
        value={valueLabel ?? optionLabel(options, value)}
        onPress={() => setOpen(true)}
        disabled={disabled}
        accessibilityHint="Opens a list of choices"
        testID={testID}
      />
      <OptionSheet
        visible={open}
        title={sheetTitle ?? label}
        onClose={() => setOpen(false)}
        sections={[
          {
            options: options.map((o) => ({
              key: optionKey(o.value),
              label: o.label,
              description: o.description,
              selected: Object.is(o.value, value),
              onSelect: () => {
                if (!Object.is(o.value, value)) onChange(o.value);
              },
            })),
          },
        ]}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// Note

/** Small explanatory or status line under a group (errors persist; they never auto-dismiss). */
export function SettingsNote({
  children,
  tone = 'default',
  style,
}: {
  children: ReactNode;
  tone?: 'default' | 'danger';
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.note, style]} accessibilityLiveRegion={tone === 'danger' ? 'polite' : 'none'}>
      <AppText variant="caption" color={tone === 'danger' ? colors.danger : colors.textTertiary}>
        {children}
      </AppText>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Hooks

/** Current time, refreshed every `intervalMs` (relative labels such as "Synced 5 min ago"). */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

const styles = StyleSheet.create({
  body: { marginBottom: -spacing.sectionGap },
  // Groups space themselves from below, so the first one sits titleGap under the page title.
  group: { marginBottom: spacing.sectionGap },
  groupTitle: { paddingHorizontal: M, marginBottom: spacing.sectionContent },
  card: {
    marginHorizontal: M,
    borderRadius: radii.lg,
    backgroundColor: colors.fillSubtle,
    overflow: 'hidden',
  },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.hairline, marginLeft: spacing.lg },
  dividerText: { marginLeft: spacing.lg + TEXT_INSET },
  row: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    // 16 above/below the text: a one-line row (52 min) and a described row then start their label at the same depth.
    paddingVertical: spacing.lg,
    gap: spacing.rowLead,
  },
  texts: { flex: 1, minWidth: 0 },
  below: { marginTop: spacing.textPair },
  value: { maxWidth: '50%', textAlign: 'right' },
  chevron: { marginHorizontal: -CHEVRON_SIDE },
  pressed: { backgroundColor: colors.fillPressed },
  disabled: { opacity: 0.4 },
  track: { width: TRACK_W, height: TRACK_H, borderRadius: TRACK_H / 2, padding: THUMB_INSET },
  thumb: { width: THUMB, height: THUMB, borderRadius: THUMB / 2, backgroundColor: '#FFFFFF' },
  note: { marginHorizontal: M, marginTop: spacing.sm },
});
