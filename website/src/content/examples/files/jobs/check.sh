#!/bin/sh
# Usage: ./check.sh "Order emails"
# Ends with 0 if the flow passed and no work behind it was seen to fail,
# 1 if not, and 2 if it couldn't be tried.
flow=${1:-"Order emails"}

auxin up Emails >&2 || exit
trap 'auxin down Emails >&2' EXIT

auxin flow run "$flow" --wait --json > run.json
code=$?

# What went wrong behind a response that was fine.
if [ $code -eq 1 ]; then
  jq -r '.failedWork[]? | "\(.service) \(.state): \(.text)"' run.json
fi
exit $code
