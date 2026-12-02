#!/usr/bin/env bash
# Two checks that keep the skill portable:
#  1. no name from your own projects survives in the skill (assets, docs,
#     scripts). List them, one extended regex, in scripts/banned.local (never
#     commit it); the check is skipped when the file is absent;
#  2. every __DS_*__ placeholder in assets/ is one install.sh knows how to fill.
# Exit 1 on either. Run before shipping a change to the harness.
set -uo pipefail
SKILL="$(cd "$(dirname "$0")/.." && pwd)"
cd "$SKILL"
fail=0

BANNED=$(cat scripts/banned.local 2>/dev/null | tr -d '\n')
hits=""
[ -n "$BANNED" ] && hits=$(grep -rniE "$BANNED" --exclude-dir=node_modules --exclude=banned.local . || true)
if [ -n "$hits" ]; then
  echo "lint: project-specific names found:"; echo "$hits"; fail=1
fi

known=$(grep -oE "__DS_[A-Z_]+__" scripts/install.sh 2>/dev/null | sort -u)
used=$(grep -rhoE "__DS_[A-Z_]+__" assets | sort -u)
unknown=$(comm -23 <(echo "$used") <(echo "$known"))
if [ -n "$unknown" ]; then
  echo "lint: placeholders install.sh does not fill:"; echo "$unknown"; fail=1
fi
[ $fail -eq 0 ] && echo "lint: clean ($(echo "$used" | wc -l | tr -d ' ') placeholders, all known)"
exit $fail
