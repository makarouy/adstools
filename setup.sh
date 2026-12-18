#!/usr/bin/env bash
# Installs adstools on a new Ubuntu 22.04 or 24.04 VPS.
# Point your domain at the server first, then run:  sudo bash setup.sh
set -euo pipefail
die() { echo "Stopped: $*" >&2; exit 1; }
trap 'echo "Setup stopped at line $LINENO. Fix the problem shown above, then ask for help or try again on a fresh server." >&2' ERR

[ "$(id -u)" = 0 ] || die "run this with sudo."
command -v apt-get >/dev/null || die "this script is for Ubuntu."
SRC="$(cd "$(dirname "$0")" && pwd)"
TO="${TO:-/var/www/adstools}"
DB="${DB:-adstools}"
[ -f "$SRC/sql/schema.sql" ] || die "run it from inside the adstools folder."
[ ! -e "$TO" ] || die "$TO already exists. This script is only for a first install."

[ -n "${DOMAIN:-}" ] || read -rp "Your domain, for example app.example.com: " DOMAIN
[[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || die "that isn't a domain name."
[ -n "${EMAIL:-}" ] || read -rp "Your email, used to log in: " EMAIL
[[ "$EMAIL" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]] || die "that isn't an email address."
if [ -z "${ADMIN_PASS:-}" ]; then read -rsp "Choose a login password, at least 8 characters: " ADMIN_PASS; echo; fi
{ [ "${#ADMIN_PASS}" -ge 8 ] && [ "${#ADMIN_PASS}" -le 72 ]; } || die "the password must have 8 to 72 characters."

echo "1 of 5: installing Apache, PHP, MariaDB and ffmpeg"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq apache2 libapache2-mod-php php-cli php-mysql php-curl php-mbstring php-gd php-xml mariadb-server ffmpeg cron certbot python3-certbot-apache >/dev/null
php -r 'exit(PHP_VERSION_ID >= 80100 ? 0 : 1);' || die "PHP 8.1 or newer is needed. Use Ubuntu 22.04 or 24.04."
service mariadb status >/dev/null 2>&1 || service mariadb start

echo "2 of 5: creating the database"
[ -z "$(mysql -N -e "SHOW DATABASES LIKE '$DB'")" ] || die "a database named $DB already exists."
DB_USER="$DB"; DB_PASS="$(openssl rand -hex 20)"
mysql -e "CREATE DATABASE \`$DB\` CHARACTER SET utf8mb4; CREATE USER '$DB_USER'@'localhost' IDENTIFIED BY '$DB_PASS'; GRANT ALL ON \`$DB\`.* TO '$DB_USER'@'localhost';"

echo "3 of 5: copying the site"
cp -r "$SRC" "$TO"
BASE_URL="https://$DOMAIN"
[ -z "${NO_HTTPS:-}" ] || BASE_URL="http://$DOMAIN"
export DB DB_USER DB_PASS EMAIL ADMIN_PASS DOMAIN BASE_URL
php "$TO/cron/setup.php"
chown -R root:www-data "$TO"
chmod -R u=rwX,g=rX,o= "$TO"
chown -R www-data:www-data "$TO/storage/uploads"

echo "4 of 5: setting up the web server and the timer job"
cat > /etc/apache2/sites-available/adstools.conf <<CONF
<VirtualHost *:80>
    ServerName $DOMAIN
    DocumentRoot $TO/public
    <Directory $TO/public>
        AllowOverride All
        Require all granted
    </Directory>
</VirtualHost>
CONF
a2enmod -q rewrite headers deflate
a2ensite -q adstools
bash "$SRC/tune.sh" || true
apache2ctl configtest 2>/dev/null
service apache2 restart >/dev/null
echo "* * * * * www-data php $TO/cron/publish.php >/dev/null 2>&1" > /etc/cron.d/adstools
chmod 644 /etc/cron.d/adstools
service cron start >/dev/null 2>&1 || true

echo "5 of 5: turning on HTTPS"
if [ -n "${NO_HTTPS:-}" ]; then echo "Skipped."
elif certbot --apache --redirect -d "$DOMAIN" -m "$EMAIL" --no-eff-email; then :
else
  echo
  echo "The site is installed, but HTTPS isn't on yet. Check that $DOMAIN points to this server, then run:"
  echo "  sudo certbot --apache --redirect -d $DOMAIN"
fi
echo
echo "Done. Open $BASE_URL and log in with $EMAIL."
echo "Next: on the Admin page, add your Facebook app ID and secret."
