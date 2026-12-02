#!/usr/bin/env bash
source "$(dirname "$0")/common.sh"
[[ $# -ge 2 && $# -le 3 ]] || qa_fail 'Usage: shot.sh <route-or-beatly-deeplink> <out.png> [waitSec=3]'
wait_sec="${3:-3}"
[[ "$wait_sec" =~ ^[0-9]+([.][0-9]+)?$ ]] || qa_fail 'waitSec must be a nonnegative number'
[[ "$2" == *.png && "$2" != *@402.png ]] || qa_fail 'Output must end in .png and not @402.png'
qa_lock
qa_select_device
qa_open "$1"
sleep "$wait_sec"
rm -f "${2%.png}.ui.xml"
if [[ "${BEATLY_SHOT_UI:-0}" == 1 ]]; then
  if ! qa_dump "${2%.png}.ui.xml"; then
    rm -f "${2%.png}.ui.xml"
    qa_log 'UI hierarchy was unavailable; capturing the screenshot anyway.'
  fi
fi
qa_capture "$2"
