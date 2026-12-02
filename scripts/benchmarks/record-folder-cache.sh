#!/usr/bin/env bash
# Requires a signed-in disposable fixture account with one library named "Music Library".
# DEVICE is the exact command returned by device_open for the QA emulator.
set -euo pipefail
[[ $# -eq 6 ]] || { echo "Usage: $0 DEVICE OUTPUT_DIR PROXY_LOG BUILD_LABEL FIRST LAST" >&2; exit 2; }
device=$1
dest=$2
log=$3
build=$4
mkdir -p "$dest"
for ((i=$5; i<=$6; i++)); do
  name="$build-$i"
  [[ ! -e "$dest/$name.mp4" ]] || { echo "Recording already exists: $name" >&2; exit 1; }
  "$device" open com.aaditagrawal.beatly synthy://settings --relaunch >/dev/null
  sleep 1
  start=$(wc -l < "$log")
  "$device" record start "$dest/$name.mp4" --scope device --fps 30 >/dev/null
  trap '"$device" record stop >/dev/null' EXIT
  screen=$("$device" snapshot -i)
  ref=$(awk '/button.*"Library,/{print $1;exit}' <<<"$screen")
  [[ -n $ref ]] || { echo 'Library button unavailable' >&2; exit 1; }
  "$device" press "$ref"
  sleep 2
  "$device" record stop
  trap - EXIT
  screen=$("$device" snapshot)
  [[ $screen == *'Library, Music Library'* ]] || { echo 'Folder label unavailable' >&2; exit 1; }
  count=$(wc -l < "$log")
  printf '%s,%d\n' "$name" "$((count-start))" | tee -a "$dest/folder-requests.csv"
done
