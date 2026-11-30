#!/usr/bin/env bash
# Packages the database migrator into build/db and checks it (card SEC2): compiled code,
# migrations and production dependencies (mssql) only, in a flat node_modules like the
# API's. Deploy Prod's build job and the pull request workflow both run this, so a broken
# package or check shows up on the pull request. Run from the repository root, once
# pnpm has installed and @kitchen/db is built. Signs in to nothing.
#
#   bash .github/scripts/package-migrator.sh
set -euo pipefail

pnpm --filter @kitchen/db deploy --prod --config.node-linker=hoisted build/db
bash "$(dirname "$0")/check-migrator.sh" build/db
