#!/usr/bin/env bash
# Use --stdin for credentials so they never enter command arguments or shell history.
source "$(dirname "$0")/common.sh"
clear=()
if [[ "${1:-}" == --clear ]]; then clear=(--clear); shift; fi
[[ $# == 1 ]] || qa_fail 'Usage: type.sh [--clear] <text|--stdin>'
qa_lock
qa_select_device
qa_assert_device
if [[ "$1" == --stdin ]]; then
  qa_ui type --adb "$QA_ADB" --serial "$QA_SERIAL" "${clear[@]}"
else
  printf '%s' "$1" | qa_ui type --adb "$QA_ADB" --serial "$QA_SERIAL" "${clear[@]}"
fi
