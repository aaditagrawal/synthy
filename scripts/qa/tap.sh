#!/usr/bin/env bash
source "$(dirname "$0")/common.sh"
[[ $# -ge 2 ]] || qa_fail 'Usage: tap.sh <x-px> <y-px> | --text|--desc|--id <label> [--contains] [--index N]'
qa_lock
qa_select_device
if [[ "$1" =~ ^[0-9]+$ && "$2" =~ ^[0-9]+$ && $# == 2 ]]; then
  qa_adb shell input tap "$1" "$2"
else
  case "$1" in
    --text) by=text ;; --desc) by=desc ;; --id) by=id ;;
    *) qa_fail 'Expected physical pixel coordinates, --text, --desc or --id' ;;
  esac
  value="$2"; shift 2
  xml="$(mktemp "$QA_STATE/tap.XXXXXX")"
  trap 'rm -f "$xml"' EXIT
  qa_dump "$xml"
  coords="$(qa_ui find --by "$by" --value "$value" "$@" <"$xml")"
  read -r x y _ <<<"$coords"
  qa_adb shell input tap "$x" "$y"
fi
