#!/usr/bin/env bash
# Safety regressions with fake ADB. Does not interact with any running device.
source "$(dirname "$0")/common.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cat >"$tmp/adb" <<'MOCK'
#!/usr/bin/env bash
[[ ! -e /proc/$$/fd/9 && ! -e /proc/$$/fd/8 ]] || { echo 'LOCK DESCRIPTOR LEAKED TO ADB' >&2; exit 98; }
if [[ "$1" == devices ]]; then
  printf 'List of devices attached\nemulator-5554 device\nemulator-5556 device\nemulator-5584 device\nemulator-5560 device\n'
elif [[ "$3" == shell && "$4" == -n && "$5" == getprop ]]; then
  case "$2" in
    emulator-5554) echo Fintime_QA_35 ;;
    emulator-5556) echo Fintime_QA_36 ;;
    emulator-5584) echo SideA_Console_API35 ;;
    emulator-5560) echo Beatly_QA_36 ;;
  esac
elif [[ "$3" == shell && "$4" == echo ]]; then
  cat >/dev/null
  echo done
else
  echo 'UNEXPECTED MUTATION OR STDIN-CONSUMING SHELL' >&2
  exit 99
fi
MOCK
chmod +x "$tmp/adb"
QA_ADB="$tmp/adb"
QA_LOCK="$tmp/mock-device.lock"
qa_lock
exec 8>"$tmp/mock-build.lock"
[[ "$(qa_find_device)" == emulator-5560 ]]
for wrong in emulator-5554 emulator-5556 emulator-5584; do
  if (QA_SERIAL="$wrong"; qa_adb install fake.apk) >"$tmp/output" 2>&1; then
    qa_fail "Safety check allowed $wrong"
  fi
  grep -q 'Refusing device command' "$tmp/output"
done
QA_SERIAL=emulator-5560
printf 'one\ntwo\nthree\n' >"$tmp/rows"
seen=0
while read -r row; do
  qa_adb shell echo "$row" >"$tmp/output"
  seen=$((seen + 1))
done <"$tmp/rows"
[[ "$seen" == 3 ]]
xml='<hierarchy><node class="android.widget.EditText" text="secret-value" password="true" bounds="[10,20][110,60]"/><node text="Search" content-desc="Find music" bounds="[20,80][120,180]"/></hierarchy>'
printf '%s' "$xml" | qa_ui redact >"$tmp/ui.xml"
! grep -q secret-value "$tmp/ui.xml"
[[ "$(qa_ui find --by desc --value 'Find music' <"$tmp/ui.xml")" == '70 130 20 80 120 180' ]]
qa_ui find --by desc --value 'Find music' --equals Search <"$tmp/ui.xml" >/dev/null
if qa_ui find --by desc --value 'Find music' --equals Wrong <"$tmp/ui.xml" >"$tmp/output" 2>&1; then
  qa_fail 'Field-value guard accepted an unexpected value.'
fi
[[ "$(qa_ui find --by class --value android.widget.EditText <"$tmp/ui.xml")" == '60 40 10 20 110 60' ]]
qa_log 'PASS: Beatly selection, foreign-device refusal, daemon descriptor closure, route-loop stdin isolation, redaction and bounds.'
