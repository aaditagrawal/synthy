#!/usr/bin/env bash
set -euo pipefail
[[ $# == 3 ]] || { echo 'Usage: compare.sh <shot.png> <reference-crop.png> <out.png>' >&2; exit 2; }
[[ -f "$1" && -f "$2" ]] || { echo 'Both input images must exist.' >&2; exit 2; }
[[ "$1" != "$3" && "$2" != "$3" ]] || { echo 'Use a separate output path.' >&2; exit 2; }
mkdir -p "$(dirname "$3")"
# Preserve aspect ratios; Android and the reference phone have different heights.
convert \( "$1" -resize 402x \) \( "$2" -resize 402x \) \
  -background '#181818' -gravity north +append +repage "$3"
printf '%s\n' "$3"
