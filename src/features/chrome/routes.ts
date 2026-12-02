/** Pure routing rules for the global bottom chrome (mini player + floating tab bar). */

export type TabKey = 'home' | 'search' | 'library' | 'profile';

export const TAB_ORDER: readonly TabKey[] = ['home', 'search', 'library', 'profile'];

/** expo-router hrefs for each tab (groups are part of the href, not of the pathname). */
export const TAB_HREF = {
  home: '/(tabs)',
  search: '/(tabs)/search',
  library: '/(tabs)/library',
  profile: '/(tabs)/profile',
} as const satisfies Record<TabKey, string>;

/** Pathnames (as returned by usePathname, groups stripped) that are tab roots. */
const TAB_PATHS: Record<string, TabKey> = {
  '/': 'home',
  '/search': 'search',
  '/library': 'library',
  '/profile': 'profile',
};

/** Routes that own the whole screen: no tab bar, no mini player. */
const FULLSCREEN_PATHS = new Set(['/player', '/dev-gallery', '/playlist-picker', '/welcome', '/login']);

export function tabForPath(pathname: string): TabKey | null {
  return TAB_PATHS[normalizePath(pathname)] ?? null;
}

export function normalizePath(pathname: string): string {
  if (!pathname) return '/';
  const clean = pathname.split('?')[0].split('#')[0];
  if (clean.length > 1 && clean.endsWith('/')) return clean.slice(0, -1);
  return clean || '/';
}

export interface ChromeVisibility {
  /** Floating tab bar is visible. */
  tabBar: boolean;
  /** Mini player is visible (also requires a current song, decided by the caller). */
  miniPlayer: boolean;
}

/**
 * Decide what the bottom chrome shows for the current route.
 * `segments` are expo-router segments (groups included), used to detect the (auth) group.
 */
export function chromeVisibility(
  pathname: string,
  segments: readonly string[],
  signedIn: boolean,
): ChromeVisibility {
  const path = normalizePath(pathname);
  if (!signedIn || segments[0] === '(auth)' || FULLSCREEN_PATHS.has(path) || isNotFound(segments)) {
    return { tabBar: false, miniPlayer: false };
  }
  return { tabBar: true, miniPlayer: true };
}

function isNotFound(segments: readonly string[]): boolean {
  return segments.some((s) => s === '+not-found' || s.startsWith('[...'));
}

/** The tab highlighted in the bar: the tab route itself, or the last tab when on a detail screen. */
export function activeTab(pathname: string, lastTab: TabKey): TabKey {
  return tabForPath(pathname) ?? lastTab;
}
