#!/usr/bin/env bash
# Tests for sql-firewall.sh with a fake `az` (the server's firewall rules are files in a
# folder) and a fake `curl` (the public IP services): nothing leaves the machine.
#   bash infra/scripts/tests/sql-firewall.test.sh
set -uo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
script="$here/../sql-firewall.sh"
failures=0
now=1765550000 # a fixed "now" (FIREWALL_NOW), so rule ages are exact

# setup [ip answers, one per IP service, space-separated; "-" means that service fails]
setup() {
  work="$(mktemp -d)"
  mkdir -p "$work/bin" "$work/rules"
  : > "$work/calls"
  : > "$work/github_env"
  echo "0.0.0.0" > "$work/rules/AllowAzureServices"
  local i=0
  for answer in ${1:-203.0.113.7}; do echo "$answer" > "$work/ip$i"; i=$((i + 1)); done

  cat > "$work/bin/curl" <<EOF
#!/usr/bin/env bash
work="$work"
EOF
  cat >> "$work/bin/curl" <<'EOF'
echo "curl $*" >> "$work/calls"
url="${*: -1}"
case "$url" in
  https://ip0.example) f="$work/ip0" ;;
  https://ip1.example) f="$work/ip1" ;;
  *) echo "unexpected curl url $url" >&2; exit 1 ;;
esac
[ -f "$f" ] && [ "$(cat "$f")" != "-" ] || { echo "curl: (28) timed out" >&2; exit 28; }
printf '%s\r\n' "$(cat "$f")"
EOF

  cat > "$work/bin/az" <<EOF
#!/usr/bin/env bash
work="$work"
EOF
  cat >> "$work/bin/az" <<'EOF'
echo "az $*" >> "$work/calls"
arg() { local want="$1"; shift; while [ $# -gt 0 ]; do [ "$1" = "$want" ] && { echo "$2"; return; }; shift; done; }
[ "$1" = rest ] || { echo "unexpected az call: $*" >&2; exit 1; }
[ -f "$work/az_fails" ] && { echo "ERROR: (AuthorizationFailed) no access" >&2; exit 1; }
method=$(arg --method "$@"); url=$(arg --url "$@")
base="https://management.azure.com/subscriptions/sub-1/resourceGroups/rg-kitchen-test/providers/Microsoft.Sql/servers/sql-kitchen-test-abc123/firewallRules"
path="${url%%\?*}"
case "$method $path" in
  "get $base")
    ls "$work/rules" ;;
  "put $base/"*)
    [ -f "$work/put_fails" ] && { echo "ERROR: (InternalServerError) try later" >&2; exit 1; }
    ip=$(arg --body "$@" | sed -E 's/.*"startIpAddress": *"([^"]*)".*/\1/')
    echo "$ip" > "$work/rules/${path##*/}" ;;
  "delete $base/"*)
    if [ -f "$work/rules/${path##*/}" ]; then rm "$work/rules/${path##*/}"
    else echo "ERROR: Not Found({\"error\":{\"code\":\"ResourceNotFound\"}})" >&2; exit 1; fi ;;
  *) echo "unexpected az rest call: $*" >&2; exit 1 ;;
esac
EOF
  chmod +x "$work/bin/curl" "$work/bin/az"
}

run_script() { # run_script <args...>: runs as a GitHub Actions job would
  env PATH="$work/bin:$PATH" SQL_SERVER=sql-kitchen-test-abc123.database.windows.net \
    SQL_RESOURCE_GROUP=rg-kitchen-test AZURE_SUBSCRIPTION_ID=sub-1 \
    GITHUB_RUN_ID=46555794507 GITHUB_RUN_ATTEMPT=2 GITHUB_ENV="$work/github_env" \
    PUBLIC_IP_URLS="https://ip0.example https://ip1.example" FIREWALL_NOW="$now" \
    FIREWALL_RETRY_DELAY=0 FIREWALL_RETRY_ATTEMPTS=3 "${extra_env[@]}" \
    bash "$script" "$@" > "$work/output" 2>&1
}
extra_env=()

rules() { ls "$work/rules" | sort; }

check() { # check <name> <condition result>
  if [ "$2" -eq 0 ]; then echo "ok   $1"; else echo "FAIL $1"; sed 's/^/     /' "$work/output"; failures=$((failures + 1)); fi
}

# --- open ---------------------------------------------------------------------

setup
run_script open
code=$?
[ "$code" -eq 0 ] && [ -f "$work/rules/gh-46555794507-2-$now" ] && [ "$(cat "$work/rules/gh-46555794507-2-$now")" = 203.0.113.7 ]
check "adds a rule for the runner's IP, named gh-<run id>-<attempt>-<unix time>" $?

setup
run_script open
grep -qx "SQL_FIREWALL_RULE=gh-46555794507-2-$now" "$work/github_env"
check "tells the later steps the rule's name through GITHUB_ENV" $?

setup
run_script open
[ -f "$work/rules/AllowAzureServices" ]
check "keeps AllowAzureServices" $?

setup
run_script open
grep "az rest" "$work/calls" | grep -q -- "--method put" \
  && grep -q '"startIpAddress": *"203.0.113.7"' "$work/calls" && grep -q '"endIpAddress": *"203.0.113.7"' "$work/calls"
check "opens exactly one address, start and end the same" $?

setup "- 198.51.100.20"
run_script open
code=$?
[ "$code" -eq 0 ] && [ "$(cat "$work/rules/gh-46555794507-2-$now")" = 198.51.100.20 ]
check "asks the next IP service when the first one fails" $?

for bad in "0.0.0.0" "10.1.2.3" "172.16.0.9" "192.168.1.1" "127.0.0.1" "169.254.169.254" "100.64.0.1" \
  "224.0.0.1" "255.255.255.255" "256.1.1.1" "1.2.3" "1.2.3.4.5" "01.2.3.4" "2001:db8::1" "<html>oops</html>" ""; do
  setup "$bad $bad"
  run_script open
  code=$?
  [ "$code" -ne 0 ] && [ "$(rules)" = AllowAzureServices ] && grep -q "::error::" "$work/output"
  check "refuses '$bad' as the runner's public IPv4 and adds no rule" $?
done

setup "- 203.0.113.250"
echo "<html>" > "$work/ip0"
run_script open
[ "$(cat "$work/rules/gh-46555794507-2-$now")" = 203.0.113.250 ]
check "skips a service whose answer isn't a public IPv4" $?

for bad_env in "GITHUB_RUN_ID=abc" "GITHUB_RUN_ATTEMPT=" "SQL_SERVER=" "SQL_RESOURCE_GROUP=" "AZURE_SUBSCRIPTION_ID="; do
  setup
  extra_env=("$bad_env")
  run_script open
  code=$?
  extra_env=()
  [ "$code" -ne 0 ] && [ "$(rules)" = AllowAzureServices ]
  check "refuses to run with $bad_env" $?
done

setup
touch "$work/put_fails"
run_script open
code=$?
[ "$code" -ne 0 ] && grep -qx "SQL_FIREWALL_RULE=gh-46555794507-2-$now" "$work/github_env"
check "a failed create still leaves the name for the clean-up step" $?

# --- stale rules from cancelled runs --------------------------------------------

setup
old=$((now - 6 * 3600 - 1)); recent=$((now - 6 * 3600 + 60))
echo 1.1.1.1 > "$work/rules/gh-111-1-$old"
echo 1.1.1.2 > "$work/rules/gh-222-1-$recent"
echo 1.1.1.3 > "$work/rules/adam-laptop"
echo 1.1.1.4 > "$work/rules/gh-oddly-named"
run_script open
[ ! -f "$work/rules/gh-111-1-$old" ] && [ -f "$work/rules/gh-222-1-$recent" ] \
  && [ -f "$work/rules/adam-laptop" ] && [ -f "$work/rules/gh-oddly-named" ] && [ -f "$work/rules/AllowAzureServices" ]
check "deletes gh-* rules older than 6 hours, and nothing else" $?

setup
echo 1.1.1.1 > "$work/rules/gh-111-1-$((now - 3 * 3600))"
extra_env=("FIREWALL_STALE_HOURS=2")
run_script open
extra_env=()
[ ! -f "$work/rules/gh-111-1-$((now - 3 * 3600))" ]
check "FIREWALL_STALE_HOURS changes the age limit" $?

setup
touch "$work/az_fails"
run_script open
[ $? -ne 0 ]
check "fails when the rules can't be listed (the identity lacks the role)" $?

# --- close --------------------------------------------------------------------

setup
run_script open
extra_env=("SQL_FIREWALL_RULE=gh-46555794507-2-$now")
run_script close
code=$?
extra_env=()
[ "$code" -eq 0 ] && [ "$(rules)" = AllowAzureServices ]
check "close removes the run's rule and keeps AllowAzureServices" $?

setup
run_script close
code=$?
[ "$code" -eq 0 ] && ! grep -q "az rest" "$work/calls"
check "close does nothing, and passes, when open never ran" $?

setup
extra_env=("SQL_FIREWALL_RULE=gh-46555794507-2-$now")
run_script close
code=$?
extra_env=()
[ "$code" -eq 0 ]
check "close passes when the rule was never created" $?

setup
extra_env=("SQL_FIREWALL_RULE=AllowAzureServices")
run_script close
code=$?
extra_env=()
[ "$code" -ne 0 ] && [ -f "$work/rules/AllowAzureServices" ]
check "close refuses to delete a rule that isn't a gh-* run rule" $?

setup
echo 1.1.1.1 > "$work/rules/gh-46555794507-2-$now"
touch "$work/az_fails"
extra_env=("SQL_FIREWALL_RULE=gh-46555794507-2-$now")
run_script close
code=$?
extra_env=()
[ "$code" -ne 0 ] && grep -q "::error::" "$work/output"
check "close fails loudly when a rule that exists can't be removed" $?

# --- retry --------------------------------------------------------------------

# fake_sql <failures before success> [message]: a command that is refused by the firewall
# a few times, then connects.
fake_sql() {
  echo "$1" > "$work/sql_failures"
  cat > "$work/bin/fake-sql" <<EOF
#!/usr/bin/env bash
work="$work"
message="${2:-Client with IP address '203.0.113.7' is not allowed to access the server.}"
EOF
  cat >> "$work/bin/fake-sql" <<'EOF'
echo "fake-sql $*" >> "$work/calls"
left=$(cat "$work/sql_failures")
if [ "$left" -gt 0 ]; then echo $((left - 1)) > "$work/sql_failures"; echo "$message" >&2; exit 1; fi
echo "connected"
EOF
  chmod +x "$work/bin/fake-sql"
}

setup
fake_sql 2
run_script retry -- fake-sql migrate --all
code=$?
[ "$code" -eq 0 ] && [ "$(grep -c '^fake-sql migrate --all$' "$work/calls")" -eq 3 ] && grep -q connected "$work/output"
check "retry runs the command again while the new rule isn't in force yet" $?

setup
fake_sql 5
run_script retry -- fake-sql
code=$?
[ "$code" -ne 0 ] && [ "$(grep -c '^fake-sql' "$work/calls")" -eq 3 ]
check "retry gives up after FIREWALL_RETRY_ATTEMPTS" $?

setup
fake_sql 1 "Login failed for user '<token-identified principal>'."
run_script retry -- fake-sql
code=$?
[ "$code" -ne 0 ] && [ "$(grep -c '^fake-sql' "$work/calls")" -eq 1 ]
check "retry doesn't repeat a command that failed for any other reason" $?

setup
fake_sql 1 "Reason: An instance-specific error occurred (40615) while establishing a connection"
run_script retry -- fake-sql
[ $? -eq 0 ] && [ "$(grep -c '^fake-sql' "$work/calls")" -eq 2 ]
check "retry also knows the refusal by its error number, 40615" $?

for bad in 0 x; do
  setup
  fake_sql 0
  extra_env=("FIREWALL_RETRY_ATTEMPTS=$bad")
  run_script retry -- fake-sql
  code=$?
  extra_env=()
  [ "$code" -ne 0 ] && ! grep -q '^fake-sql' "$work/calls"
  check "retry refuses FIREWALL_RETRY_ATTEMPTS=$bad" $?
done

# --- wake ---------------------------------------------------------------------

# As the ODBC driver and dbt print it (Warehouse nightly, 2026-12-13), with a made-up server.
waking="('HY000', '[HY000] [Microsoft][ODBC Driver 18 for SQL Server][SQL Server]Database 'sqldb-kitchen-app' on server 'sql-kitchen-test-abc123.database.windows.net' is not currently available.  Please retry the connection later. (40613) (SQLDriverConnect)')"

setup
fake_sql 2 "$waking"
run_script wake -- fake-sql debug --connection
code=$?
[ "$code" -eq 0 ] && [ "$(grep -c '^fake-sql debug --connection$' "$work/calls")" -eq 3 ] && grep -q connected "$work/output"
check "wake runs the command again while the paused database wakes up" $?

setup
fake_sql 2
run_script wake -- fake-sql
[ $? -eq 0 ] && [ "$(grep -c '^fake-sql' "$work/calls")" -eq 3 ]
check "wake also waits for the new firewall rule" $?

setup
fake_sql 5 "$waking"
run_script wake -- fake-sql
code=$?
[ "$code" -ne 0 ] && [ "$(grep -c '^fake-sql' "$work/calls")" -eq 3 ] && grep -q "::error::.*40613" "$work/output"
check "wake gives up after FIREWALL_RETRY_ATTEMPTS, and says the database never woke" $?

setup
fake_sql 1 "Login failed for user '<token-identified principal>'."
run_script wake -- fake-sql
code=$?
[ "$code" -ne 0 ] && [ "$(grep -c '^fake-sql' "$work/calls")" -eq 1 ]
check "wake doesn't repeat a command that failed for any other reason" $?

setup
fake_sql 1 "$waking"
run_script retry -- fake-sql
code=$?
[ "$code" -ne 0 ] && [ "$(grep -c '^fake-sql' "$work/calls")" -eq 1 ]
check "retry still doesn't repeat for a waking database: the migrator waits for that itself" $?

setup
run_script wake
[ $? -ne 0 ]
check "wake needs a command" $?

setup
extra_env=("SQL_FIREWALL_RULE=gh-46555794507-2-$now" "SQL_RESOURCE_GROUP=")
run_script close
code=$?
extra_env=()
[ "$code" -ne 0 ] && ! grep -q "az rest" "$work/calls"
check "close fails at once, calling nothing, when the server's details are missing" $?

setup
run_script retry
[ $? -ne 0 ]
check "retry needs a command" $?

setup
run_script bogus
[ $? -ne 0 ]
check "rejects an unknown subcommand" $?

if [ "$failures" -gt 0 ]; then echo "$failures failed"; exit 1; fi
echo "All passed"
