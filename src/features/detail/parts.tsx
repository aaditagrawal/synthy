// Shared pieces of the detail screens (album / artist / playlist / genre / liked): hero with a
// soft cover glow, meta line, action row (Play, Shuffle, Like, Download, ⋯) and disc headers.

import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import ArrowDownToLine from 'lucide-react-native/icons/arrow-down-to-line';
import CircleCheck from 'lucide-react-native/icons/circle-check';
import Ellipsis from 'lucide-react-native/icons/ellipsis';
import Heart from 'lucide-react-native/icons/heart';
import LoaderCircle from 'lucide-react-native/icons/loader-circle';
import Play from 'lucide-react-native/icons/play';
import Shuffle from 'lucide-react-native/icons/shuffle';
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { friendlyMessage, isSubsonicError } from '@/api/errors';
import type { SongRow } from '@/db/types';
import { downloadsSupported } from '@/downloads';
import { toggleLike, useLikePending, useLiked } from '@/features/actions';
import { confirmAction } from '@/features/actions/confirm';
import { C, Cover, EmptyState, ErrorLine, GradientButton, IconBtn, Loading, M, RHYTHM, ScreenFrame, TopBar, Txt, useArt } from '@/features/library/kit';
import { goBack } from '@/features/library/nav';
import { songRowsToMixTracks, mixtapeShuffle } from '@/mixes';
import { showToast } from '@/state/ui';
import { GlowBackground, PAGE_HEADER_MIN_HEIGHT } from '@/ui';
import { colors, radii, spacing } from '@/ui/tokens';

import { biographyNeedsToggle, collectionDownloadLabel, collectionDownloadPhase, discHeaderLabel, downloadToggleAction } from './logic';

/** Mixtape shuffle order (uniform weights + artist/album spacing) for a collection. */
export function mixtapeOrder(songs: readonly SongRow[]): string[] {
  return mixtapeShuffle(songRowsToMixTracks(songs)).map((t) => t.id);
}

/** User-facing text for a failed action: honest server copy, else the thrown message, else `fallback`. */
export function errorText(e: unknown, fallback: string): string {
  if (isSubsonicError(e)) return friendlyMessage(e);
  if (e instanceof Error && e.message) return e.message;
  return fallback;
}

/** Runs an action and surfaces a failure as an error toast (never pretends success). */
export async function runOrToast(fn: () => Promise<unknown>, fallback: string): Promise<boolean> {
  try {
    await fn();
    return true;
  } catch (e) {
    showToast({ message: errorText(e, fallback), kind: 'error' });
    return false;
  }
}

/**
 * The Synthy soft top glow (src/ui GlowBackground) tinted by a blurred, faded copy of the
 * artwork, fading into the #181818 base below the hero.
 */
export function CoverGlow({ coverArt, uri, height }: { coverArt?: string | null; uri?: string | null; height: number }) {
  const { width } = useWindowDimensions();
  // Same source policy as the hero cover (saved art, else remote online / cached file offline).
  const art = useArt(coverArt, uri, 120);
  const source = art.localUri ? { uri: art.localUri } : art.uri ? { uri: art.uri, cacheKey: art.cacheKey ?? undefined } : null;
  return (
    <View pointerEvents="none" style={[styles.glow, { height }]}>
      <GlowBackground variant="soft" width={width} height={height} style={StyleSheet.absoluteFill} />
      {source ? <Image source={source} blurRadius={60} style={[StyleSheet.absoluteFill, { opacity: 0.45 }]} contentFit="cover" /> : null}
      <LinearGradient
        colors={['rgba(24,24,24,0)', 'rgba(24,24,24,0.5)', colors.bg]}
        locations={[0, 0.6, 1]}
        style={StyleSheet.absoluteFill}
      />
    </View>
  );
}

/** Artwork starts under the overlaid PageHeader row (page top + its 52 pt minimum height). */
const HERO_TOP = spacing.pageTop + PAGE_HEADER_MIN_HEIGHT;

export function DetailHero({
  coverArt,
  uri,
  round,
  title,
  subtitle,
  onSubtitle,
  meta,
  badges,
  art,
  children,
}: {
  /** Custom artwork (e.g. the Liked Songs tile) instead of a cover image. */
  art?: (size: number) => ReactNode;
  coverArt?: string | null;
  uri?: string | null;
  round?: boolean;
  title: string;
  subtitle?: string;
  onSubtitle?: () => void;
  meta?: string;
  badges?: string[];
  children?: ReactNode;
}) {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const size = Math.min(round ? 200 : 240, width - M * 4);
  return (
    <View style={{ paddingTop: insets.top + HERO_TOP }}>
      <CoverGlow coverArt={coverArt} uri={uri} height={insets.top + HERO_TOP + size + 160} />
      <View style={styles.coverWrap}>
        {art ? art(size) : <Cover coverArt={coverArt} uri={uri} size={size} round={round} radius={radii.card} style={styles.coverShadow} />}
      </View>
      <View style={styles.heroText}>
        <Txt variant="hero" numberOfLines={3} style={styles.centered} accessibilityRole="header">
          {title}
        </Txt>
        {subtitle ? (
          onSubtitle ? (
            <Pressable accessibilityRole="link" onPress={onSubtitle} hitSlop={8}>
              <Txt variant="cardTitle" color={C.accent} numberOfLines={1} style={styles.subtitle}>
                {subtitle}
              </Txt>
            </Pressable>
          ) : (
            <Txt variant="cardTitle" color={C.textMuted} numberOfLines={1} style={styles.subtitle}>
              {subtitle}
            </Txt>
          )
        ) : null}
        {meta ? (
          // Meta groups with the subtitle (xs); without one it follows the title at the subtitle gap.
          <Txt variant="caption" numberOfLines={2} style={[styles.centered, { marginTop: subtitle ? spacing.xs : spacing.sm }]}>
            {meta}
          </Txt>
        ) : null}
        {badges && badges.length > 0 ? (
          <View style={styles.badges}>
            {badges.map((b) => (
              <View key={b} style={styles.badge}>
                <Txt variant="caption" color={C.text}>
                  {b}
                </Txt>
              </View>
            ))}
          </View>
        ) : null}
      </View>
      {children}
    </View>
  );
}

export interface DownloadToggleState {
  pinned: boolean;
  ready: number;
  total: number;
  downloading: boolean;
}

const ROUND = 48;
const ACTION_GAP = spacing.md;
/** Narrowest Play pill that still reads at the current text size. */
const PLAY_MIN = 120;

export function ActionRow({
  onPlay,
  onShuffle,
  like,
  download,
  onMore,
  disabled,
  extra,
}: {
  onPlay: () => void;
  onShuffle?: () => void;
  like?: { kind: 'song' | 'album' | 'artist' | 'playlist'; id: string; known: boolean; label?: [string, string] };
  download?: { state: DownloadToggleState; onToggle: () => void };
  onMore?: () => void;
  disabled?: boolean;
  extra?: ReactNode;
}) {
  const { width, fontScale } = useWindowDimensions();
  const showDownload = !!download && downloadsSupported;
  const rounds = [onShuffle, like, showDownload, extra, onMore].filter(Boolean).length;
  // 320 dp screens or large text: Play gets its own full-width row instead of being squeezed (W25).
  const playMin = PLAY_MIN * Math.max(1, Math.min(fontScale, 2));
  const stacked = width - M * 2 - rounds * (ROUND + ACTION_GAP) < playMin;
  const play = (
    <GradientButton
      label="Play"
      icon={<Play size={18} color="#FFFFFF" fill="#FFFFFF" strokeWidth={0} />}
      onPress={onPlay}
      disabled={disabled}
      style={stacked ? undefined : { flex: 1 }}
    />
  );
  const buttons = (
    <>
      {onShuffle ? (
        <RoundButton label="Shuffle" onPress={onShuffle} disabled={disabled}>
          <Shuffle size={20} color={C.text} strokeWidth={2} />
        </RoundButton>
      ) : null}
      {like ? <LikeButton {...like} /> : null}
      {showDownload && download ? <DownloadButton state={download.state} onToggle={download.onToggle} /> : null}
      {extra}
      {onMore ? (
        <RoundButton label="More options" onPress={onMore}>
          <Ellipsis size={20} color={C.text} strokeWidth={2} />
        </RoundButton>
      ) : null}
    </>
  );
  if (stacked) {
    return (
      <View style={styles.actionsStacked}>
        {play}
        <View style={styles.actionButtons}>{buttons}</View>
      </View>
    );
  }
  return (
    <View style={styles.actions}>
      {play}
      {buttons}
    </View>
  );
}

export function RoundButton({ label, onPress, children, disabled }: { label: string; onPress: () => void; children: ReactNode; disabled?: boolean }) {
  return (
    <IconBtn label={label} onPress={onPress} disabled={disabled} size={ROUND} style={{ backgroundColor: colors.fillButton }}>
      {children}
    </IconBtn>
  );
}

function LikeButton({ kind, id, known, label }: { kind: 'song' | 'album' | 'artist' | 'playlist'; id: string; known: boolean; label?: [string, string] }) {
  const liked = useLiked(kind, id, known);
  const pending = useLikePending(kind, id);
  const [onLabel, offLabel] = label ?? ['Unlike', 'Like'];
  return (
    <RoundButton label={pending ? 'Saving' : liked ? onLabel : offLabel} onPress={() => void toggleLike(kind, id, known)} disabled={pending}>
      <Heart size={20} color={liked ? C.accent : C.text} fill={liked ? C.accent : 'transparent'} strokeWidth={liked ? 0 : 2} />
    </RoundButton>
  );
}

function DownloadButton({ state, onToggle }: { state: DownloadToggleState; onToggle: () => void }) {
  const phase = collectionDownloadPhase(state);
  const label = collectionDownloadLabel(state);
  return (
    <RoundButton label={label} onPress={onToggle}>
      {phase === 'complete' ? (
        <CircleCheck size={20} color={C.accent} strokeWidth={2} />
      ) : phase === 'downloading' ? (
        <LoaderCircle size={20} color={C.accent} strokeWidth={2} />
      ) : (
        <ArrowDownToLine size={20} color={phase === 'partial' ? C.accent : C.text} strokeWidth={2} />
      )}
    </RoundButton>
  );
}

/**
 * Pins an unpinned collection for offline use (it then follows the collection's changes); a pinned
 * one asks before removing its saved copies (prior-art c.2 "Remove download?" with Keep / Remove).
 * Failures are shown as a toast.
 */
export async function toggleCollectionDownload(
  state: DownloadToggleState,
  pin: () => Promise<void>,
  unpin: (removeFiles: boolean) => Promise<void>,
): Promise<void> {
  if (downloadToggleAction(state) === 'pin') {
    await runOrToast(pin, 'Could not start the download.');
    return;
  }
  const ok = await confirmAction({
    title: 'Remove downloads?',
    message: 'The saved copies on this device are deleted. Your library is not changed.',
    confirm: 'Remove',
    cancel: 'Keep',
    destructive: true,
  });
  if (ok) await runOrToast(() => unpin(true), 'Could not remove the downloads.');
}

/**
 * Full-screen state for a detail page whose item is not in the local library yet: loading while the
 * server is asked, an honest offline note, the server error with Retry, or "not found".
 */
export function DetailMissing({
  noun,
  loading,
  offline,
  error,
  onRetry,
}: {
  noun: 'album' | 'artist' | 'playlist';
  loading: boolean;
  offline: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  const Noun = noun.charAt(0).toUpperCase() + noun.slice(1);
  return (
    <ScreenFrame>
      <TopBar onBack={goBack} />
      {loading ? (
        <Loading />
      ) : offline ? (
        <EmptyState title="You're offline" body={`This ${noun} is not saved on this device. Connect to open it.`} />
      ) : error ? (
        <ErrorLine message={error} onRetry={onRetry} />
      ) : (
        <EmptyState title={`${Noun} not found`} body={noun === 'playlist' ? 'It may have been deleted in Navidrome.' : 'It may have been removed from your server.'} />
      )}
    </ScreenFrame>
  );
}

/** `first`: directly under the action row, which already leaves `lg` below it. */
export function DiscHeader({ disc, title, first }: { disc: number; title: string | null; first?: boolean }) {
  return (
    <View style={[styles.disc, first && styles.discFirst]}>
      <Txt variant="section">{discHeaderLabel(disc)}</Txt>
      {title ? (
        <Txt variant="caption" numberOfLines={1} style={{ flex: 1 }}>
          {title}
        </Txt>
      ) : null}
    </View>
  );
}

/** Long-form text (album notes, biographies) clamped to four lines with More / Less. */
export function ExpandableText({ text, what }: { text: string; what: string }) {
  const [open, setOpen] = useState(false);
  if (!text) return null;
  if (!biographyNeedsToggle(text)) {
    return (
      <View style={styles.notes}>
        <Txt variant="body" color={C.textMuted} selectable>
          {text}
        </Txt>
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={open ? `Show less of the ${what}` : `Show the full ${what}`}
      accessibilityState={{ expanded: open }}
      onPress={() => setOpen((v) => !v)}
      style={styles.notes}
    >
      <Txt variant="body" color={C.textMuted} numberOfLines={open ? undefined : 4}>
        {text}
      </Txt>
      <Txt variant="action" color={C.accent} style={styles.more}>
        {open ? 'Less' : 'More'}
      </Txt>
    </Pressable>
  );
}

export function StatusNote({ text }: { text: string }) {
  return (
    <Txt variant="caption" style={styles.status}>
      {text}
    </Txt>
  );
}

const styles = StyleSheet.create({
  glow: { position: 'absolute', top: 0, left: 0, right: 0, overflow: 'hidden' },
  coverWrap: { alignItems: 'center' },
  coverShadow: { shadowColor: '#000', shadowOpacity: 0.45, shadowRadius: 24, shadowOffset: { width: 0, height: 12 }, elevation: 14 },
  // Hero text box on the screen gutter; title → subtitle `sm`, subtitle → meta `xs`, meta → badges `sm`.
  heroText: { paddingHorizontal: M, marginTop: spacing.xl, alignItems: 'center' },
  centered: { textAlign: 'center' },
  subtitle: { textAlign: 'center', marginTop: spacing.sm },
  badges: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: spacing.sm, marginTop: spacing.sm },
  badge: { paddingHorizontal: spacing.sm, paddingVertical: spacing.xxs, borderRadius: radii.pill, backgroundColor: colors.fillButton },
  // `lg` below the buttons + a row's own 8 pt padding = 24 pt to the first track, the section gap.
  actions: { flexDirection: 'row', alignItems: 'center', gap: ACTION_GAP, paddingHorizontal: M, marginTop: spacing.xl, marginBottom: spacing.lg },
  actionsStacked: { gap: ACTION_GAP, paddingHorizontal: M, marginTop: spacing.xl, marginBottom: spacing.lg },
  actionButtons: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: ACTION_GAP },
  disc: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm, paddingHorizontal: M, paddingTop: RHYTHM.sectionTopAfterRows, paddingBottom: RHYTHM.titleToRows },
  discFirst: { paddingTop: spacing.sm },
  notes: { paddingHorizontal: M, paddingVertical: spacing.sm },
  more: { marginTop: spacing.xs },
  status: { paddingHorizontal: M, paddingVertical: spacing.sm, textAlign: 'center' },
});
