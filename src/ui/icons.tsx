// Semantic icon set. Lucide icons drawn with the stroke weights measured on the boards (tab icons: 2 pt stroke at
// 26 pt; field and row icons ~1.6-1.8 pt). A few glyphs are custom SVG because the design uses Iconly-style shapes
// (home with a bar, rounded profile, wide-spaced "..." dots, rounded pause bars).

// Per-icon modules (PERF-08): importing the package root would pull every Lucide icon into the bundle.
import type { LucideIcon } from 'lucide-react-native';
import AlertCircle from 'lucide-react-native/icons/circle-alert';
import ArrowDownToLine from 'lucide-react-native/icons/arrow-down-to-line';
import ArrowLeft from 'lucide-react-native/icons/arrow-left';
import AudioLines from 'lucide-react-native/icons/audio-lines';
import Bell from 'lucide-react-native/icons/bell';
import Check from 'lucide-react-native/icons/check';
import ChevronDown from 'lucide-react-native/icons/chevron-down';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import ChevronUp from 'lucide-react-native/icons/chevron-up';
import CircleCheck from 'lucide-react-native/icons/circle-check';
import Clock from 'lucide-react-native/icons/clock';
import CloudOff from 'lucide-react-native/icons/cloud-off';
import Copy from 'lucide-react-native/icons/copy';
import Disc3 from 'lucide-react-native/icons/disc-3';
import Download from 'lucide-react-native/icons/download';
import EllipsisVertical from 'lucide-react-native/icons/ellipsis-vertical';
import ExternalLink from 'lucide-react-native/icons/external-link';
import Eye from 'lucide-react-native/icons/eye';
import EyeOff from 'lucide-react-native/icons/eye-off';
import FastForward from 'lucide-react-native/icons/fast-forward';
import Gauge from 'lucide-react-native/icons/gauge';
import Globe from 'lucide-react-native/icons/globe';
import GripVertical from 'lucide-react-native/icons/grip-vertical';
import Heart from 'lucide-react-native/icons/heart';
import History from 'lucide-react-native/icons/rotate-ccw-clock';
import Info from 'lucide-react-native/icons/info';
import Library from 'lucide-react-native/icons/library';
import ListFilter from 'lucide-react-native/icons/list-filter';
import ListMusic from 'lucide-react-native/icons/list-music';
import ListPlus from 'lucide-react-native/icons/list-plus';
import ListEnd from 'lucide-react-native/icons/list-end';
import LoaderCircle from 'lucide-react-native/icons/loader-circle';
import Lock from 'lucide-react-native/icons/lock';
import LogOut from 'lucide-react-native/icons/log-out';
import Mail from 'lucide-react-native/icons/mail';
import MicVocal from 'lucide-react-native/icons/mic-vocal';
import Monitor from 'lucide-react-native/icons/monitor';
import Moon from 'lucide-react-native/icons/moon';
import Music from 'lucide-react-native/icons/eighth-notes';
import Pencil from 'lucide-react-native/icons/pencil';
import Plus from 'lucide-react-native/icons/plus';
import Radio from 'lucide-react-native/icons/radio';
import RefreshCw from 'lucide-react-native/icons/refresh-cw';
import Repeat from 'lucide-react-native/icons/repeat';
import Repeat1 from 'lucide-react-native/icons/repeat-1';
import Rewind from 'lucide-react-native/icons/rewind';
import Search from 'lucide-react-native/icons/search';
import Server from 'lucide-react-native/icons/server';
import Settings from 'lucide-react-native/icons/settings';
import Share2 from 'lucide-react-native/icons/share-2';
import Shuffle from 'lucide-react-native/icons/shuffle';
import SkipBack from 'lucide-react-native/icons/skip-back';
import SkipForward from 'lucide-react-native/icons/skip-forward';
import SlidersHorizontal from 'lucide-react-native/icons/sliders-horizontal';
import Smartphone from 'lucide-react-native/icons/smartphone';
import Sparkles from 'lucide-react-native/icons/sparkles';
import Speaker from 'lucide-react-native/icons/speaker';
import Star from 'lucide-react-native/icons/star';
import Timer from 'lucide-react-native/icons/timer';
import Trash2 from 'lucide-react-native/icons/trash';
import Upload from 'lucide-react-native/icons/upload';
import User from 'lucide-react-native/icons/user';
import UserRound from 'lucide-react-native/icons/user-round';
import Users from 'lucide-react-native/icons/users';
import Volume2 from 'lucide-react-native/icons/volume-2';
import WifiOff from 'lucide-react-native/icons/wifi-off';
import X from 'lucide-react-native/icons/x';
import ArrowDown from 'lucide-react-native/icons/arrow-down';
import ArrowUp from 'lucide-react-native/icons/arrow-up';
import BookmarkPlus from 'lucide-react-native/icons/bookmark-plus';
import Ellipsis from 'lucide-react-native/icons/ellipsis';
import Square from 'lucide-react-native/icons/square';
import TextAlignStart from 'lucide-react-native/icons/text-align-start';
import { memo } from 'react';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

import { colors } from './tokens';
import { useColorTheme } from './theme';
import { themeColor } from './themeModel';

export interface IconProps {
  size?: number;
  color?: string;
  /** Stroke width in pt (rendered size), independent of `size`. */
  strokeWidth?: number;
  /** Fill the glyph (hearts, play/skip triangles). */
  filled?: boolean;
}

type CustomIcon = (p: Required<Pick<IconProps, 'size' | 'color' | 'strokeWidth'>> & { filled: boolean }) => React.JSX.Element;

/**
 * Home: pentagon house with a shallow roof, slightly rounded bottom corners and a wide inner bar (board1 tab bar: ink
 * 21.2 x 20.8 pt at 26 pt, eaves at 33 % of the height, bar at 75 % spanning about half the width).
 */
const HomeGlyph: CustomIcon = ({ size, color, strokeWidth }) => (
  <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={(strokeWidth * 24) / size} strokeLinecap="round" strokeLinejoin="round">
    <Path d="M3.2 8.6 L12 3.3 L20.8 8.6 V19 a1.7 1.7 0 0 1 -1.7 1.7 H4.9 A1.7 1.7 0 0 1 3.2 19 Z" />
    <Path d="M8.2 16.6 H15.8" />
  </Svg>
);

/** Profile: round head and a dome body closed at the bottom (tab bar). */
const ProfileGlyph: CustomIcon = ({ size, color, strokeWidth }) => (
  <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={(strokeWidth * 24) / size} strokeLinecap="round" strokeLinejoin="round">
    <Circle cx={12} cy={7.2} r={4.1} />
    <Path d="M3.6 20.4c0-3.6 3.8-6 8.4-6s8.4 2.4 8.4 6c0 .55-.45 1-1 1H4.6c-.55 0-1-.45-1-1z" />
  </Svg>
);

/**
 * Library tab: bookmark with a short bar near the top and a deep notch (board1 tab bar: ink 15.4 x 20.6 pt at 26 pt,
 * bar at 20 % of the height, notch apex at 67 %). Lucide's BookmarkMinus has the bar in the middle and a shallow notch.
 */
const BookmarkGlyph: CustomIcon = ({ size, color, strokeWidth, filled }) => (
  <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={(strokeWidth * 24) / size} strokeLinecap="round" strokeLinejoin="round">
    <Path d="M5.8 5.4a2 2 0 0 1 2-2h8.4a2 2 0 0 1 2 2v15.2L12 15l-6.2 5.6Z" fill={filled ? color : 'none'} />
    <Path d="M9.5 6.9h5" stroke={filled ? colors.bg : color} />
  </Svg>
);

/** Horizontal "..." with the wide dot spacing of the boards (dots 3 pt, span ~17 pt at 24). */
const MoreGlyph: CustomIcon = ({ size, color }) => (
  <Svg width={size} height={size} viewBox="0 0 24 24" fill={color}>
    <Circle cx={4.6} cy={12} r={1.6} />
    <Circle cx={12} cy={12} r={1.6} />
    <Circle cx={19.4} cy={12} r={1.6} />
  </Svg>
);

/** Rounded pause bars (inside the gradient play button). */
const PauseGlyph: CustomIcon = ({ size, color }) => (
  <Svg width={size} height={size} viewBox="0 0 24 24" fill={color}>
    <Rect x={5.5} y={3.5} width={4.6} height={17} rx={1.4} />
    <Rect x={13.9} y={3.5} width={4.6} height={17} rx={1.4} />
  </Svg>
);

/** Rounded-corner play triangle (solid), optically centred. */
const PlayGlyph: CustomIcon = ({ size, color, filled, strokeWidth }) => (
  <Svg width={size} height={size} viewBox="0 0 24 24" fill={filled ? color : 'none'} stroke={color} strokeWidth={(strokeWidth * 24) / size} strokeLinejoin="round">
    <Path d="M7 4.6c0-1.1 1.2-1.8 2.2-1.2l11 6.9c.9.6.9 1.9 0 2.5l-11 6.9c-1 .6-2.2-.1-2.2-1.2z" />
  </Svg>
);

function lucide(Comp: LucideIcon, opts?: { fillable?: boolean }): CustomIcon {
  const Glyph: CustomIcon = ({ size, color, strokeWidth, filled }) => (
    <Comp size={size} color={color} strokeWidth={(strokeWidth * 24) / size} fill={opts?.fillable && filled ? color : 'none'} />
  );
  return Glyph;
}

const REGISTRY = {
  // Tab bar
  home: HomeGlyph,
  search: lucide(Search),
  library: BookmarkGlyph,
  profile: ProfileGlyph,
  // Header / rows
  bell: lucide(Bell),
  more: MoreGlyph,
  moreVertical: lucide(EllipsisVertical),
  chevronDown: lucide(ChevronDown),
  chevronUp: lucide(ChevronUp),
  chevronRight: lucide(ChevronRight),
  chevronLeft: lucide(ChevronLeft),
  back: lucide(ArrowLeft),
  arrowUp: lucide(ArrowUp),
  arrowDown: lucide(ArrowDown),
  ellipsis: lucide(Ellipsis),
  close: lucide(X),
  filter: lucide(ListFilter),
  sliders: lucide(SlidersHorizontal),
  grip: lucide(GripVertical),
  // Playback
  play: PlayGlyph,
  pause: PauseGlyph,
  previous: lucide(SkipBack, { fillable: true }),
  next: lucide(SkipForward, { fillable: true }),
  rewind: lucide(Rewind, { fillable: true }),
  fastForward: lucide(FastForward, { fillable: true }),
  shuffle: lucide(Shuffle),
  repeat: lucide(Repeat),
  repeatOne: lucide(Repeat1),
  waveform: lucide(AudioLines),
  speaker: lucide(Speaker),
  monitor: lucide(Monitor),
  phone: lucide(Smartphone),
  volume: lucide(Volume2),
  lyrics: lucide(MicVocal),
  queue: lucide(ListMusic),
  playNext: lucide(ListEnd),
  addToQueue: lucide(ListPlus),
  radio: lucide(Radio),
  stop: lucide(Square, { fillable: true }),
  bookmarkAdd: lucide(BookmarkPlus),
  sleep: lucide(Moon),
  timer: lucide(Timer),
  speed: lucide(Gauge),
  // Library
  heart: lucide(Heart, { fillable: true }),
  star: lucide(Star, { fillable: true }),
  album: lucide(Disc3),
  artist: lucide(UserRound),
  artists: lucide(Users),
  music: lucide(Music),
  playlistAdd: lucide(Plus),
  plus: lucide(Plus),
  libraryStack: lucide(Library),
  mix: lucide(Sparkles),
  history: lucide(History),
  // Downloads / status
  download: lucide(ArrowDownToLine),
  downloadAlt: lucide(Download),
  downloaded: lucide(CircleCheck),
  check: lucide(Check),
  loading: lucide(LoaderCircle),
  offline: lucide(CloudOff),
  wifiOff: lucide(WifiOff),
  alert: lucide(AlertCircle),
  refresh: lucide(RefreshCw),
  clock: lucide(Clock),
  trash: lucide(Trash2),
  // Sharing
  share: lucide(Upload),
  shareAlt: lucide(Share2),
  copy: lucide(Copy),
  external: lucide(ExternalLink),
  // Forms / account
  mail: lucide(Mail),
  lock: lucide(Lock),
  eye: lucide(Eye),
  eyeOff: lucide(EyeOff),
  user: lucide(User),
  server: lucide(Server),
  globe: lucide(Globe),
  edit: lucide(Pencil),
  text: lucide(TextAlignStart),
  settings: lucide(Settings),
  info: lucide(Info),
  logout: lucide(LogOut),
} satisfies Record<string, CustomIcon>;

export type IconName = keyof typeof REGISTRY;
export const ICON_NAMES = Object.keys(REGISTRY) as IconName[];

/** Default stroke per size bucket, matching the boards (2 pt for 24-26 pt glyphs, thinner for small ones). */
export function defaultStroke(size: number): number {
  if (size >= 24) return 2;
  if (size >= 20) return 1.8;
  if (size >= 16) return 1.6;
  return 1.5;
}

function IconImpl({ name, size = 24, color = colors.icon, strokeWidth, filled = false }: IconProps & { name: IconName }) {
  const theme = useColorTheme();
  const Glyph = REGISTRY[name];
  return <Glyph size={size} color={themeColor(color, theme)} strokeWidth={strokeWidth ?? defaultStroke(size)} filled={filled} />;
}

/** Decorative glyph; wrap in a pressable with its own accessibility label for actions. */
export const Icon = memo(IconImpl);
