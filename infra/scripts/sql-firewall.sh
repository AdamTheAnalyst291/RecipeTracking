#!/usr/bin/env bash
# Lets a GitHub-hosted runner through an Azure SQL server's firewall for one job, then
# closes it again (card F7). The servers allow only Azure services (the 0.0.0.0
# AllowAzureServices rule, which the Functions app needs), and GitHub's runners are
# usually, but not always, on Azure: on 2026-11-30 Deploy Dev's migration got a runner
# at 3.41.210.73 and was refused.
#
#   sql-firewall.sh open               before the job connects
#   sql-firewall.sh wake -- <command>    optional: waits for a paused database first
#   sql-firewall.sh retry -- <command>   runs the command that connects
#   sql-firewall.sh close              in an `if: always()` step at the end
#
# open finds the runner's public IPv4, checks it, and adds the rule
# gh-<run id>-<attempt>-<unix time> for that one address. It writes the name to
# GITHUB_ENV as SQL_FIREWALL_RULE first, so close removes it even if the create step
# failed half way. It also deletes gh-* rules older than FIREWALL_STALE_HOURS (default 6),
# left by cancelled runs whose close never ran. A GitHub-hosted job can't run longer than
# 6 hours, so a rule that old belongs to a job that has ended. Rules have no creation
# time in Azure, which is why the time is in the name.
#
# A new rule can take a few minutes to apply. retry runs the command again (every
# FIREWALL_RETRY_DELAY seconds, default 30, at most FIREWALL_RETRY_ATTEMPTS times, default
# 10, so 5 minutes in all) while it fails with the firewall's own refusal, and not for anything else.
# That refusal happens at sign-in, before the command has changed anything.
#
# wake does the same, and also runs the command again while the database is "not currently
# available" (error 40613): the free-tier database pauses when idle, and the sign-in that
# wakes it is refused for about a minute. An open connection can get that error too, so give
# wake a command that only connects, never one that writes. Only Warehouse nightly needs it
# (card W1): the migrator (packages/db/src/connect.ts) and export-database.sh each wait for
# the database themselves.
#
# Calls ARM through `az rest`, signed in as the job's own identity: the deploy
# identities are Contributor on their resource group; the backup and warehouse
# identities have the custom role "Kitchen SQL firewall rules" on their server only
# (infra/bootstrap, infra/modules/environment). `az rest` needs no subscription chosen in
# the CLI, which the warehouse identity's sign-in doesn't have.
#
# Needs SQL_SERVER (name or full name), SQL_RESOURCE_GROUP, AZURE_SUBSCRIPTION_ID,
# GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT and GITHUB_ENV (open); SQL_FIREWALL_RULE (close).
set -euo pipefail

api_version=2021-11-01
stale_hours="${FIREWALL_STALE_HOURS:-6}"
retry_attempts="${FIREWALL_RETRY_ATTEMPTS:-10}"
retry_delay="${FIREWALL_RETRY_DELAY:-30}"
read -ra ip_urls <<< "${PUBLIC_IP_URLS:-https://api.ipify.org https://checkip.amazonaws.com}"

fail() { echo "::error::$*"; exit 1; }

# Checked in the step's own shell before any call, so a missing setting fails it at once.
check_server_settings() {
  [ -n "${SQL_SERVER:-}" ] || fail "Set SQL_SERVER to the SQL server name"
  [ -n "${SQL_RESOURCE_GROUP:-}" ] || fail "Set SQL_RESOURCE_GROUP"
  [ -n "${AZURE_SUBSCRIPTION_ID:-}" ] || fail "Set AZURE_SUBSCRIPTION_ID"
}

rules_url() {
  echo "https://management.azure.com/subscriptions/$AZURE_SUBSCRIPTION_ID/resourceGroups/$SQL_RESOURCE_GROUP/providers/Microsoft.Sql/servers/${SQL_SERVER%%.*}/firewallRules"
}

# A public IPv4 address: four plain decimal numbers 0-255, and not in a private,
# shared, loopback, link-local, multicast or reserved range. 0.0.0.0 would mean "all
# Azure services" to the SQL firewall, so it never gets through.
is_public_ipv4() {
  local ip="$1" a b c d
  [[ "$ip" =~ ^(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})$ ]] || return 1
  a=${BASH_REMATCH[1]} b=${BASH_REMATCH[2]} c=${BASH_REMATCH[3]} d=${BASH_REMATCH[4]}
  [ "$a" -le 255 ] && [ "$b" -le 255 ] && [ "$c" -le 255 ] && [ "$d" -le 255 ] || return 1
  case "$a" in 0 | 10 | 127) return 1 ;; esac
  [ "$a" -ge 224 ] && return 1
  [ "$a" -eq 100 ] && [ "$b" -ge 64 ] && [ "$b" -le 127 ] && return 1
  [ "$a" -eq 169 ] && [ "$b" -eq 254 ] && return 1
  [ "$a" -eq 172 ] && [ "$b" -ge 16 ] && [ "$b" -le 31 ] && return 1
  [ "$a" -eq 192 ] && [ "$b" -eq 168 ] && return 1
  return 0
}

public_ip() {
  local url answer
  for url in "${ip_urls[@]}"; do
    answer=$(curl -fsS --max-time 10 --retry 2 "$url" 2>/dev/null | tr -d '[:space:]') || answer=""
    if is_public_ipv4 "$answer"; then echo "$answer"; return 0; fi
    echo "No public IPv4 address from $url" >&2
  done
  return 1
}

delete_rule() { # delete_rule <rules url> <name>: passes if the rule is gone, including never there
  local out
  if out=$(az rest --method delete --url "$1/$2?api-version=$api_version" --only-show-errors 2>&1); then return 0; fi
  if grep -qiE "ResourceNotFound|Not Found|\(404\)" <<< "$out"; then return 0; fi
  echo "$out" >&2
  return 1
}

open_rule() {
  [[ "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ ]] || fail "GITHUB_RUN_ID must be the run's number, not '${GITHUB_RUN_ID:-}'"
  [[ "${GITHUB_RUN_ATTEMPT:-}" =~ ^[0-9]+$ ]] || fail "GITHUB_RUN_ATTEMPT must be a number, not '${GITHUB_RUN_ATTEMPT:-}'"
  : "${GITHUB_ENV:?Run this in a GitHub Actions step}"
  [[ "$stale_hours" =~ ^[0-9]+$ ]] && [ "$stale_hours" -ge 1 ] || fail "FIREWALL_STALE_HOURS must be a whole number of hours, not '$stale_hours'"
  local url now name ip rule ts listed
  check_server_settings
  url=$(rules_url)
  now="${FIREWALL_NOW:-$(date +%s)}"

  # Rules left by cancelled runs. Listing must work: it needs the same role as adding.
  listed=$(az rest --method get --url "$url?api-version=$api_version" --query "value[].name" -o tsv --only-show-errors) \
    || fail "Could not list the firewall rules of ${SQL_SERVER%%.*}. Does this job's identity have its firewall role?"
  while IFS= read -r rule; do
    rule="${rule%$'\r'}"
    [[ "$rule" =~ ^gh-[0-9]+-[0-9]+-([0-9]+)$ ]] || continue
    ts=${BASH_REMATCH[1]}
    if [ $((now - ts)) -gt $((stale_hours * 3600)) ]; then
      if delete_rule "$url" "$rule"; then echo "Deleted $rule, left by an earlier run"
      else echo "::warning::Could not delete the stale firewall rule $rule"; fi
    fi
  done <<< "$listed"

  ip=$(public_ip) || fail "Could not find this runner's public IPv4 address from ${ip_urls[*]}"
  name="gh-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT-$now"
  # Before the create, so the always() close step removes a rule even if this step fails.
  echo "SQL_FIREWALL_RULE=$name" >> "$GITHUB_ENV"

  az rest --method put --url "$url/$name?api-version=$api_version" --only-show-errors -o none \
    --body "{\"properties\": {\"startIpAddress\": \"$ip\", \"endIpAddress\": \"$ip\"}}" \
    || fail "Could not add the firewall rule $name"
  echo "Added firewall rule $name for this runner ($ip) on ${SQL_SERVER%%.*}"
}

close_rule() {
  local name="${SQL_FIREWALL_RULE:-}"
  if [ -z "$name" ]; then echo "No firewall rule was added, so there is none to remove"; return 0; fi
  [[ "$name" =~ ^gh-[0-9]+-[0-9]+-[0-9]+$ ]] || fail "Refusing to delete '$name': only this run's gh-* rule is removed here"
  local url attempt
  check_server_settings
  url=$(rules_url)
  for attempt in 1 2 3; do
    if delete_rule "$url" "$name"; then echo "Removed firewall rule $name"; return 0; fi
    [ "$attempt" -lt 3 ] && sleep "$retry_delay"
  done
  fail "Could not remove the firewall rule $name. The next run's open step deletes it once it is $stale_hours hours old."
}

# retry_while_refused <retry|wake> <command...>: runs the command again only while the
# server refuses this runner's address (SQL error 40615's message, whichever driver prints
# it) or, for wake, while the database isn't available yet (error 40613's).
retry_while_refused() {
  local mode="$1"
  shift
  [ $# -gt 0 ] || fail "Usage: sql-firewall.sh $mode -- <command> [args...]"
  [[ "$retry_attempts" =~ ^[0-9]+$ ]] && [ "$retry_attempts" -ge 1 ] || fail "FIREWALL_RETRY_ATTEMPTS must be a whole number of at least 1, not '$retry_attempts'"
  [[ "$retry_delay" =~ ^[0-9]+$ ]] || fail "FIREWALL_RETRY_DELAY must be a whole number of seconds, not '$retry_delay'"
  local log attempt status=1 waiting gave_up
  log=$(mktemp)
  for attempt in $(seq 1 "$retry_attempts"); do
    status=0
    "$@" 2>&1 | tee "$log" || status=${PIPESTATUS[0]}
    waiting=""
    if grep -qE "is not allowed to access the server|40615" "$log"; then
      waiting="The firewall rule isn't in force yet"
      gave_up="The SQL firewall still refused this runner"
    elif [ "$mode" = wake ] && grep -qE "is not currently available|\(40613\)" "$log"; then
      waiting="The database is waking up"
      gave_up="The database was still not available (error 40613)"
    fi
    if [ "$status" -eq 0 ] || [ -z "$waiting" ]; then rm -f "$log"; return "$status"; fi
    if [ "$attempt" -lt "$retry_attempts" ]; then
      echo "$waiting (attempt $attempt of $retry_attempts); trying again in ${retry_delay}s"
      sleep "$retry_delay"
    fi
  done
  rm -f "$log"
  echo "::error::$gave_up after $retry_attempts attempts"
  return "$status"
}

case "${1:-}" in
  open) open_rule ;;
  close) close_rule ;;
  retry | wake)
    mode="$1"
    shift
    [ "${1:-}" = "--" ] && shift
    retry_while_refused "$mode" "$@" ;;
  *) fail "Usage: sql-firewall.sh open | close | retry -- <command> | wake -- <command>" ;;
esac
