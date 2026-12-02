#!/usr/bin/env bash
source "$(dirname "$0")/../qa/common.sh"
qa_lock
qa_select_device
qa_adb shell am force-stop dev.rill.playbackbench
qa_adb shell run-as dev.rill.playbackbench rm -f files/result.json
qa_adb shell am start -n dev.rill.playbackbench/expo.modules.audio.BenchmarkActivity --es mode contracts >/dev/null
for tick in $(seq 1 60); do
  if qa_adb shell run-as dev.rill.playbackbench cat files/result.json > "$QA_ROOT/artifacts/playback-hillclimb-20261028/native-cache-contracts.json" 2>/dev/null; then exit 0; fi
  sleep 1
done
qa_fail 'Native cache contract checks timed out.'
