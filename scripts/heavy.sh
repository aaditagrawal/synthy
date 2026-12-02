#!/usr/bin/env bash
# Runs a memory-heavy command (whole-project tsc, full bun test, expo export, expo lint)
# under a machine-wide lock so parallel agents cannot exhaust RAM together.
# Usage: scripts/heavy.sh <command...>     e.g. scripts/heavy.sh bunx tsc --noEmit -p .
# Gradle builds use their own lock (/tmp/beatly-qa-build.lock) in scripts/build-android.sh and scripts/qa.
set -euo pipefail
[[ $# -gt 0 ]] || { echo 'usage: scripts/heavy.sh <command...>' >&2; exit 2; }

LOCK=/tmp/beatly-heavy.lock
exec 9>"$LOCK"
if ! flock -n 9; then
  echo "[heavy] waiting for another agent's heavy command to finish..." >&2
  flock -w 1800 9 || { echo '[heavy] timed out waiting for the heavy-command lock' >&2; exit 1; }
fi

# Refuse to start when the machine is already short on memory; wait for it to recover.
for _ in $(seq 1 60); do
  avail_mb=$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)
  (( avail_mb >= 4096 )) && break
  echo "[heavy] only ${avail_mb} MB available; waiting..." >&2
  sleep 10
done

export NODE_OPTIONS="${NODE_OPTIONS:-} --max-old-space-size=3072"
exec "$@"
