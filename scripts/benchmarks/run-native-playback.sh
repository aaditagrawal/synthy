#!/usr/bin/env bash
# Run against the separately installed fixture-only benchmark APK on our verified QA AVD.
source "$(dirname "$0")/../qa/common.sh"
qa_lock
qa_select_device
ROOT="$QA_ROOT/artifacts/playback-hillclimb-20261028"
BENCH=dev.rill.playbackbench
qa_adb install -r "$QA_ROOT/scripts/benchmarks/native-playback/build/outputs/apk/debug/RillPlaybackBenchmark-debug.apk" >/dev/null
qa_adb reverse tcp:47891 tcp:47891
for trial in 1 2 3; do
  for mode in baseline candidate; do
    qa_adb shell am force-stop "$BENCH"
    qa_adb shell run-as "$BENCH" rm -f files/result.json
    curl --fail --silent --request POST http://127.0.0.1:47891/reset >/dev/null
    qa_adb shell am start -n "$BENCH/expo.modules.audio.BenchmarkActivity" --es mode "$mode" --ei trial "$trial" >/dev/null
    found=0
    for tick in $(seq 1 120); do
      if qa_adb shell run-as "$BENCH" cat files/result.json > "$ROOT/native-$mode-$trial.json" 2>/dev/null; then found=1; break; fi
      sleep 1
    done
    [[ "$found" == 1 ]] || qa_fail "Benchmark timed out: $mode $trial"
    curl --fail --silent http://127.0.0.1:47891/stats > "$ROOT/network-$mode-$trial.json"
    cat "$ROOT/native-$mode-$trial.json"
    echo
  done
done
