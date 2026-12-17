#!/usr/bin/env bash
# Restore a backup made by backup-db.sh.
#
#   infrastructure/scripts/restore-db.sh backups/adstools-db-<UTC>.dump
#       → restores into a SEPARATE database "adstools_restore" (default; safe drill)
#   infrastructure/scripts/restore-db.sh <dump> --target mydb
#   infrastructure/scripts/restore-db.sh <dump> --production
#       → replaces the live database. Stop api and worker first:
#         docker compose -f docker-compose.yml -f docker-compose.prod.yml stop api worker
#
# The checksum is verified before anything is touched.
set -euo pipefail
cd "$(dirname "$0")/../.."

read -r -a DC <<< "${COMPOSE:-docker compose -f docker-compose.yml -f docker-compose.prod.yml}"
dump="${1:-}"
[ -n "$dump" ] && [ -f "$dump" ] || { echo "usage: $0 <dump> [--target <db> | --production]" >&2; exit 2; }
shift
target="adstools_restore"
production=0
while [ $# -gt 0 ]; do
  case "$1" in
    --target) target="$2"; shift 2 ;;
    --production) production=1; shift ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

if [ -f "$dump.sha256" ]; then
  (cd "$(dirname "$dump")" && sha256sum -c --quiet "$(basename "$dump").sha256") || { echo "checksum mismatch: $dump" >&2; exit 1; }
else
  echo "warning: no $dump.sha256; restoring without checksum verification" >&2
fi

live_db="$("${DC[@]}" exec -T postgres sh -c 'printf %s "$POSTGRES_DB"')"
if [ "$production" = 1 ]; then
  target="$live_db"
  running="$("${DC[@]}" ps --status running --services 2>/dev/null | grep -E '^(api|worker)$' || true)"
  if [ -n "$running" ]; then
    echo "refusing: stop api and worker before a production restore (running: $(echo $running))" >&2
    exit 1
  fi
elif [ "$target" = "$live_db" ]; then
  echo "refusing: --target is the live database; use --production to replace it deliberately" >&2
  exit 1
fi

psql() { "${DC[@]}" exec -T postgres sh -c "psql -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d postgres -qtAc \"$1\""; }

if [ "$production" = 1 ]; then
  echo "Restoring into the LIVE database '$target' (existing objects are dropped and recreated)…"
  "${DC[@]}" exec -T postgres sh -c "pg_restore -U \"\$POSTGRES_USER\" -d \"$target\" --clean --if-exists --no-owner --no-privileges --exit-on-error" < "$dump"
else
  echo "Restoring into separate database '$target'…"
  psql "DROP DATABASE IF EXISTS \\\"$target\\\" WITH (FORCE)"
  psql "CREATE DATABASE \\\"$target\\\""
  "${DC[@]}" exec -T postgres sh -c "pg_restore -U \"\$POSTGRES_USER\" -d \"$target\" --no-owner --no-privileges --exit-on-error" < "$dump"
fi

migrations="$("${DC[@]}" exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d \"$target\" -qtAc 'SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL'")"
echo "Restored '$target': $migrations applied migrations recorded."
