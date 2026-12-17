#!/usr/bin/env bash
# Logical PostgreSQL backup of the running stack (pg_dump custom format).
#
#   infrastructure/scripts/backup-db.sh            # → backups/adstools-db-<UTC>.dump (+ .sha256)
#   BACKUP_DIR=/srv/backups BACKUP_KEEP_DAYS=30 infrastructure/scripts/backup-db.sh
#
# Safe while the app runs (pg_dump takes a consistent snapshot). Prints the dump
# path on success. Old dumps beyond BACKUP_KEEP_DAYS are removed from BACKUP_DIR.
# Media bytes live in object storage and are NOT in this dump.
set -euo pipefail
cd "$(dirname "$0")/../.."

read -r -a DC <<< "${COMPOSE:-docker compose -f docker-compose.yml -f docker-compose.prod.yml}"
BACKUP_DIR="${BACKUP_DIR:-backups}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

ts="$(date -u +%Y%m%dT%H%M%SZ)"
out="$BACKUP_DIR/adstools-db-$ts.dump"
tmp="$out.partial"
trap 'rm -f "$tmp"' EXIT

"${DC[@]}" exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --no-owner --no-privileges' > "$tmp"

# A custom-format dump starts with "PGDMP"; anything else (empty, an error page) is not a backup.
if [ "$(head -c 5 "$tmp")" != "PGDMP" ]; then
  echo "backup failed: output is not a pg_dump archive" >&2
  exit 1
fi
mv "$tmp" "$out"
chmod 600 "$out"
(cd "$BACKUP_DIR" && sha256sum "$(basename "$out")" > "$(basename "$out").sha256")

find "$BACKUP_DIR" -maxdepth 1 -name 'adstools-db-*.dump*' -type f -mtime +"$KEEP_DAYS" -delete

echo "$out"
