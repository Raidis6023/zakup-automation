#!/usr/bin/env bash
# Sourced only by trusted backup.sh. No Docker mutation.
# Pin the actual mpvm containers and their persistent volumes; never create a second Compose project.
panda_source() {
  [[ "$PANDA_APP_DIR" == /mpvmproj &&
     "$PANDA_SUPABASE_DIR" == /mpvmproj/.panda-local/supabase &&
     "$PANDA_SECRETS_DIR" == /mpvmproj/.panda-local/secrets ]] ||
    die "Unexpected mpvm source paths"

  local db storage caddy db_mount storage_mount config_mount
  local caddy_state caddy_labels caddy_certs_mount caddy_config_mount caddyfile_mount
  local cert_info config_info volume_driver volume_project volume_label volume_path
  local cert_mountpoint config_mountpoint image_ref image_id tagged_image_id repo_digest
  local caddy_env lan_line lan_ip

  db=$(docker inspect --type container -f '{{.Id}}' supabase-db)
  storage=$(docker inspect --type container -f '{{.Id}}' supabase-storage)
  caddy=$(docker inspect --type container -f '{{.Id}}' panda-lan-panda-lan-1)
  [[ "$db" =~ ^[0-9a-f]{64}$ && "$storage" =~ ^[0-9a-f]{64}$ &&
     "$caddy" =~ ^[0-9a-f]{64}$ ]] || die "Cannot pin source containers"

  [[ $(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}/{{index .Config.Labels "com.docker.compose.service"}}/{{.State.Running}}' "$db") == panda-local/db/true ]] ||
    die "Unexpected database container"
  [[ $(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}/{{index .Config.Labels "com.docker.compose.service"}}' "$storage") == panda-local/storage ]] ||
    die "Unexpected Storage container"

  db_mount=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{println .Type .Source}}{{end}}{{end}}' "$db")
  storage_mount=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/storage"}}{{println .Type .Source}}{{end}}{{end}}' "$storage")
  config_mount=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/etc/postgresql-custom"}}{{println .Type .Name}}{{end}}{{end}}' "$db")
  [[ "$db_mount" == "bind $PANDA_SUPABASE_DIR/volumes/db/data" &&
     "$storage_mount" == "bind $PANDA_SUPABASE_DIR/volumes/storage" &&
     "$config_mount" == "volume panda-local_db-config" ]] ||
    die "Unexpected database or Storage mounts"

  # Caddy must be gracefully stopped while its persistent state is archived.
  # A running container (including another container mounting either volume) is unsafe.
  caddy_state=$(docker inspect -f '{{.State.Status}}|{{.State.ExitCode}}' "$caddy")
  [[ "$caddy_state" == "exited|0" ]] ||
    die "Stop panda-lan-panda-lan-1 gracefully before backing up Caddy state"
  [[ -z "$(docker ps -q --filter volume=panda-lan_panda_lan_certs)" &&
     -z "$(docker ps -q --filter volume=panda-lan_panda_lan_config)" ]] ||
    die "Caddy backup volumes are mounted by a running container"

  caddy_labels=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}|{{index .Config.Labels "com.docker.compose.project.working_dir"}}|{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$caddy")
  [[ "$caddy_labels" == "panda-lan|panda-lan|/mpvmproj|/mpvmproj/compose.lan.yaml" ]] ||
    die "Unexpected Caddy Compose project or configuration"

  caddy_certs_mount=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{printf "%s|%s|%s" .Type .Name .Source}}{{end}}{{end}}' "$caddy")
  caddy_config_mount=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/config"}}{{printf "%s|%s|%s" .Type .Name .Source}}{{end}}{{end}}' "$caddy")
  caddyfile_mount=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/etc/caddy/Caddyfile"}}{{printf "%s|%s|%s" .Type .Name .Source}}{{end}}{{end}}' "$caddy")

  cert_info=$(docker volume inspect -f '{{.Driver}}|{{index .Labels "com.docker.compose.project"}}|{{index .Labels "com.docker.compose.volume"}}|{{.Mountpoint}}' panda-lan_panda_lan_certs)
  IFS='|' read -r volume_driver volume_project volume_label volume_path <<< "$cert_info"
  [[ "$volume_driver" == local && "$volume_project" == panda-lan &&
     "$volume_label" == panda_lan_certs && "$volume_path" == /* &&
     -d "$volume_path" && ! -L "$volume_path" ]] ||
    die "Unexpected Caddy certificates volume"
  cert_mountpoint="$volume_path"
  [[ "$caddy_certs_mount" == "volume|panda-lan_panda_lan_certs|$cert_mountpoint" ]] ||
    die "Caddy certificates volume is mounted from an unexpected source"

  config_info=$(docker volume inspect -f '{{.Driver}}|{{index .Labels "com.docker.compose.project"}}|{{index .Labels "com.docker.compose.volume"}}|{{.Mountpoint}}' panda-lan_panda_lan_config)
  IFS='|' read -r volume_driver volume_project volume_label volume_path <<< "$config_info"
  [[ "$volume_driver" == local && "$volume_project" == panda-lan &&
     "$volume_label" == panda_lan_config && "$volume_path" == /* &&
     -d "$volume_path" && ! -L "$volume_path" ]] ||
    die "Unexpected Caddy configuration volume"
  config_mountpoint="$volume_path"
  [[ "$caddy_config_mount" == "volume|panda-lan_panda_lan_config|$config_mountpoint" ]] ||
    die "Caddy configuration volume is mounted from an unexpected source"
  [[ "$caddyfile_mount" == "bind||/mpvmproj/infra/lan/Caddyfile" ]] ||
    die "Unexpected Caddyfile bind mount"
  [[ -s /mpvmproj/infra/lan/Caddyfile && ! -L /mpvmproj/infra/lan/Caddyfile &&
     -s /mpvmproj/compose.lan.yaml && ! -L /mpvmproj/compose.lan.yaml ]] ||
    die "Caddy source configuration is missing or symlinked"

  caddy_env=$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$caddy")
  lan_line=$(printf '%s\n' "$caddy_env" | grep '^PANDA_LAN_IP=' || true)
  [[ -n "$lan_line" && "$lan_line" != *$'\n'* ]] ||
    die "Caddy must have exactly one PANDA_LAN_IP value"
  lan_ip="${lan_line#PANDA_LAN_IP=}"
  python3 -c 'import ipaddress,sys; ipaddress.IPv4Address(sys.argv[1])' "$lan_ip" >/dev/null 2>&1 ||
    die "Caddy PANDA_LAN_IP is not a valid IPv4 address"

  image_ref=$(docker inspect -f '{{.Config.Image}}' "$caddy")
  image_id=$(docker inspect -f '{{.Image}}' "$caddy")
  [[ "$image_ref" == caddy:2.10-alpine && "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]] ||
    die "Unexpected Caddy image reference or image ID"
  tagged_image_id=$(docker image inspect -f '{{.Id}}' "$image_ref")
  [[ "$tagged_image_id" == "$image_id" ]] ||
    die "Caddy image tag no longer points to the container image"
  repo_digest=$(docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$image_id" |
    grep -E '^caddy@sha256:[0-9a-f]{64}$' | sort -u) ||
    die "Caddy immutable repository digest is unavailable"
  [[ "$repo_digest" =~ ^caddy@sha256:[0-9a-f]{64}$ ]] ||
    die "Caddy image must have exactly one trusted repository digest"

  if [[ -n "${db_id:-}" ]]; then
    [[ "$db" == "$db_id" && "$storage" == "$storage_id" &&
       "$caddy" == "$caddy_id" && "$image_ref" == "$caddy_image_ref" &&
       "$image_id" == "$caddy_image_id" && "$repo_digest" == "$caddy_repo_digest" &&
       "$lan_ip" == "$panda_lan_ip" &&
       "$cert_mountpoint" == "$caddy_certs_mountpoint" &&
       "$config_mountpoint" == "$caddy_config_mountpoint" ]] ||
      die "Source containers, volumes or Caddy image changed during backup"
  else
    db_id="$db"
    storage_id="$storage"
    caddy_id="$caddy"
    caddy_image_ref="$image_ref"
    caddy_image_id="$image_id"
    caddy_repo_digest="$repo_digest"
    panda_lan_ip="$lan_ip"
    caddy_certs_mountpoint="$cert_mountpoint"
    caddy_config_mountpoint="$config_mountpoint"
  fi
}
