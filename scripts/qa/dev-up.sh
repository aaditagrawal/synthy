#!/usr/bin/env bash
# Idempotent native debug build + Metro + dedicated emulator installation.
source "$(dirname "$0")/common.sh"
exec 8>/tmp/beatly-qa-build.lock
flock -w 1800 8 || qa_fail 'Another Beatly build is still running.'
cd "$QA_ROOT"
export NODE_ENV=development
[[ -x "$JAVA_HOME/bin/javac" ]] || qa_fail "JDK with javac required at $JAVA_HOME"
[[ -d node_modules ]] || qa_fail 'Dependencies missing. Run bun install --frozen-lockfile.'
QA_SERIAL="$("$QA_ROOT/scripts/qa/emulator.sh")"
export QA_SERIAL

"$QA_ROOT/scripts/qa/metro.sh"
qa_adb reverse tcp:8081 tcp:8081

config_hash="$(sha256sum app.config.ts | cut -d' ' -f1)"
previous_hash="$(cat "$QA_STATE/prebuild-config.sha256" 2>/dev/null || true)"
if [[ ! -d android || "$previous_hash" != "$config_hash" ]]; then
  qa_log 'Generating Android project for current app.config.ts'
  bunx expo prebuild -p android --no-install >"$QA_STATE/prebuild.log" 2>&1 || {
    tail -60 "$QA_STATE/prebuild.log" >&2
    qa_fail 'Prebuild failed.'
  }
  # Store the hash taken before prebuild. A concurrent config edit forces another run.
  printf '%s\n' "$config_hash" >"$QA_STATE/prebuild-config.sha256"
fi
qa_log 'Building x86_64 debug APK with JDK 21 (Gradle incremental)'
(
  cd android
  ./gradlew :app:assembleDebug -PreactNativeArchitectures=x86_64 --max-workers=2 \
    --init-script "$QA_ROOT/scripts/qa/limit-native.gradle" \
    -Dorg.gradle.jvmargs='-Xmx3g -XX:MaxMetaspaceSize=1g' 8>&- 9>&- 7>&-
) >"$QA_STATE/gradle-debug.log" 2>&1 || {
  tail -80 "$QA_STATE/gradle-debug.log" >&2
  qa_fail "Debug build failed; full log $QA_STATE/gradle-debug.log"
}
apk="$QA_ROOT/android/app/build/outputs/apk/debug/app-debug.apk"
[[ -f "$apk" ]] || qa_fail "Build completed without expected APK: $apk"
apk_hash="$(sha256sum "$apk" | cut -d' ' -f1)"
"$QA_ROOT/scripts/qa/metro.sh"
qa_lock
installed_at="$(qa_adb shell dumpsys package "$QA_PACKAGE" | sed -n 's/^[[:space:]]*lastUpdateTime=//p' | tr -d '\r')"
installed_marker="$apk_hash $QA_SERIAL $installed_at"
previous_marker="$(cat "$QA_STATE/installed-apk" 2>/dev/null || true)"
if [[ -z "$installed_at" || "$installed_marker" != "$previous_marker" ]]; then
  qa_log 'Installing current debug APK on Beatly_QA_36'
  qa_adb install -r "$apk"
  installed_at="$(qa_adb shell dumpsys package "$QA_PACKAGE" | sed -n 's/^[[:space:]]*lastUpdateTime=//p' | tr -d '\r')"
  printf '%s %s %s\n' "$apk_hash" "$QA_SERIAL" "$installed_at" >"$QA_STATE/installed-apk"
else
  qa_log 'Current debug APK is already installed'
fi
qa_adb reverse tcp:8081 tcp:8081
qa_open beatly://
qa_log "Ready: $QA_SERIAL; Metro http://127.0.0.1:8081; logs $QA_STATE"
qa_log 'Emulator host URL: http://10.0.2.2:8081'
ip -4 route get 1.1.1.1 | awk '{for(i=1;i<NF;i++) if($i=="src") print "Metro host URL: http://" $(i+1) ":8081"}' >&2
if command -v tailscale >/dev/null; then
  tailscale ip -4 2>/dev/null | awk '{print "Metro Tailscale URL: http://" $1 ":8081"}' >&2 || true
fi
