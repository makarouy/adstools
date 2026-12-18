#!/usr/bin/env bash
# Updates an installed copy:  sudo bash update.sh /var/www/adstools
set -euo pipefail
TO="${1:-/var/www/adstools}"
SRC="$(cd "$(dirname "$0")" && pwd)"
[ "$(id -u)" = 0 ] || { echo "Run this with sudo."; exit 1; }
[ -f "$TO/config.php" ] || { echo "No installed copy found in $TO."; exit 1; }
[ "$SRC" != "$(cd "$TO" && pwd)" ] || { echo "Run this from the new version's folder, not the installed one."; exit 1; }
# A backup first: the database and the code, kept in /var/backups/adstools (the newest 5 of each).
B=/var/backups/adstools; mkdir -p "$B"; chmod 700 "$B"; T=$(date +%Y%m%d-%H%M)
CNF=$(mktemp); chmod 600 "$CNF"
php -r '$c = require $argv[1]; echo "[client]\nhost=", $c["db_host"], "\nuser=", $c["db_user"], "\npassword=\"", addcslashes((string)$c["db_pass"], "\\\""), "\"\n"; file_put_contents($argv[2], $c["db_name"]);' "$TO/config.php" "$CNF.db" > "$CNF"
if mysqldump --defaults-extra-file="$CNF" --single-transaction --quick "$(cat "$CNF.db")" 2>/dev/null | gzip > "$B/db-$T.sql.gz"; then echo "Database saved to $B/db-$T.sql.gz"; else rm -f "$B/db-$T.sql.gz"; echo "Couldn't back up the database. Stopping, nothing was changed."; rm -f "$CNF" "$CNF.db"; exit 1; fi
rm -f "$CNF" "$CNF.db"
tar -czf "$B/code-$T.tar.gz" -C "$TO" app public cron sql 2>/dev/null || true
ls -1t "$B"/db-*.sql.gz 2>/dev/null | tail -n +6 | xargs -r rm -f; ls -1t "$B"/code-*.tar.gz 2>/dev/null | tail -n +6 | xargs -r rm -f
for d in app public cron sql; do cp -r "$SRC/$d" "$TO/"; done
cp "$SRC"/README.md "$SRC"/config.sample.php "$SRC"/setup.sh "$SRC"/update.sh "$SRC"/tune.sh "$TO/"
chown -R root:www-data "$TO/app" "$TO/public" "$TO/cron" "$TO/sql"
chmod -R u=rwX,g=rX,o= "$TO/app" "$TO/public" "$TO/cron" "$TO/sql"
php "$TO/cron/update.php"
mkdir -p "$TO/storage/uploads/cache" && chown www-data:www-data "$TO/storage/uploads/cache"
if command -v a2enmod >/dev/null; then a2enmod -q headers deflate >/dev/null; bash "$SRC/tune.sh" || true; fi
echo "Updated. Your settings and uploads were kept."
