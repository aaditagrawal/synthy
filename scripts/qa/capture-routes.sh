#!/usr/bin/env bash
# Captures every architecture route with actual fixture IDs when available.
source "$(dirname "$0")/common.sh"
[[ $# -le 1 ]] || qa_fail 'Usage: capture-routes.sh [output-directory=/tmp/beatly-qa/shots]'
out="${1:-$QA_STATE/shots}"
mkdir -p "$out"
"$QA_ROOT/scripts/qa/auth-shots.sh" "$out"
[[ -f /tmp/shear-nd-test.env ]] || qa_fail 'Fixture credentials are missing.'
set +x
set -a
source /tmp/shear-nd-test.env
set +a
uv run --no-project python "$QA_ROOT/scripts/qa/fixture-routes.py" >"$QA_STATE/routes.tsv"
unset ND_TEST_PASSWORD
mkdir -p "$out"
printf 'screen\tdeeplink\tresult\n' >"$out/results.tsv"
while IFS=$'\t' read -r label link; do
  if [[ "$label" == welcome || "$label" == login ]] && [[ -f "$out/.auth-captured" ]]; then
    printf '%s\t%s\tcaptured while signed out\n' "$label" "$link" >>"$out/results.tsv"
    continue
  fi
  qa_log "Capturing $label"
  if "$QA_ROOT/scripts/qa/shot.sh" "$link" "$out/$label.png" "${BEATLY_SHOT_WAIT:-3}" </dev/null; then
    # Each capture is an independent transaction so other agents can take turns.
    result='captured (inspect content)'
    if [[ -f "$out/$label.ui.xml" ]]; then
      if grep -Eiq 'Unable to resolve module|SyntaxError|Render Error|Uncaught Error|TypeError|ReferenceError|Something went wrong' "$out/$label.ui.xml"; then
        result='error screen'
      elif grep -Eiq 'Unmatched Route|Page not found|This screen does not exist' "$out/$label.ui.xml"; then
        result='route missing'
      elif [[ "$label" != welcome && "$label" != login ]] && grep -Eiq 'Good music|Welcome back|Connect your server' "$out/$label.ui.xml"; then
        result='auth redirect'
      fi
    fi
    printf '%s\t%s\t%s\n' "$label" "$link" "$result" >>"$out/results.tsv"
  else
    printf '%s\t%s\tcapture failed\n' "$label" "$link" >>"$out/results.tsv"
  fi
done <"$QA_STATE/routes.tsv"
qa_log "Route evidence: $out/results.tsv. A screenshot alone does not prove the route rendered."
