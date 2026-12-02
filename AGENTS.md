This is an Expo/React Native mobile application. Prioritize mobile-first patterns, performance, and cross-platform compatibility.

## Expo has changed — do not trust your training data

Expo ships breaking changes every SDK release. APIs you remember are likely renamed, moved, or removed. Before writing any code that touches an Expo, EAS, or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching versioned docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, fetch https://docs.expo.dev/llms.txt — an index of all Expo docs with corrections to common LLM misconceptions. Follow its links to the specific page you need; never answer from memory.

## Commands

Use `bunx` instead of `npx` if the project uses bun (`bun.lock` present).

```bash
npx expo install <package>  # ALWAYS use instead of npm/yarn/pnpm/bun add — resolves SDK-compatible versions
npx expo start              # start the dev server
npx expo lint               # lint
npx tsc --noEmit            # typecheck
npx expo-doctor             # diagnose dependency and config issues
npx expo install --fix      # fix incompatible package versions
```

Run lint and typecheck before declaring any task done.

## Navigation & Routing

- Use **Expo Router** for all navigation. Routes live in `src/app/` — every file there is a screen, `_layout.tsx` files define navigators. Keep non-route code (components, hooks, utils) outside `src/app/`.
- Import `Link`, `router`, and `useLocalSearchParams` from `expo-router`.
- Docs: https://docs.expo.dev/router/introduction.md

## Building with EAS

Use EAS to build, sign, and submit the app in the cloud (`eas build`, `eas submit`) and to ship over-the-air updates (`eas update`) — no local Xcode or Android Studio required. Run EAS CLI as `bunx eas-cli <command>` in Bun projects, or `npx eas-cli@latest <command>` otherwise; substitute that for bare `eas` in docs examples.
Docs: https://docs.expo.dev/eas/index.md

## Rules

- If `ios/` and `android/` directories do not exist, they are generated (Continuous Native Generation). Never create or edit them by hand — configure native behavior in `app.json` and config plugins.
- Expo Go only includes its bundled native modules. After adding a library with native code, the app needs a development build: `npx expo run:ios|android` locally, or `eas build --profile development`.
- Prefer recommended Expo modules over third-party libraries, and check your available skills before adding dependencies. Docs: https://docs.expo.dev/versions/latest/index.md

## Synthy project rules

- Keep route files thin. Feature-specific screen modules live in `src/features/`; shared UI and design tokens live in `src/ui/`. The former design reference boards under `design/reference/` are local assets.
- Develop against the disposable Navidrome fixture on `http://127.0.0.1:4545` (container `shear-time-navidrome-test`, creds in `/tmp/shear-nd-test.env`). Never send authenticated or write requests to the user's real Navidrome (`:4533`).
- Android release builds use JDK 21 and Android build tools 37.0.0. In an isolated release checkout, run `NODE_ENV=production bunx expo prebuild -p android --clean --no-install`, then `scripts/heavy.sh scripts/build-android.sh`. Set `JAVA_HOME_21` if JDK 21 is outside the builder's default location. Signing comes from `~/.local/share/beatly/signing/keystore.properties` through `plugins/with-release-signing.cjs`. Never regenerate or replace that key; package `com.aaditagrawal.beatly` is published to Unobtainium slug `beatly`. Increase `android.versionCode` in `app.config.ts` for every release. The GitHub tag should match the app version and the release assets should include the verified universal APK and its `.sha256` file.
- Memory: run whole-project `tsc`, full `bun test`, `expo export` and `expo lint` through `scripts/heavy.sh <command>` (machine-wide lock + memory cap). Several agents share this machine with emulators and Gradle; parallel heavy commands have caused out-of-memory kills.
