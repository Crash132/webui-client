#!/usr/bin/env bash
# Prints notes for a release: one line for each change since the tag before it. Usage: release-notes.sh <tag>
set -euo pipefail
tag=$1
previous=$(git describe --tags --abbrev=0 "$tag^" 2>/dev/null || true)
range=${previous:+$previous..}$tag
list() { git log --reverse --no-merges --format='- %s' "$range" -- "$@"; }

# Changes to only these make no difference to someone using the app, unless there is nothing else to tell.
notes=$(list . ':!.github' ':!scripts' ':!test' ':!*.md')
printf '%s\n' "${notes:-$(list .)}"
if [ -n "$previous" ] && [ -n "${GITHUB_REPOSITORY:-}" ]; then
  printf '\n[All changes since %s](https://github.com/%s/compare/%s...%s)\n' "$previous" "$GITHUB_REPOSITORY" "$previous" "$tag"
fi
