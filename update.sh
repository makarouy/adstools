#!/usr/bin/env bash
# Updates an installed copy:  sudo bash update.sh /var/www/adstools
set -euo pipefail
TO="${1:-/var/www/adstools}"
SRC="$(cd "$(dirname "$0")" && pwd)"
[ "$(id -u)" = 0 ] || { echo "Run this with sudo."; exit 1; }
[ -f "$TO/config.php" ] || { echo "No installed copy found in $TO."; exit 1; }
[ "$SRC" != "$(cd "$TO" && pwd)" ] || { echo "Run this from the new version's folder, not the installed one."; exit 1; }
for d in app public cron sql; do cp -r "$SRC/$d" "$TO/"; done
cp "$SRC"/README.md "$SRC"/config.sample.php "$SRC"/setup.sh "$SRC"/update.sh "$TO/"
chown -R root:www-data "$TO/app" "$TO/public" "$TO/cron" "$TO/sql"
chmod -R u=rwX,g=rX,o= "$TO/app" "$TO/public" "$TO/cron" "$TO/sql"
php "$TO/cron/update.php"
if command -v a2enmod >/dev/null; then a2enmod -q headers deflate && (systemctl reload apache2 2>/dev/null || service apache2 reload 2>/dev/null || true); fi
echo "Updated. Your settings and uploads were kept."
