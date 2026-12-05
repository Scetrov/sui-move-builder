#!/usr/bin/env bash
set -euo pipefail

if (( $# < 2 || $# > 3 )); then
  printf 'Usage: bash scripts/maintenance/run-canary.sh STATE_DIR REVIEWED_RECIPE_COMMIT [RETRY_LANE]\n' >&2
  exit 2
fi
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
state=$1
umask 077
mkdir -p -- "$state"
# Exit 75 only when another run holds this lock. Do not write success or queue.
set +e
flock --nonblock --conflict-exit-code 75 "$state/canary.lock" \
  timeout --signal=TERM --kill-after=30s 2h node "$repo/scripts/maintenance/canary-once.mjs" "$@"
result=$?
set -e
if [[ "$result" == 75 ]]; then
  printf 'Sui maintenance skipped: another run holds the canary lock.\n'
  exit 0
fi
exit "$result"
