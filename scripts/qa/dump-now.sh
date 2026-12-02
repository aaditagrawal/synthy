#!/usr/bin/env bash
# Platform UI Automator shell bridge, without the CLI's mandatory idle wait.
# No app instrumentation/APK installation or source changes are needed.
source "$(dirname "$0")/common.sh"
qa_lock
qa_select_device
cache="$QA_STATE/hierarchy-runner"
mkdir -p "$cache/classes" "$cache/dex"
sdk="$ANDROID_HOME/platforms/android-36"
[[ -f "$sdk/android.jar" ]] || qa_fail 'Hierarchy fallback needs the installed SDK 36 android.jar.'
hash="$(sha256sum "$QA_ROOT/scripts/qa/BeatlyHierarchy.java" | cut -d' ' -f1)"
if [[ ! -f "$cache/runner.jar" || "$(cat "$cache/source.sha256" 2>/dev/null || true)" != "$hash" ]]; then
  "$JAVA_HOME/bin/javac" --release 8 -classpath "$sdk/android.jar" \
    -d "$cache/classes" "$QA_ROOT/scripts/qa/BeatlyHierarchy.java" >"$cache/build.log" 2>&1
  "$ANDROID_HOME/build-tools/37.0.0/d8" --min-api 26 --lib "$sdk/android.jar" \
    --output "$cache/dex" "$cache/classes/BeatlyHierarchy.class" >>"$cache/build.log" 2>&1
  "$JAVA_HOME/bin/jar" --create --file "$cache/runner.jar" -C "$cache/dex" classes.dex
  printf '%s\n' "$hash" >"$cache/source.sha256"
fi
qa_adb push "$cache/runner.jar" /data/local/tmp/beatly-qa-hierarchy.jar >/dev/null 2>&1 ||
  qa_fail 'Could not copy the hierarchy helper to Beatly_QA_36.'
qa_adb shell rm -f /data/local/tmp/beatly-qa-window.xml
BEATLY_ADB_TIMEOUT=15 qa_adb shell \
  'CLASSPATH=/data/local/tmp/beatly-qa-hierarchy.jar:/system/framework/uiautomator.jar app_process /system/bin BeatlyHierarchy /data/local/tmp/beatly-qa-window.xml' \
  >"$cache/device.log" 2>&1 || qa_fail "Hierarchy fallback failed; inspect $cache/device.log"
BEATLY_ADB_TIMEOUT=10 qa_adb exec-out cat /data/local/tmp/beatly-qa-window.xml | qa_ui redact
qa_adb shell rm -f /data/local/tmp/beatly-qa-window.xml
