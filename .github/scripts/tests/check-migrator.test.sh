#!/usr/bin/env bash
# Tests for check-migrator.sh against small fixture packages. Nothing leaves the machine.
#   bash .github/scripts/tests/check-migrator.test.sh
set -uo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
script="$here/../check-migrator.sh"
failures=0

# What the real cli.js does with no server named: say so and exit 1.
starts='console.error("Set SQL_SERVER and SQL_DATABASE."); process.exit(1);'

# A packaged migrator with everything the check looks for.
fixture() {
  local dir="$1"
  mkdir -p "$dir/dist" "$dir/migrations" "$dir/node_modules/mssql"
  echo "$starts" > "$dir/dist/cli.js"
  echo '{}' > "$dir/node_modules/mssql/package.json"
  echo 'SELECT 1;' > "$dir/migrations/0001_base.sql"
}

# check <name> <expected exit code> <expected text in output> <shell that changes the fixture>
check() {
  local name="$1" want_code="$2" want_text="$3" change="$4"
  local work out code
  work="$(mktemp -d)"
  fixture "$work/db"
  (cd "$work/db" && eval "$change")
  out="$(bash "$script" "$work/db" 2>&1)"
  code=$?
  if [ "$code" -ne "$want_code" ]; then
    echo "FAIL: $name: exit $code, want $want_code"; echo "$out"; failures=$((failures + 1))
  elif ! grep -qF -- "$want_text" <<< "$out"; then
    echo "FAIL: $name: output lacks '$want_text'"; echo "$out"; failures=$((failures + 1))
  else
    echo "ok: $name"
  fi
  rm -rf "$work"
}

check "a migrator that stops for want of a server passes, though it exits 1" 0 "Migrator looks complete: 1 migrations" ":"

check "server settings in the environment don't reach the migrator" 0 "Migrator looks complete" \
  "echo 'if (process.env.SQL_SERVER || process.env.SQL_DATABASE) process.exit(2); $starts' > dist/cli.js; export SQL_SERVER=x SQL_DATABASE=y"

check "a missing cli.js fails" 1 "::error::The migrator has no dist/cli.js" "rm dist/cli.js"

check "a missing mssql fails" 1 "::error::The migrator has no node_modules/mssql/package.json" "rm node_modules/mssql/package.json"

check "no migrations fails" 1 "::error::The migrator has no migrations" "rm migrations/*.sql"

check "a module that can't load fails" 1 "::error::The migrator doesn't start" \
  "echo 'require(\"no-such-module\");' > dist/cli.js"

check "a failed start shows what the migrator printed" 1 "no-such-module" \
  "echo 'require(\"no-such-module\");' > dist/cli.js"

check "a migrator that says nothing and succeeds fails" 1 "::error::The migrator doesn't start" \
  "echo '' > dist/cli.js"

if [ "$failures" -gt 0 ]; then echo "$failures failed"; exit 1; fi
echo "All passed"
