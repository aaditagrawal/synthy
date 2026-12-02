import type { ExpoConfig } from 'expo/config';

const config: ExpoConfig = {
  name: 'Synthy',
  slug: 'synthy',
  version: '1.0.20',
  orientation: 'portrait',
  icon: './assets/images/icon.png',
  scheme: ['synthy', 'rill', 'beatly'],
  userInterfaceStyle: 'dark',
  backgroundColor: '#111111',
  ios: {
    bundleIdentifier: 'com.aaditagrawal.beatly',
    supportsTablet: true,
    infoPlist: {
      UIBackgroundModes: ['audio'],
      CADisableMinimumFrameDurationOnPhone: true,
      // Navidrome servers on a LAN or tailnet are commonly plain HTTP.
      NSAppTransportSecurity: { NSAllowsArbitraryLoads: true },
    },
  },
  android: {
    package: 'com.aaditagrawal.beatly',
    versionCode: 21,
    adaptiveIcon: {
      backgroundColor: '#171717',
      foregroundImage: './assets/images/android-icon-foreground.png',
      backgroundImage: './assets/images/android-icon-background.png',
      monochromeImage: './assets/images/android-icon-monochrome.png',
    },
    predictiveBackGestureEnabled: false,
    allowBackup: false,
    permissions: [
      'INTERNET',
      'ACCESS_NETWORK_STATE',
      'ACCESS_WIFI_STATE',
      'WAKE_LOCK',
      'FOREGROUND_SERVICE',
      'FOREGROUND_SERVICE_MEDIA_PLAYBACK',
      'POST_NOTIFICATIONS',
    ],
    blockedPermissions: ['android.permission.RECORD_AUDIO'],
  },
  web: {
    output: 'single',
    bundler: 'metro',
    favicon: './assets/images/favicon.png',
  },
  plugins: [
    'expo-router',
    [
      'expo-splash-screen',
      {
        backgroundColor: '#111111',
        image: './assets/images/splash-icon.png',
        imageWidth: 96,
      },
    ],
    [
      'expo-font',
      {
        fonts: [
          './assets/fonts/DMSans_300Light.ttf',
          './assets/fonts/DMSans_400Regular.ttf',
          './assets/fonts/DMSans_500Medium.ttf',
          './assets/fonts/DMSans_600SemiBold.ttf',
          './assets/fonts/DMSans_700Bold.ttf',
        ],
      },
    ],
    'expo-sqlite',
    // Android mods run in reverse registration order. Extend expo-audio's generated service.
    './plugins/with-android-auto.cjs',
    [
      'expo-audio',
      {
        microphonePermission: false,
        recordAudioAndroid: false,
        enableBackgroundPlayback: true,
      },
    ],
    'expo-secure-store',
    'expo-sharing',
    'expo-web-browser',
    [
      'expo-build-properties',
      {
        android: {
          usesCleartextTraffic: true,
          enableMinifyInReleaseBuilds: true,
          enableShrinkResourcesInReleaseBuilds: true,
          // Standalone APK distribution: compress native binaries and extract them at install.
          // Keep Hermes bytecode uncompressed so startup can still memory-map it.
          useLegacyPackaging: true,
          enableBundleCompression: false,
        },
      },
    ],
    './plugins/with-release-signing.cjs',
    './plugins/with-high-refresh.cjs',
  ],
  experiments: {
    typedRoutes: true,
    reactCompiler: true,
  },
  extra: {
    demoServer: { url: 'https://demo.navidrome.org', username: 'demo', password: 'demo' },
  },
};

export default config;
