#!/usr/bin/env bash
# Checks a packaged migrator (card SEC2): compiled code, mssql and migrations are there, and
# it loads. Run with no server named, it loads every module (mssql included), says what to
# set and exits 1 before connecting. Needs node; signs in to nothing.
#
#   bash .github/scripts/check-migrator.sh DIR
set -euo pipefail
dir="${1:?usage: check-migrator.sh DIR}"

for f in dist/cli.js node_modules/mssql/package.json; do
  [ -f "$dir/$f" ] || { echo "::error::The migrator has no $f"; exit 1; }
done
ls "$dir"/migrations/*.sql > /dev/null || { echo "::error::The migrator has no migrations"; exit 1; }
# The exit code is expected to be 1, so don't let -e stop here: the message is the check.
out=$(env -u SQL_SERVER -u SQL_DATABASE node "$dir/dist/cli.js" 2>&1) || true
grep -qF "Set SQL_SERVER and SQL_DATABASE." <<< "$out" || { echo "$out"; echo "::error::The migrator doesn't start"; exit 1; }
echo "Migrator looks complete: $(ls "$dir"/migrations/*.sql | wc -l) migrations"
