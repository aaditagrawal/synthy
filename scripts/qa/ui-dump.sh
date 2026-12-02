#!/usr/bin/env bash
source "$(dirname "$0")/common.sh"
qa_lock
qa_select_device
xml="$(mktemp "$QA_STATE/ui.XXXXXX")"
trap 'rm -f "$xml"' EXIT
qa_dump "$xml"
case "${1:-}" in
  '') qa_ui list <"$xml" ;;
  --xml) cat "$xml" ;;
  --text|--desc|--id|--class)
    [[ $# -ge 2 ]] || qa_fail 'A selector value is required'
    by="${1#--}"; value="$2"; shift 2
    qa_ui find --by "$by" --value "$value" "$@" <"$xml"
    ;;
  *) qa_fail 'Usage: ui-dump.sh [--xml | --text|--desc|--id|--class <label> [--contains] [--index N]]' ;;
esac
