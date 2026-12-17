#!/usr/bin/env bash
# Restore drill: take a fresh backup, restore it into a scratch database and
# compare exact row counts of every table with the live database. Exits non-zero
# on any difference. Run it after deploys and on a schedule; CI runs it against
# the e2e stack.
#
# Counts are compared right after the dump, so run it when the app is quiet or
# expect differences on tables that were being written (publish_jobs, etc.).
set -euo pipefail
cd "$(dirname "$0")/../.."

read -r -a DC <<< "${COMPOSE:-docker compose -f docker-compose.yml -f docker-compose.prod.yml}"
scratch="adstools_restore_check"

dump="$(bash infrastructure/scripts/backup-db.sh | tail -n 1)"
echo "backup: $dump ($(du -h "$dump" | cut -f1))"
bash infrastructure/scripts/restore-db.sh "$dump" --target "$scratch"

counts() {
  "${DC[@]}" exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d \"$1\" -qtA -F' ' <<'SQL'
SELECT 'SELECT ' || string_agg(format('%L || '' '' || (SELECT count(*) FROM public.%I)', tablename, tablename), ' || E''\\n'' || ' ORDER BY tablename)
FROM pg_tables WHERE schemaname = 'public'
\gexec
SQL"
}

live_db="$("${DC[@]}" exec -T postgres sh -c 'printf %s "$POSTGRES_DB"')"
live="$(counts "$live_db")"
restored="$(counts "$scratch")"
"${DC[@]}" exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d postgres -qtAc 'DROP DATABASE IF EXISTS $scratch WITH (FORCE)'" >/dev/null

tables="$(echo "$live" | grep -c . || true)"
if [ "$live" != "$restored" ]; then
  echo "RESTORE DRILL FAILED: row counts differ" >&2
  diff <(echo "$live") <(echo "$restored") >&2 || true
  exit 1
fi
rows="$(echo "$live" | awk '{s+=$2} END {print s+0}')"
echo "RESTORE DRILL OK: $tables tables, $rows rows identical in the restored copy."
