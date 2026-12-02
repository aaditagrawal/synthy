import { mixHex } from './color';
import { colors, gradients, palette } from './tokens';
import type { ThemeId } from './themePreference';
export { THEME_IDS, isThemeId, type ThemeId } from './themePreference';

export interface ColorTheme {
  id: ThemeId;
  name: string;
  description: string;
  accent: string;
  selectedFill: string;
  start: string;
  end: string;
  secondary: string;
}

export const COLOR_THEMES: readonly ColorTheme[] = [
  { id: 'graphite', name: 'Graphite', description: 'Charcoal, silver and soft glass', accent: '#E8E8E8', selectedFill: '#414141', start: '#535353', end: '#353535', secondary: '#BDBDBD' },
];

export const themeById = (id: ThemeId): ColorTheme => COLOR_THEMES.find(t => t.id === id) ?? COLOR_THEMES[0];

/** Semantic replacements for the original design's accent tokens, including screen-local aliases. */
export function themeColor(color: string, theme: ColorTheme, property = 'color'): string {
  if (color === palette.pink || color === colors.accent) return property === 'backgroundColor' ? theme.selectedFill : theme.accent;
  if (color === palette.magenta) return theme.start;
  if (color === palette.violet) return theme.end;
  if (color === palette.blue) return theme.secondary;
  if (color === palette.orchid) return theme.selectedFill;
  if (color === colors.link) return theme.accent;
  if (color === colors.seekFill || color === '#B442B1') return theme.accent;
  return color;
}

const valueCache = new WeakMap<object, Map<ThemeId, object>>();

/** Stylesheets are transformed once per theme and reused across every row/render. */
export function themedValues<T extends object>(source: T, theme: ColorTheme): T {
  const cached = valueCache.get(source)?.get(theme.id);
  if (cached) return cached as T;
  const walk = (value: unknown, key = ''): unknown => {
    if (typeof value === 'string') return themeColor(value, theme, key);
    if (Array.isArray(value)) {
      const next = value.map(v => walk(v, key));
      return next.every((v, i) => v === value[i]) ? value : next;
    }
    if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
      const entries = Object.entries(value);
      const next = entries.map(([k, v]) => [k, walk(v, k)] as const);
      return next.every(([, v], i) => v === entries[i][1]) ? value : Object.fromEntries(next);
    }
    return value;
  };
  const result = walk(source) as T;
  let entries = valueCache.get(source);
  if (!entries) { entries = new Map(); valueCache.set(source, entries); }
  entries.set(theme.id, result);
  return result;
}

export const THEME_GRADIENTS = Object.fromEntries(COLOR_THEMES.map(t => [t.id, {
  ...gradients,
  button: { ...gradients.button, colors: [t.start, t.end] as const },
  play: { ...gradients.play, colors: ['#F2F2F2', '#CDCDCD'] as const },
  brand: { ...gradients.brand, colors: [t.accent, t.start, t.end] as const },
  avatar: { ...gradients.avatar, colors: [t.start, t.end] as const },
  liked: { colors: ['rgba(255,255,255,0.08)', 'rgba(255,255,255,0.035)', 'rgba(255,255,255,0.045)'] as const },
  equalizer: Array.from({ length: 6 }, (_, i) => mixHex(t.start, t.accent, i / 5)),
} ]));
