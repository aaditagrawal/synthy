#!/usr/bin/env bash
# Signs in through the real Android UI, using only the disposable fixture.
source "$(dirname "$0")/common.sh"
set +x
qa_lock
qa_select_device
qa_open beatly://login
sleep 3
xml="$(mktemp "$QA_STATE/login.XXXXXX")"
trap 'rm -f "$xml"; unset ND_TEST_PASSWORD' EXIT
qa_dump "$xml"
if ! qa_ui find --by class --value android.widget.EditText --index 2 <"$xml" >/dev/null 2>&1; then
  # The app redirects authenticated users away from /login. Verify its local
  # account screen before treating a repeated login request as already satisfied.
  qa_open beatly://settings/account
  sleep 2
  qa_dump "$xml"
  if grep -Fq 'http://10.0.2.2:4545' "$xml"; then
    [[ -f /tmp/shear-nd-test.env ]] || qa_fail 'Missing fixture credential file.'
    source /tmp/shear-nd-test.env
    if [[ -n "${ND_TEST_USER:-}" ]] && grep -Fq "$ND_TEST_USER" "$xml"; then
      qa_open beatly://
      qa_log 'Already signed into the verified fixture server and user.'
      exit 0
    fi
  fi
  qa_fail 'Login fields are unavailable and no fixture session was confirmed. Expected server, username, password, then Log In. Inspect the screen with ui-dump.sh.'
fi
[[ -f /tmp/shear-nd-test.env ]] || qa_fail 'Missing /tmp/shear-nd-test.env fixture credentials.'
set +x
source /tmp/shear-nd-test.env
: "${ND_TEST_USER:?Missing fixture username}" "${ND_TEST_PASSWORD:?Missing fixture password}"
# The URL is deliberately fixed to the disposable fixture.
server=http://10.0.2.2:4545
fill_field() {
  local index="$1" text="$2" coords x y
  qa_dump "$xml"
  coords="$(qa_ui find --by class --value android.widget.EditText --index "$index" <"$xml")"
  read -r x y _ <<<"$coords"
  qa_adb shell input tap "$x" "$y"
  sleep 0.3
  printf '%s' "$text" | "$QA_ROOT/scripts/qa/type.sh" --clear --stdin
  # Hide the IME after each field so layout/field indices stay stable.
  # Automation can already have hidden it; Back in that case leaves Login.
  local ime
  ime="$(qa_adb shell dumpsys input_method | sed -n '/mInputShown=/p; /mIsInputViewShown=/p')"
  if [[ "$ime" == *'mInputShown=true'* || "$ime" == *'mIsInputViewShown=true'* ]]; then
    qa_adb shell input keyevent KEYCODE_BACK
  fi
}
fill_field 0 "$server"
fill_field 1 "$ND_TEST_USER"
fill_field 2 "$ND_TEST_PASSWORD"
unset ND_TEST_PASSWORD
qa_dump "$xml"
# Confirm the actual server field before permitting the form to submit.
qa_ui find --by class --value android.widget.EditText --index 0 --equals "$server" <"$xml" >/dev/null ||
  qa_fail 'Fixture server field was not entered correctly. Refusing to submit.'
qa_ui find --by class --value android.widget.EditText --index 1 --equals "$ND_TEST_USER" <"$xml" >/dev/null ||
  qa_fail 'Fixture username field was not entered correctly. Refusing to submit.'
coords="$(qa_ui find --by text --value 'Log In' <"$xml")" ||
  coords="$(qa_ui find --by desc --value 'Log In' <"$xml")"
read -r x y _ <<<"$coords"
qa_adb shell input tap "$x" "$y"
for _ in {1..30}; do
  sleep 2
  qa_dump "$xml"
  if ! qa_ui find --by class --value android.widget.EditText --index 2 <"$xml" >/dev/null 2>&1; then
    # Navigation alone is not proof of a successful sign-in. Require home content.
    if grep -Eiq 'Hello,|Trending now|Recently played|Your favorites' "$xml"; then
      qa_log 'Signed into the fixture through the real login screen.'
      exit 0
    fi
  fi
done
qa_fail 'Login was not confirmed. Inspect the screen with ui-dump.sh; no password was logged.'
