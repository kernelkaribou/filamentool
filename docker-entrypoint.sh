#!/bin/sh
set -eu

PUID=${PUID:-1000}
PGID=${PGID:-1000}

for id in "$PUID" "$PGID"; do
  case "$id" in
    *[!0-9]*|'') echo "PUID and PGID must be numeric user and group IDs." >&2; exit 1 ;;
  esac
done

chown "$PUID:$PGID" /data
for file in /data/filament-manager.sqlite /data/filament-manager.sqlite-wal /data/filament-manager.sqlite-shm; do
  if [ -e "$file" ]; then
    chown "$PUID:$PGID" "$file"
  fi
done

exec gosu "$PUID:$PGID" "$@"
