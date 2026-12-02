#!/usr/bin/env bash
# Prints only the dedicated emulator serial to stdout.
source "$(dirname "$0")/common.sh"
qa_lock

QA_SERIAL="$(qa_find_device)" || QA_SERIAL=''
if [[ -z "$QA_SERIAL" ]]; then
  # Pick a free console/ADB port pair. Never kill another emulator to free a port.
  port=5560
  while ss -H -ltn | awk '{print $4}' | grep -Eq ":($port|$((port + 1)))$"; do
    port=$((port + 2))
    ((port < 5680)) || qa_fail "No free emulator port pair"
  done
  qa_log "Starting $QA_AVD headless at emulator-$port, RAM 3072 MB"
  emulator_args=(-avd "$QA_AVD" -port "$port" -no-window -no-audio -no-boot-anim
    -no-snapshot -memory 3072 -cores 2 -gpu swiftshader_indirect)
  container=''
  if [[ -r /dev/kvm && -w /dev/kvm ]]; then
    nohup setsid "$ANDROID_HOME/emulator/emulator" "${emulator_args[@]}" \
      >"$QA_STATE/emulator.log" 2>&1 </dev/null 9>&- 8>&- &
    launcher_pid=$!
    printf '%s\n' "$launcher_pid" >"$QA_STATE/emulator.pid"
  else
    # This workstation grants KVM to containers, not the login shell. Reuse the
    # installed image and pass KVM's numeric group without changing host ACLs.
    docker image inspect side-a-emulator:local >/dev/null 2>&1 ||
      qa_fail 'KVM inaccessible and the local side-a-emulator:local image is missing.'
    container=shear-time-beatly-qa
    if docker container inspect "$container" >/dev/null 2>&1; then
      owner="$(docker inspect "$container" --format '{{index .Config.Labels "beatly.qa.checkout"}}')"
      [[ "$owner" == "$QA_ROOT" ]] || qa_fail "Refusing foreign container $container"
      [[ "$(docker inspect "$container" --format '{{.State.Running}}')" == false ]] ||
        qa_fail "$container is running but not connected to ADB. Inspect docker logs; do not launch a duplicate."
      docker rm "$container" >/dev/null
    fi
    avd_dir="${ANDROID_AVD_HOME:-$HOME/.android/avd}"
    mkdir -p "$QA_STATE/android-home"
    docker run -d --name "$container" --label "beatly.qa.checkout=$QA_ROOT" \
      --network host --device /dev/kvm --user "$(id -u):$(id -g)" \
      --group-add "$(stat -c %g /dev/kvm)" --security-opt no-new-privileges \
      -e HOME="$QA_STATE/android-home" -e ANDROID_AVD_HOME="$avd_dir" \
      -e ANDROID_SDK_ROOT=/sdk -v "$ANDROID_HOME:/sdk:ro" \
      -v "$QA_STATE:$QA_STATE" \
      -v "$avd_dir/$QA_AVD.ini:$avd_dir/$QA_AVD.ini:ro" \
      -v "$avd_dir/$QA_AVD.avd:$avd_dir/$QA_AVD.avd" \
      side-a-emulator:local "${emulator_args[@]}" >"$QA_STATE/emulator-container.id"
    qa_log "Started dedicated container $container; docker logs $container"
  fi
  deadline=$((SECONDS + 240))
  until QA_SERIAL="$(qa_find_device)"; do
    if [[ -n "$container" ]]; then
      docker logs "$container" >"$QA_STATE/emulator.log" 2>&1
      [[ "$(docker inspect "$container" --format '{{.State.Running}}')" == true ]] ||
        qa_fail "Emulator container exited; inspect $QA_STATE/emulator.log"
    else
      kill -0 "$launcher_pid" 2>/dev/null || qa_fail "Emulator exited; inspect $QA_STATE/emulator.log"
    fi
    ((SECONDS < deadline)) || qa_fail "AVD did not connect; inspect $QA_STATE/emulator.log"
    sleep 2
  done
fi
export QA_SERIAL
deadline=$((SECONDS + 240))
until [[ "$(qa_adb shell getprop sys.boot_completed | tr -d '\r')" == 1 ]]; do
  ((SECONDS < deadline)) || qa_fail "Boot timed out; inspect $QA_STATE/emulator.log"
  sleep 2
done
# PackageManager can lag sys.boot_completed on a cold boot.
until qa_adb shell pm path android 2>/dev/null | grep -q package:; do
  ((SECONDS < deadline)) || qa_fail "Android PackageManager did not become ready"
  sleep 2
done
qa_adb shell settings put global window_animation_scale 0
qa_adb shell settings put global transition_animation_scale 0
qa_adb shell settings put global animator_duration_scale 0
qa_adb shell settings put global stay_on_while_plugged_in 7
qa_adb shell settings put system screen_off_timeout 2147483647
qa_adb shell svc power stayon true
qa_adb shell input keyevent KEYCODE_WAKEUP
qa_adb shell wm dismiss-keyguard
printf '%s\n' "$QA_SERIAL" >"$QA_STATE/serial"
qa_log "$QA_AVD ready: $QA_SERIAL"
printf '%s\n' "$QA_SERIAL"
