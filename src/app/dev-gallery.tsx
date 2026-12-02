import { Redirect } from 'expo-router';

/** Dev-only component gallery (beatly://dev-gallery); the bottom chrome is hidden here. */
export default function DevGalleryRoute() {
  if (__DEV__) {
    // Metro removes this require and its sample assets from production bundles.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Gallery } = require('@/ui/Gallery');
    return <Gallery />;
  }
  return <Redirect href="/" />;
}
