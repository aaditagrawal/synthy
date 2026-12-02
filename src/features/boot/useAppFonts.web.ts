import { useFonts } from 'expo-font';

/** Web has no native font embedding: load DMSans under the same family names used on native. */
export function useAppFonts(): boolean {
  const [loaded, error] = useFonts({
    DMSans_300Light: require('../../../assets/fonts/DMSans_300Light.ttf'),
    DMSans_400Regular: require('../../../assets/fonts/DMSans_400Regular.ttf'),
    DMSans_500Medium: require('../../../assets/fonts/DMSans_500Medium.ttf'),
    DMSans_600SemiBold: require('../../../assets/fonts/DMSans_600SemiBold.ttf'),
    DMSans_700Bold: require('../../../assets/fonts/DMSans_700Bold.ttf'),
  });
  // A font failure must not block the app; the system font is an acceptable fallback.
  return loaded || error !== null;
}
