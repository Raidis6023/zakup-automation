#!/usr/bin/env bash
# Read-only LAN readiness gate: no writes, no keys in output, no Docker startup.
set -Eeuo pipefail
die() { printf 'LAN CHECK BLOCKED: %s\n' "$*" >&2; exit 78; }
mode="--network"
if (( $# > 0 )); then mode="$1"; fi
if [[ "$mode" != "--network" && "$mode" != "--ready" ]]; then
  echo "Usage: PANDA_LAN_IP=192.168.x.x bash infra/lan/check.sh [--network|--ready]" >&2
  exit 64
fi

address="${PANDA_LAN_IP:-}"
[[ "$address" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || die "IPv4 format is invalid"
IFS=. read -r a b c d <<< "$address"
for octet in "$a" "$b" "$c" "$d"; do
  [[ "$octet" =~ ^(0|[1-9][0-9]{0,2})$ ]] || die "Ambiguous IPv4 octet"
  (( 10#$octet <= 255 )) || die "IPv4 octet outside 0..255"
done
if ! (( a == 10 || (a == 172 && b >= 16 && b <= 31) || (a == 192 && b == 168) )); then
  die "Only private RFC1918 addresses are allowed"
fi
command -v ip >/dev/null || die "Install iproute2"
if ! ip -4 -o addr show scope global |
  awk '{ sub(/\/.*/, "", $4); print $4 }' |
  grep -Fxq -- "$address"; then
  die "Selected IPv4 is not assigned to this server"
fi

if [[ "$mode" == "--ready" ]]; then
  root="$(cd "$(dirname "$0")/../.." && pwd)"
  app="$root/.env.docker"
  supabase="$root/.panda-local/supabase/.env"
  for config in "$app" "$supabase"; do
    [[ -f "$config" && -s "$config" && ! -L "$config" ]] ||
      die "Existing configuration file missing or unsafe"
  done
  expect() {
    local file="$1" name="$2" value="$3"
    [[ "$(grep -c "^$name=" "$file" || true)" == 1 ]] ||
      die "$name missing or duplicated"
    grep -Fxq -- "$name=$value" "$file" ||
      die "$name does not match LAN HTTPS origin"
  }
  hostname=mpvm.gctitan.net
  command -v getent >/dev/null || die "Missing getent for internal DNS check"
  if ! getent ahostsv4 "$hostname" |
    awk '{ print $1 }' | grep -Fxq -- "$address"; then
    die "Internal DNS for $hostname must resolve to this LAN IPv4"
  fi
  expect "$app" NEXT_PUBLIC_SUPABASE_URL "https://$hostname"
  expect "$app" SCHEDULER_ENABLED false
  expect "$supabase" SUPABASE_PUBLIC_URL "https://$hostname"
  expect "$supabase" API_EXTERNAL_URL "https://$hostname/auth/v1"
  expect "$supabase" SITE_URL "https://$hostname"
  expect "$supabase" DISABLE_SIGNUP true
  echo "PASS: internal DNS, app URL, Auth URL and disabled scheduler match LAN HTTPS"
else
  echo "PASS: private LAN IPv4 is assigned to the server; no changes made"
fi
