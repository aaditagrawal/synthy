#!/usr/bin/env bash
# Shared configuration. Source from scripts in this directory.
set -euo pipefail
QA_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export PATH="$HOME/.local/bin:$HOME/.bun/bin:$PATH"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export JAVA_HOME="${JAVA_HOME_21:-/home/linuxbrew/.linuxbrew/opt/openjdk@21}"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$PATH"
QA_ADB="$ANDROID_HOME/platform-tools/adb"
QA_AVD="${BEATLY_QA_AVD:-Beatly_QA_36}"
QA_PACKAGE=${BEATLY_QA_PACKAGE:-com.aaditagrawal.beatly}
QA_STATE=/tmp/beatly-qa
QA_LOCK=/tmp/beatly-emu.lock
mkdir -p "$QA_STATE"
chmod 700 "$QA_STATE"

qa_log() { printf '[beatly-qa] %s\n' "$*" >&2; }
qa_fail() { qa_log "$*"; exit 1; }
qa_lock() {
  if [[ "${BEATLY_QA_LOCKED:-}" != 1 || ! -e /proc/$$/fd/9 ]]; then
    exec 9>"$QA_LOCK"
    flock -w "${BEATLY_QA_LOCK_TIMEOUT:-600}" 9 || qa_fail "Timed out waiting for $QA_LOCK"
    export BEATLY_QA_LOCKED=1
  fi
}
qa_device_name() {
  local name identity_timeout="${BEATLY_QA_IDENTIFY_TIMEOUT:-5}"
  name="$(timeout "$identity_timeout" "$QA_ADB" -s "$1" shell -n getprop ro.boot.qemu.avd_name 9>&- 8>&- 7>&- 2>/dev/null | tr -d '\r')" || name=''
  if [[ -z "$name" ]]; then
    name="$(timeout "$identity_timeout" "$QA_ADB" -s "$1" shell -n getprop ro.kernel.qemu.avd_name 9>&- 8>&- 7>&- 2>/dev/null | tr -d '\r')" || name=''
  fi
  [[ -n "$name" ]] || return 1
  printf '%s\n' "$name"
}
qa_find_device() {
  local serial state rest name
  while read -r serial state rest; do
    [[ "$serial" == emulator-* && "$state" == device ]] || continue
    name="$(qa_device_name "$serial")" || continue
    if [[ "$name" == "$QA_AVD" ]]; then
      printf '%s\n' "$serial"
      return 0
    fi
  done < <("$QA_ADB" devices 9>&- 8>&- 7>&-)
  return 1
}
qa_select_device() {
  QA_SERIAL="$(qa_find_device)" || qa_fail "$QA_AVD is not ready. Run scripts/qa/emulator.sh."
  export QA_SERIAL
}
qa_assert_device() {
  [[ -n "${QA_SERIAL:-}" && "$(qa_device_name "$QA_SERIAL")" == "$QA_AVD" ]] ||
    qa_fail "Refusing device command: serial is not a verified $QA_AVD."
}
qa_adb() {
  qa_assert_device
  # If ADB starts its persistent server, it must not inherit any transaction lock.
  timeout "${BEATLY_ADB_TIMEOUT:-90}" "$QA_ADB" -s "$QA_SERIAL" "$@" </dev/null 9>&- 8>&- 7>&-
}
qa_ui() { uv run --no-project python "$QA_ROOT/scripts/qa/ui.py" "$@"; }
qa_dump() {
  local target="$1" result
  if [[ -f "$QA_STATE/use-no-idle-hierarchy" ]]; then
    "$QA_ROOT/scripts/qa/dump-now.sh" >"$target"
    return
  fi
  qa_adb shell rm -f /sdcard/beatly-qa-window.xml >/dev/null || return 1
  result="$(BEATLY_ADB_TIMEOUT=30 qa_adb shell uiautomator dump /sdcard/beatly-qa-window.xml 2>&1)" || {
    qa_log 'Android hierarchy dump timed out or failed.'; return 1;
  }
  if [[ "$result" != *'dumped to:'* ]]; then
    qa_log 'Android UI is continuously updating; using the platform runner without an idle wait.'
    if "$QA_ROOT/scripts/qa/dump-now.sh" >"$target"; then
      touch "$QA_STATE/use-no-idle-hierarchy"
      return 0
    fi
    return 1
  fi
  BEATLY_ADB_TIMEOUT=10 qa_adb exec-out cat /sdcard/beatly-qa-window.xml | qa_ui redact >"$target" || return 1
  qa_adb shell rm -f /sdcard/beatly-qa-window.xml >/dev/null
}
qa_open() {
  local link="$1"
  [[ "$link" == beatly://* || "$link" == rill://* || "$link" == synthy://* ]] || link="beatly://${link#/}"
  # Encode routing group parentheses and spaces for Android's remote shell.
  link="${link//(/%28}"
  link="${link//)/%29}"
  link="${link// /%20}"
  [[ "$link" != *"'"* && "$link" != *$'\n'* && "$link" != *$'\r'* ]] || qa_fail "Invalid deep link"
  qa_adb shell "am start -W -a android.intent.action.VIEW -d '$link' -p '$QA_PACKAGE'" >&2
}
qa_capture() {
  local out="$1" small
  mkdir -p "$(dirname "$out")"
  qa_adb exec-out screencap -p >"$out"
  small="${out%.*}@402.png"
  convert "$out" -resize 402x "$small"
  qa_log "Saved $out and $small"
}
