#!/usr/bin/env bash
# Test only the isolation/HTTPS guard; Docker and nsenter are mocked.
set -Eeuo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/restore-local-files.sh"
out=$(mktemp -d)
trap 'rm -rf -- "$out"' EXIT
caddy_id=$(printf '%064d' 1)
image=sha256:$(printf '%064d' 2)
mode=ok
http_status=502

docker_local() {
  [[ "$1" == inspect && "$2" == -f && "$4" == "$caddy_id" ]] || return 1
  case "$3" in
    *HostConfig.NetworkMode*)
      if [[ "$mode" == network ]]; then echo 'bridge|0|false'; else echo 'none|0|false'; fi ;;
    *range\ .Mounts*)
      printf '%s\n' "bind|$out/data|/data|true" "bind|$out/config|/config|true" \
        "bind|$out/Caddyfile|/etc/caddy/Caddyfile|false"
      if [[ "$mode" == mount ]]; then echo 'bind|/working|/extra|true'; fi ;;
    *'.Image'*)
      if [[ "$mode" == image ]]; then echo 'wrong-image'; else echo "$image"; fi ;;
    *State.Pid*)
      if [[ "$mode" == stopped ]]; then echo 0; else echo 123; fi ;;
    *) return 1 ;;
  esac
}
nsenter() {
  [[ "$1 $2 $3 $4 $5 $6" == '--target 123 --net -- curl --disable' ]] || return 1
  [[ " $* " == *" --cacert $out/original-ca/root.crt "* ]] || return 1
  [[ " $* " == *" --connect-to $host:8443:127.0.0.1:8443 "* ]] || return 1
  [[ "${*: -1}" == "https://$host:8443/" ]] || return 1
  [[ "$mode" != tls-error ]] || return 1
  printf '%s' "$http_status"
}
sleep() { :; }
check_caddy
for host in mpvm.gctitan.net 10.24.13.231; do
  probe_tls "$host"
done
for mode in network mount image stopped tls-error; do
  set +e
  (set -e; probe_tls "$host")
  rc=$?
  set -e
  [[ "$rc" == 78 ]]
done
mode=ok
http_status=200
set +e
(set -e; probe_tls "$host")
rc=$?
set -e
[[ "$rc" == 78 ]]
echo 'PASS: wrong isolation, mounts, image, stopped Caddy, invalid TLS and unexpected HTTP rejected'
