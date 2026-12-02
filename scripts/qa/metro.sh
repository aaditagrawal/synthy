#!/usr/bin/env bash
# Start/recover only this checkout's Metro without waiting for a native build.
source "$(dirname "$0")/common.sh"
exec 7>/tmp/beatly-metro.lock
flock -w 120 7 || qa_fail 'Timed out waiting for the Metro launcher.'
cd "$QA_ROOT"
metro_ready() {
  [[ "$(curl --max-time 2 -fsS http://127.0.0.1:8081/status 2>/dev/null)" == packager-status:running ]]
}
metro_owner() {
  local pid
  pid="$(lsof -nP -t -iTCP:8081 -sTCP:LISTEN 2>/dev/null | head -1)" || return 1
  [[ -n "$pid" && "$(readlink "/proc/$pid/cwd")" == "$QA_ROOT" ]] || return 1
  # CWD alone does not prove this is Metro; never terminate another local tool.
  tr '\0' ' ' <"/proc/$pid/cmdline" | grep -Eq 'expo.*start' || return 1
  printf '%s\n' "$pid"
}
if ss -H -ltn | awk '{print $4}' | grep -Eq ':8081$'; then
  metro_pid="$(metro_owner)" || qa_fail 'Port 8081 belongs to another process/checkout. Resolve the port conflict without stopping that process.'
  ci_mode=0
  if tr '\0' '\n' <"/proc/$metro_pid/environ" | grep -Eq '^CI=(1|true)$'; then ci_mode=1; fi
  if [[ "${1:-}" == --stop || "$ci_mode" == 1 ]] || ! metro_ready; then
    if [[ "${1:-}" != --stop && "$ci_mode" != 1 ]]; then
      for _ in {1..30}; do metro_ready && break; sleep 1; done
    fi
    if [[ "${1:-}" == --stop || "$ci_mode" == 1 ]] || ! metro_ready; then
      metro_pid="$(metro_owner)" || qa_fail 'Port owner changed; refusing to stop it.'
      kill "$metro_pid"
      for _ in {1..20}; do kill -0 "$metro_pid" 2>/dev/null || break; sleep 1; done
      kill -0 "$metro_pid" 2>/dev/null && qa_fail 'Metro did not stop after SIGTERM.'
    fi
  fi
fi
if [[ "${1:-}" == --stop ]]; then
  rm -f "$QA_STATE/metro.pid"
  qa_log 'Beatly Metro stopped.'
  exit 0
fi
if ! metro_ready; then
  qa_log "Starting persistent Metro with file watching on 0.0.0.0:8081; log $QA_STATE/metro.log"
  if [[ -f "$QA_STATE/metro.log" ]]; then mv "$QA_STATE/metro.log" "$QA_STATE/metro.previous.log"; fi
  # CI mode disables Metro watching in SDK 58. Unset it even if the caller uses CI.
  nohup setsid env -u CI EXPO_NO_TELEMETRY=1 NODE_ENV=development \
    bunx expo start --dev-client --host lan --port 8081 --max-workers 2 \
    >"$QA_STATE/metro.log" 2>&1 </dev/null 7>&- 8>&- 9>&- &
  printf '%s\n' "$!" >"$QA_STATE/metro-launcher.pid"
  for _ in {1..60}; do metro_ready && break; sleep 1; done
  metro_ready || qa_fail "Metro failed to start; inspect $QA_STATE/metro.log"
fi
metro_owner >"$QA_STATE/metro.pid" || qa_fail 'Could not verify Metro ownership.'
qa_log "Metro ready, PID $(cat "$QA_STATE/metro.pid")"
