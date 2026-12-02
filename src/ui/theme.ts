import { useSettings } from '@/state/settings';

import { THEME_GRADIENTS, themeById, themedValues } from './themeModel';

export function useColorTheme() {
  return themeById(useSettings(s => s.colorTheme));
}

export function useThemedStyles<T extends object>(styles: T): T {
  return themedValues(styles, useColorTheme());
}

export function useThemeGradients() {
  return THEME_GRADIENTS[useColorTheme().id];
}
