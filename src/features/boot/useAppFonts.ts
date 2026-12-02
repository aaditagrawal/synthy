/**
 * Native: DMSans is embedded at build time by the expo-font config plugin (app.config.ts),
 * so there is nothing to load at runtime. The web variant lives in useAppFonts.web.ts.
 */
export function useAppFonts(): boolean {
  return true;
}
