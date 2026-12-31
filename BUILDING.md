# Building Synthy for Android

Synthy uses Expo SDK 58 and React Native 0.88.1. Use a native Android build for the [patched audio player](patches/expo-audio@58.0.10.patch), Android Auto and the [volume button module](modules/synthy-volume). Expo Go does not include them.

## Run a development build

Install Bun 1.4.4, Node.js 24.x (24.3 or later), JDK 21, Android SDK Platform 37 and Build Tools 37.0.0. Set `JAVA_HOME` to the JDK and `ANDROID_HOME` to the SDK. Connect an Android device with USB debugging enabled.

```sh
bun install --frozen-lockfile
bun run android
```

Bun applies the Expo Audio patch during installation. Expo generates the native project from [app.config.ts](app.config.ts) and the [config plugins](plugins). Make native configuration changes there so they survive regeneration.

The Android package is still `com.aaditagrawal.beatly`. A debug build and an official release have different signing keys. Use a separate test device if you already have the release installed.

## Verify changes

```sh
bun run lint
bun run typecheck
bun test
```

On Linux, prefix each command with [scripts/heavy.sh](scripts/heavy.sh) to serialize checks and limit Node’s heap on a shared host.

Live tests are optional and can change playlists, listening history and the saved queue. Use a disposable Navidrome instance at `http://127.0.0.1:4545` only. Set `ND_TEST_URL`, `ND_TEST_USER` and `ND_TEST_PASSWORD` in the test environment. Leave them unset for the offline suite.

To test transfers and group playback, the same HTTPS server must expose the optional Devices service at `/__connect/v1/capabilities`. Standard library playback works without it.

## Prepare an official build

Use a clean Linux checkout with the dependencies installed, [uv](https://docs.astral.sh/uv/), Python 3.11 or later, Bash, `flock`, `unzip` and GNU coreutils. The build script accepts `JAVA_HOME_21` as an override for `JAVA_HOME`.

Keep the original keystore and its properties file outside the checkout. Point `BEATLY_SIGNING_PROPERTIES` to that file. It must define `storeFile` (an absolute keystore path), `storePassword`, `keyAlias` and `keyPassword`. Updates require the original signing certificate.

Before a release, match the version in [package.json](package.json) and [app.config.ts](app.config.ts), and increase `android.versionCode`. From the project root, run the [Android build script](scripts/build-android.sh).

```sh
scripts/build-android.sh --prebuild
```

The script generates the Android project, builds a universal APK and [verifies](plugins/verify-release-apk.cjs) its package, version, signing certificate, supported architectures and Android Auto integration. It writes the APK, SHA-256 checksum and verification reports to `artifacts/`. Publishing is a separate step.
