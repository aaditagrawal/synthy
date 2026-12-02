import { useThemeGradients } from '@/ui/theme';
// Screen-level building blocks shared by the browse screens (search, library, details, settings,
// downloads). This is a thin adapter over the app design system in src/ui: every export keeps its
// original name and props (sibling screens import them), but renders the shared '@/ui' component
// wherever one exists. Local implementations remain only where src/ui has no equivalent or lacks a
// needed prop.

import { LinearGradient } from 'expo-linear-gradient';
import { memo, useEffect, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  View,
  useWindowDimensions,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';

import {
  AppText,
  EmptyState as UiEmptyState,
  ExplicitBadge as UiExplicitBadge,
  GhostButton as UiGhostButton,
  GlowBackground,
  GradientButton as UiGradientButton,
  ICON_NAMES,
  PageHeader,
  ProgressBar as UiProgressBar,
  SectionHeader,
  Touchable,
  colors,
  linesForScale,
  metrics,
  palette,
  radii,
  spacing,
  useBottomInset as useUiBottomInset,
  type IconName,
  type TypographyRole,
} from '@/ui';

export { Cover, useArt, useArtSource, useCoverSource, useImageSource, type ArtSource } from './browse-artwork';

export { ChipRow, SearchInput, type ChipItem } from './browse-filters';

export const C = {
  bg: colors.bg,
  text: colors.text,
  textPrimary: colors.textPrimary,
  textStrong: colors.textSection,
  textSecondary: colors.textTertiary,
  textMuted: colors.textSecondary,
  textTertiary: colors.textDisabled,
  surface: colors.fillChip,
  surfacePressed: colors.fillButton,
  surfaceSolid: colors.surface,
  sheet: colors.sheet,
  divider: colors.hairline,
  placeholder: colors.textSecondary,
  icon: colors.icon,
  iconMuted: colors.iconTertiary,
  accent: palette.pink,
  magenta: palette.magenta,
  violet: palette.violet,
  blue: palette.blue,
  orchid: palette.orchid,
  danger: colors.danger,
  success: colors.success,
  badge: colors.explicitBg,
  badgeText: colors.explicitFg,
} as const;

export const M = spacing.margin; // screen margin
/** Minimum touch target (dp/pt) for every control on these screens (parity W25). */
export const MIN_TARGET = 48;
/** Text buttons ("Retry", "Clear all") keep their look; the invisible target reaches 48 pt. */
const TEXT_SLOP = { top: 16, bottom: 16, left: 12, right: 20 } as const;
export const GUTTER = spacing.gutter;

/**
 * Vertical rhythm of the browse screens (ui-spacing-r1): 24 pt of air above a section title and 12 pt from the
 * title to its content. SongRow / ArtistRow carry `rowPadding` above and below, so gaps next to rows subtract it.
 */
export const RHYTHM = {
  /** Section title margin after non-row content (cards, chips, grids without trailing margin). */
  sectionTop: spacing.sectionGap,
  /** Section title margin after a row list. */
  sectionTopAfterRows: spacing.sectionGap - spacing.rowPadding,
  /** Title → first row of a list. */
  titleToRows: spacing.sectionContent - spacing.rowPadding,
  /** Title → grid / carousel / card. */
  titleToBlock: spacing.sectionContent,
} as const;
export const ROW_HEIGHT = metrics.songRowHeight.large;

/** Wall-clock time that re-renders every `intervalMs` (relative labels such as "Today" or "2 min ago"). */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

/** Bottom space so content clears the floating mini player + tab bar. */
export function useBottomInset(): number {
  return useUiBottomInset('chrome');
}

const ICONS = new Set<string>(ICON_NAMES);

function asIconName(icon: ReactNode): IconName | null {
  return typeof icon === 'string' && ICONS.has(icon) ? (icon as IconName) : null;
}

// ---------------------------------------------------------------------------
// Text

const ROLE: Record<TxtVariantKey, TypographyRole> = {
  title: 'screenTitle',
  hero: 'display',
  section: 'sectionTitle',
  sheetTitle: 'sheetTitle',
  cardTitle: 'cardTitle',
  rowTitle: 'rowTitle',
  rowTitleLarge: 'rowTitleLarge',
  rowSubtitle: 'rowSubtitle',
  rowMeta: 'rowMeta',
  body: 'body',
  caption: 'caption',
  action: 'seeAll',
  chip: 'chip',
  button: 'button',
  tile: 'tileLabel',
  emptyTitle: 'emptyTitle',
  emptyBody: 'emptyBody',
  link: 'link',
};

type TxtVariantKey =
  | 'title'
  | 'hero'
  | 'section'
  | 'sheetTitle'
  | 'cardTitle'
  | 'rowTitle'
  | 'rowTitleLarge'
  | 'rowSubtitle'
  | 'rowMeta'
  | 'body'
  | 'caption'
  | 'action'
  | 'chip'
  | 'button'
  | 'tile'
  | 'emptyTitle'
  | 'emptyBody'
  | 'link';

export type TxtVariant = TxtVariantKey;

const HERO: TextStyle = { fontSize: 26, lineHeight: 32 };

export function Txt({
  variant = 'body',
  color,
  style,
  numberOfLines,
  children,
  selectable,
  accessibilityRole,
}: {
  variant?: TxtVariant;
  color?: string;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
  children: ReactNode;
  selectable?: boolean;
  accessibilityRole?: 'header' | 'text';
}) {
  // Text follows the OS size without a ceiling; at large sizes clamped text gets one more line so long
  // names stay readable instead of being cut (parity W25).
  const fontScale = useWindowDimensions().fontScale;
  const lines = numberOfLines ? linesForScale(fontScale, numberOfLines, numberOfLines + 1) : undefined;
  return (
    <AppText
      variant={ROLE[variant]}
      color={color}
      style={variant === 'hero' ? [HERO, style] : style}
      numberOfLines={lines}
      selectable={selectable}
      accessibilityRole={accessibilityRole}
    >
      {children}
    </AppText>
  );
}

// ---------------------------------------------------------------------------
// Background + frame

/** The shared soft top glow (src/ui GlowBackground), fixed to the screen top. */
export const Glow = memo(function Glow({ height }: { height?: number }) {
  return <GlowBackground variant="soft" height={height} />;
});

export function ScreenFrame({ children, glow = true, style }: { children: ReactNode; glow?: boolean; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[styles.frame, style]}>
      <GlowBackground variant={glow ? 'soft' : 'none'} />
      {children}
    </View>
  );
}

/**
 * Back row for pushed screens: the shared src/ui PageHeader (ui-spacing-r1 library-1), so Browse, History,
 * Bookmarks, Downloads and the detail overlays put the back chevron and title where Settings does. `heading` is the
 * 28 pt page title; `title` a compact centred caption. Without a heading the row is an overlay and owns no gap below.
 */
export function TopBar({ onBack, title, heading, right }: { onBack: () => void; title?: string; heading?: string; right?: ReactNode }) {
  return <PageHeader title={heading} compactTitle={title} onBack={onBack} right={right} safeTop bottomGap={heading ? spacing.titleGap : 0} />;
}

// ---------------------------------------------------------------------------
// Controls

/**
 * Round icon target that renders arbitrary children (custom glyphs, filled hearts, spinners).
 * src/ui IconButton only takes an icon name, so this stays a Touchable with the same 44 pt target.
 */
export function IconBtn({
  label,
  onPress,
  children,
  size = 44,
  disabled,
  style,
}: {
  label: string;
  onPress?: () => void;
  children: ReactNode;
  size?: number;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Touchable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      hitSlop={Math.max(0, Math.ceil((MIN_TARGET - size) / 2))}
      disabled={disabled}
      onPress={onPress}
      style={[{ width: size, height: size, borderRadius: size / 2 }, styles.iconBtn, style]}
    >
      {children}
    </Touchable>
  );
}

/**
 * Primary gradient pill. Uses src/ui GradientButton when the icon is absent or an '@/ui' icon name;
 * a custom icon node falls back to the local pill (src/ui GradientButton has no `leading` slot).
 */
export function GradientButton({
  label,
  icon,
  onPress,
  disabled,
  loading,
  style,
}: {
  label: string;
  icon?: ReactNode;
  onPress: () => void;
  disabled?: boolean;
  loading?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const gradients = useThemeGradients();
  const named = asIconName(icon);
  if (icon == null || named) {
    return <UiGradientButton label={label} icon={named ?? undefined} onPress={onPress} disabled={disabled} loading={loading} style={style} />;
  }
  return (
    <Touchable
      feedback="scale"
      haptic="tap"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled, busy: !!loading }}
      disabled={disabled}
      onPress={loading ? undefined : onPress}
      style={[styles.buttonBase, style]}
    >
      <LinearGradient colors={gradients.button.colors} start={gradients.button.start} end={gradients.button.end} style={StyleSheet.absoluteFill} />
      {loading ? <ActivityIndicator color={C.text} size="small" /> : icon}
      <Txt variant="button" numberOfLines={1}>
        {label}
      </Txt>
    </Touchable>
  );
}

export function GhostButton({
  label,
  icon,
  onPress,
  disabled,
  loading,
  tone = 'default',
  style,
}: {
  label: string;
  icon?: ReactNode;
  onPress: () => void;
  disabled?: boolean;
  loading?: boolean;
  tone?: 'default' | 'danger';
  style?: StyleProp<ViewStyle>;
}) {
  const named = asIconName(icon);
  return (
    <UiGhostButton
      label={label}
      icon={named ?? undefined}
      leading={named ? undefined : icon}
      onPress={onPress}
      disabled={disabled}
      loading={loading}
      tone={tone === 'danger' ? 'danger' : 'ghost'}
      style={style}
    />
  );
}

export function ExplicitBadge() {
  return <UiExplicitBadge />;
}

// ---------------------------------------------------------------------------
// Sections + states

/** Grey text button for a top bar or header ("Edit", "Done", "Clear"), with a 48 pt touch target. */
export function TextAction({
  label,
  onPress,
  accessibilityLabel,
  active,
  busy,
  disabled,
  style,
}: {
  label: string;
  onPress: () => void;
  accessibilityLabel?: string;
  /** Pink while a mode it toggles is on (e.g. "Done" while editing). */
  active?: boolean;
  busy?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: !!disabled, busy: !!busy }}
      onPress={onPress}
      disabled={disabled || busy}
      hitSlop={TEXT_SLOP}
      style={[styles.textAction, disabled && styles.textActionDisabled, style]}
    >
      <Txt variant="action" color={active ? C.accent : undefined}>
        {label}
      </Txt>
    </Touchable>
  );
}

export function SectionTitle({
  title,
  action,
  right,
  style,
}: {
  title: string;
  action?: { label: string; onPress: () => void; icon?: IconName };
  right?: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  if (!right) {
    return (
      <SectionHeader
        title={title}
        actionLabel={action?.label}
        onAction={action?.onPress}
        actionIcon={action?.icon}
        style={[styles.section, style]}
      />
    );
  }
  // A custom trailing node has no slot in src/ui SectionHeader; same row metrics, local layout.
  return (
    <View style={[styles.section, styles.sectionRow, style]}>
      <Txt variant="section" numberOfLines={1} accessibilityRole="header" style={styles.flex}>
        {title}
      </Txt>
      {action ? (
        <Touchable accessibilityRole="button" accessibilityLabel={action.label} onPress={action.onPress} hitSlop={TEXT_SLOP}>
          <Txt variant="action">{action.label}</Txt>
        </Touchable>
      ) : null}
      {right}
    </View>
  );
}

/**
 * Honest empty state (src/ui EmptyState). The action renders as the ghost button these screens use
 * for recovery ("Retry", "Add songs"), so it never competes with the screen's primary Play action.
 */
export function EmptyState({
  title,
  body,
  action,
  style,
}: {
  title: string;
  body?: string;
  action?: { label: string; onPress: () => void };
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <UiEmptyState
      title={title}
      message={body}
      secondaryLabel={action?.label}
      onSecondary={action?.onPress}
      compact
      style={style}
    />
  );
}

/** Persistent error line with a recovery action (errors never auto-dismiss). */
export function ErrorLine({ message, onRetry, retryLabel = 'Retry' }: { message: string; onRetry?: () => void; retryLabel?: string }) {
  return (
    <View style={styles.errorLine} accessibilityLiveRegion="polite">
      <Txt variant="caption" color={C.danger} style={styles.flex}>
        {message}
      </Txt>
      {onRetry ? (
        <Touchable accessibilityRole="button" accessibilityLabel={retryLabel} onPress={onRetry} hitSlop={TEXT_SLOP}>
          <Txt variant="action" color={C.text}>
            {retryLabel}
          </Txt>
        </Touchable>
      ) : null}
    </View>
  );
}

export function Loading({ style }: { style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[styles.loading, style]} accessibilityLabel="Loading">
      <ActivityIndicator color={C.textSecondary} />
    </View>
  );
}

/** Determinate bar (src/ui ProgressBar, brand gradient); `null` shows an empty track. */
export function ProgressBar({ value, height = 4, style }: { value: number | null; height?: number; style?: StyleProp<ViewStyle> }) {
  const v = value == null ? 0 : Math.max(0, Math.min(1, value));
  return <UiProgressBar progress={v} height={height} gradient style={style} accessibilityLabel={`${Math.round(v * 100)} percent`} />;
}

const styles = StyleSheet.create({
  frame: { flex: 1, backgroundColor: C.bg },
  flex: { flex: 1 },
  // No right padding: the label itself ends on the gutter; TEXT_SLOP keeps the target 48 pt wide.
  textAction: { paddingLeft: spacing.sm, minHeight: 44, justifyContent: 'center' },
  textActionDisabled: { opacity: 0.4 },
  iconBtn: { alignItems: 'center', justifyContent: 'center' },
  buttonBase: {
    height: metrics.buttonHeight,
    borderRadius: metrics.buttonHeight / 2,
    paddingHorizontal: spacing.xl,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    overflow: 'hidden',
  },
  // No 44 pt minHeight: it hid 10 pt above and below every title (L03). Actions keep 48 pt targets via hitSlop.
  section: { paddingHorizontal: M },
  sectionRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 24 },
  errorLine: {
    marginHorizontal: M,
    marginVertical: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.card,
    backgroundColor: 'rgba(255,107,122,0.1)',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  loading: { paddingVertical: spacing.xxxl, alignItems: 'center' },
});
