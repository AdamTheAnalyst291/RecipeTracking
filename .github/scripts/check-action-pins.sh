#!/usr/bin/env bash
# Fails if any `uses:` in the workflows or composite actions points at a tag or a branch
# instead of a full 40-character commit SHA (card SEC2). A tag can be moved to other code
# (tj-actions, March 2025); a commit SHA can't. Local actions (`./...`) are allowed, and a
# `docker://` image must be pinned by its sha256 digest.
#
#   bash .github/scripts/check-action-pins.sh            # every workflow and composite action
#   bash .github/scripts/check-action-pins.sh FILE...    # just these files
#
# Pin form, which Dependabot keeps up to date (it moves the SHA and the version comment):
#   - uses: actions/checkout@<40-hex commit SHA> # v7.0.0
#
# With no arguments it also checks that Dependabot watches every composite action:
# `directory: "/"` covers .github/workflows only, so each .github/actions/<name> folder
# must be listed in .github/dependabot.yml or its pins would never be updated.
#
# It reads lines, not YAML: a line inside a `run: |` block that starts with `uses:` is
# checked too. That errs on the side of failing, which is the safe side.
set -uo pipefail

bad=0
if [ "$#" -eq 0 ]; then
  shopt -s nullglob
  set -- .github/workflows/*.yml .github/workflows/*.yaml \
    .github/actions/*/action.yml .github/actions/*/action.yaml
  if [ "$#" -eq 0 ]; then
    echo "::error::No workflows found; run this from the repository root."
    exit 1
  fi
  for dir in .github/actions/*/; do
    dir="/${dir%/}"
    if ! grep -qE "^[[:space:]]*-[[:space:]]*[\"']?${dir}[\"']?[[:space:]]*(#.*)?\$" .github/dependabot.yml 2> /dev/null; then
      echo "::error file=.github/dependabot.yml::$dir isn't in the github-actions entry's directories, so Dependabot won't update its pins."
      bad=$((bad + 1))
    fi
  done
fi

for file in "$@"; do
  lineno=0
  while IFS= read -r line || [ -n "$line" ]; do
    lineno=$((lineno + 1))
    # A `uses:` key: a list item (`- uses:`), a plain key, or inside a flow map
    # (`{ uses: ... }`), not in a comment.
    [[ "$line" =~ (^[[:space:]]*(-[[:space:]]+)?|[{,][[:space:]]*)uses:[[:space:]]*([^[:space:]#,}]+) ]] || continue
    ref="${BASH_REMATCH[3]}"
    ref="${ref%\"}"; ref="${ref#\"}"; ref="${ref%\'}"; ref="${ref#\'}"

    case "$ref" in
      ./*) continue ;;
      docker://*@sha256:*)
        [[ "${ref##*@sha256:}" =~ ^[0-9a-f]{64}$ ]] && continue ;;
      docker://*) ;;
      *@*)
        [[ "${ref##*@}" =~ ^[0-9a-f]{40}$ ]] && continue ;;
    esac

    echo "::error file=$file,line=$lineno::$file:$lineno: $ref is not pinned to a full commit SHA (or, for docker://, a sha256 digest)."
    bad=$((bad + 1))
  done < "$file"
done

if [ "$bad" -gt 0 ]; then
  echo "$bad problem(s). Pin each uses: to the release's commit SHA with the version in a comment, e.g. 'uses: actions/checkout@<sha> # v7.0.0', and list every composite action's folder in .github/dependabot.yml."
  exit 1
fi
echo "Every uses: is pinned to a commit SHA or is a local action."
