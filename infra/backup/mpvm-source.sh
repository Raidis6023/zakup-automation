#!/usr/bin/env bash
# Sourced only by trusted backup.sh. No Docker mutation.
# Pin the actual mpvm containers, not a second Compose project.
panda_source() {
  [[ "$PANDA_APP_DIR" == /mpvmproj &&
     "$PANDA_SUPABASE_DIR" == /mpvmproj/.panda-local/supabase &&
     "$PANDA_SECRETS_DIR" == /mpvmproj/.panda-local/secrets ]] ||
    die "Unexpected mpvm source paths"
  local db storage db_mount storage_mount config_mount
  db=$(docker inspect --type container -f '{{.Id}}' supabase-db)
  storage=$(docker inspect --type container -f '{{.Id}}' supabase-storage)
  [[ "$db" =~ ^[0-9a-f]{64}$ && "$storage" =~ ^[0-9a-f]{64}$ ]] ||
    die "Cannot pin source containers"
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
  if [[ -n "${db_id:-}" ]]; then
    [[ "$db" == "$db_id" && "$storage" == "$storage_id" ]] ||
      die "Source containers changed during backup"
  else
    db_id=$db
    storage_id=$storage
  fi
}
