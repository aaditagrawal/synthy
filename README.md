# Synthy

<img align="right" src="docs/screenshots/library-sync.png" width="215" alt="Synthy on Android showing library sync, cache controls and server scans">

Synthy is an Android music player for Navidrome and other OpenSubsonic servers. It keeps a searchable index on your phone. Download an album or playlist before a trip and it will play even when you lose signal.

[Download the APK](https://github.com/aaditagrawal/synthy/releases/latest) · [Add to Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.aaditagrawal.beatly%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Faaditagrawal%2Fsynthy%22%2C%22author%22%3A%22aaditagrawal%22%2C%22name%22%3A%22Synthy%22%7D)

Open Synthy and sign in with your server address, username and password. You can also choose **Try the demo server** on the welcome screen.

## Listening

- Search for a song, build a mix or start a radio station.
- Play albums gaplessly, follow synced lyrics and use Android Auto.
- Set different streaming quality for Wi-Fi and mobile data.
- Open **Settings → Library** to sync or clear cached covers and details. Your downloaded music stays on the phone.

<br clear="right">

**Spatial stereo** is off by default. In **Settings → Playback → Sound**, choose **Auto** to follow the audio output or pick **Speakers** or **Headphones**. Mono and multichannel audio pass through unchanged.

**Devices** lets you move playback or listen on several players signed in to the same account. Enable it on each player, then open **Devices** in Now Playing. Tap a player to transfer playback or **Add** to listen together. Keep the receiving app open during a transfer. On Android, the volume buttons can adjust a single connected remote player.

This optional feature requires an HTTPS server with the Devices service at `/__connect/v1/capabilities`. Each player streams independently, so buffering and Bluetooth can affect timing. Standard playback works without the service.

## Build for Android

Use Bun 1.4.4, Node.js 24.3 or newer in the 24.x series, JDK 21, Android SDK Platform 37 and Build Tools 37.0.0. Set `JAVA_HOME` and `ANDROID_HOME`, then connect an Android device.

```sh
bun install --frozen-lockfile
bun run android
```

The project uses Expo SDK 58 and React Native 0.88.1. Bun applies the [audio patch](patches/expo-audio@58.0.10.patch) during installation. The player needs a native build for Android Auto, spatial stereo and the volume buttons. Expo Go lacks these changes.

## Check the source

```sh
bun run lint
bun run typecheck
bun test
```

Live tests are optional. They change playlists and playback history. Use a disposable Navidrome instance at `http://127.0.0.1:4545` and set `ND_TEST_URL`, `ND_TEST_USER` and `ND_TEST_PASSWORD` only for those tests.

The Android package remains `com.aaditagrawal.beatly` so existing installs can update. Official release builds require the original signing key. Maintainers can point `BEATLY_SIGNING_PROPERTIES` at an external properties file containing `storeFile`, `storePassword`, `keyAlias` and `keyPassword`. With [uv](https://docs.astral.sh/uv/) installed, run `scripts/build-android.sh --prebuild` in a clean checkout. Keep the key and properties file outside the repository.

Synthy uses [DM Sans](assets/fonts/DMSans-OFL.txt) and [Lucide icons](https://lucide.dev/license). The app includes [notices for the Japanese reading dictionary](src/player/japaneseDictionaryNotice.ts).
