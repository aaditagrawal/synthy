#!/usr/bin/env bash
# Capture auth screens while signed out, then restore the fixture session, under one lock.
source "$(dirname "$0")/common.sh"
[[ $# -le 1 ]] || qa_fail 'Usage: auth-shots.sh [output-directory=/tmp/beatly-qa/shots]'
[[ -f /tmp/shear-nd-test.env ]] || qa_fail 'Fixture credentials are missing; refusing to change the current session.'
out="${1:-$QA_STATE/shots}"
mkdir -p "$out"
qa_lock
qa_select_device
# Signing out already stops playback. Pause first so progress updates do not
# prevent Android's hierarchy dumper from reaching its idle condition.
qa_adb shell input keyevent KEYCODE_MEDIA_PAUSE
xml="$(mktemp "$QA_STATE/auth-shots.XXXXXX")"
restore_session=0
cleanup() {
  local result=$?
  rm -f "$xml"
  if [[ "$result" != 0 && "$restore_session" == 1 ]]; then
    qa_log 'Auth capture failed; attempting to restore the fixture session.'
    "$QA_ROOT/scripts/qa/login.sh" >>"$QA_STATE/auth-restore.log" 2>&1 ||
      qa_log "Fixture restore needs attention. Run login.sh; inspect $QA_STATE/auth-restore.log."
  fi
}
trap cleanup EXIT
qa_open beatly://login
sleep 2
qa_dump "$xml"
if ! qa_ui find --by class --value android.widget.EditText --index 2 <"$xml" >/dev/null 2>&1; then
  qa_open beatly://settings/account
  sleep 2
  qa_dump "$xml"
  grep -Fq 'http://10.0.2.2:4545' "$xml" ||
    qa_fail 'Current account is not the fixture. Refusing to sign it out.'
  coords=''
  for _ in {1..10}; do
    coords="$(qa_ui find --by text --value 'Sign out' <"$xml" 2>/dev/null)" ||
      coords="$(qa_ui find --by desc --value 'Sign out' <"$xml" 2>/dev/null)" || true
    [[ -n "$coords" ]] && break
    qa_adb shell input swipe 540 1950 540 600 300
    sleep 0.4
    qa_dump "$xml"
  done
  [[ -n "$coords" ]] || qa_fail 'Could not find the real Sign out action.'
  read -r x y _ <<<"$coords"
  qa_adb shell input tap "$x" "$y"
  sleep 1
  qa_dump "$xml"
  grep -Fq 'Sign out?' "$xml" || qa_fail 'Expected the sign-out confirmation dialog.'
  coords="$(qa_ui find --by text --value 'Sign out' <"$xml")" ||
    coords="$(qa_ui find --by desc --value 'Sign out' <"$xml")"
  read -r x y _ <<<"$coords"
  restore_session=1
  qa_adb shell input tap "$x" "$y"
  sleep 2
fi
restore_session=1
"$QA_ROOT/scripts/qa/shot.sh" welcome "$out/welcome.png" 2
"$QA_ROOT/scripts/qa/shot.sh" login "$out/login.png" 2
"$QA_ROOT/scripts/qa/login.sh"
restore_session=0
date -Is >"$out/.auth-captured"
qa_log 'Saved real Welcome/Login screenshots and restored the fixture session.'
