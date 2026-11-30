#!/usr/bin/env bash
# Tests for check-action-pins.sh against small fixture workflows. Nothing leaves the machine.
#   bash .github/scripts/tests/check-action-pins.test.sh
set -uo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
script="$here/../check-action-pins.sh"
failures=0
sha=0123456789abcdef0123456789abcdef01234567
digest=sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef

# check <name> <expected exit code> <expected text in output, or ""> <workflow body>
check() {
  local name="$1" want_code="$2" want_text="$3" body="$4"
  local work out code
  work="$(mktemp -d)"
  printf '%s\n' "$body" > "$work/workflow.yml"
  out="$(bash "$script" "$work/workflow.yml" 2>&1)"
  code=$?
  if [ "$code" -ne "$want_code" ]; then
    echo "FAIL: $name: exit $code, want $want_code"; echo "$out"; failures=$((failures + 1))
  elif [ -n "$want_text" ] && ! grep -qF -- "$want_text" <<< "$out"; then
    echo "FAIL: $name: output lacks '$want_text'"; echo "$out"; failures=$((failures + 1))
  else
    echo "ok: $name"
  fi
  rm -rf "$work"
}

check "a step pinned to a commit SHA passes" 0 "" "
    steps:
      - uses: actions/checkout@$sha # v7.0.0"

check "a quoted SHA pin passes" 0 "" "
      - uses: \"azure/login@$sha\" # v3.0.0"

check "a named step pinned to a SHA passes" 0 "" "
      - name: Restore cache
        uses: actions/cache@$sha # v6.0.0"

check "a release tag fails, naming the file and line" 1 "workflow.yml:3: actions/checkout@v7" "
    steps:
      - uses: actions/checkout@v7"

check "a full version tag fails" 1 "hashicorp/setup-terraform@v4.0.0" "
      - uses: hashicorp/setup-terraform@v4.0.0"

check "a branch fails" 1 "pnpm/action-setup@main" "
      - uses: pnpm/action-setup@main"

check "a short SHA fails" 1 "actions/checkout@0123456" "
      - uses: actions/checkout@0123456"

check "an uppercase 40-character ref is not a SHA" 1 "actions/checkout@" "
      - uses: actions/checkout@0123456789ABCDEF0123456789ABCDEF01234567"

check "an action with no ref fails" 1 "some/action" "
      - uses: some/action"

check "a reusable workflow on a tag fails" 1 "octo/repo/.github/workflows/ci.yml@v1" "
    uses: octo/repo/.github/workflows/ci.yml@v1"

check "a reusable workflow pinned to a SHA passes" 0 "" "
    uses: octo/repo/.github/workflows/ci.yml@$sha # v1.2.0"

check "a local action passes" 0 "" "
      - uses: ./.github/actions/build-kitchen"

check "a docker image pinned by digest passes" 0 "" "
      - uses: docker://alpine@$digest # 3.20"

check "a docker image with a short digest fails" 1 "docker://alpine@sha256:0123" "
      - uses: docker://alpine@sha256:0123"

check "a docker image on a tag fails" 1 "docker://alpine:3.20" "
      - uses: docker://alpine:3.20"

check "every bad line is reported, and the error is a GitHub annotation" 1 "::error file=" "
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7"

check "a commented-out uses line is ignored" 0 "" "
      # - uses: actions/checkout@v7
      - run: echo 'uses: actions/checkout@v7'"

check "a tag in a flow map fails" 1 "actions/checkout@v7" "
      - { uses: actions/checkout@v7, with: { fetch-depth: 0 } }"

check "a SHA in a flow map passes" 0 "" "
      - {name: x, uses: actions/checkout@$sha}"

# With no arguments it scans a repository's workflows and composite actions, and checks
# Dependabot lists every composite action's folder.
# repo_check <name> <expected exit code> <expected text, or ""> <dependabot directories lines>
repo_check() {
  local name="$1" want_code="$2" want_text="$3" dirs="$4" work out code
  work="$(mktemp -d)"
  mkdir -p "$work/.github/workflows" "$work/.github/actions/build"
  printf '    steps:\n      - uses: actions/checkout@%s # v7.0.0\n' "$sha" > "$work/.github/workflows/ci.yml"
  printf 'runs:\n  using: composite\n  steps:\n    - uses: actions/setup-node@%s # v7.0.0\n' "$sha" > "$work/.github/actions/build/action.yml"
  printf 'version: 2\nupdates:\n  - package-ecosystem: "github-actions"\n    directories:\n%s\n' "$dirs" > "$work/.github/dependabot.yml"
  out="$(cd "$work" && bash "$script" 2>&1)"
  code=$?
  if [ "$code" -ne "$want_code" ]; then
    echo "FAIL: $name: exit $code, want $want_code"; echo "$out"; failures=$((failures + 1))
  elif [ -n "$want_text" ] && ! grep -qF -- "$want_text" <<< "$out"; then
    echo "FAIL: $name: output lacks '$want_text'"; echo "$out"; failures=$((failures + 1))
  else
    echo "ok: $name"
  fi
  rm -rf "$work"
}

repo_check "a repo whose composite action Dependabot watches passes" 0 "" '      - "/"
      - "/.github/actions/build"'

repo_check "a composite action missing from dependabot.yml fails" 1 "/.github/actions/build isn't in" '      - "/"'

repo_check "a longer folder name doesn't count as the action's" 1 "/.github/actions/build isn't in" '      - "/"
      - "/.github/actions/build-other"'

(cd "$here/../../.." && bash "$script") > /dev/null 2>&1
code=$?
if [ "$code" -eq 0 ]; then echo "ok: the repository's own workflows are pinned and watched"
else echo "FAIL: the repository's own workflows are not all pinned and watched"; failures=$((failures + 1)); fi

if [ "$failures" -gt 0 ]; then echo "$failures failed"; exit 1; fi
echo "All passed"
