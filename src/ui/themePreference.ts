// Small shared preference model. Settings hydration does not load the rendering/theme machinery.
export const THEME_IDS = ['graphite'] as const;
export type ThemeId = (typeof THEME_IDS)[number];
export const isThemeId = (v: unknown): v is ThemeId => THEME_IDS.some(id => id === v);
