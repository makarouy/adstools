#!/usr/bin/env bash
# Fits Apache, PHP and the database to this VPS, so the site keeps answering when it's busy.
# Runs PHP in PHP-FPM behind Apache's event worker with HTTP/2: one connection per browser carries
# every request at once, and a slow upload or video no longer holds a whole Apache process.
# setup.sh and update.sh run this. Safe to run again:  sudo bash tune.sh
set -uo pipefail
[ "$(id -u)" = 0 ] || { echo "Run this with sudo."; exit 1; }
MEM=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)
# Services are only reloaded when something here really changed, and gracefully: uploads and posts that are
# going out keep going. A full restart happens only the first time PHP-FPM is set up.
sum() { cat "$@" 2>/dev/null | md5sum | cut -c1-32; }
mods() { ls /etc/apache2/mods-enabled /etc/apache2/conf-enabled 2>/dev/null | md5sum | cut -c1-32; }
APACHE_WAS="$(mods) $(sum /etc/apache2/conf-available/adstools-tune.conf /etc/apache2/conf-available/zz-adstools-php.conf)"
MPM_WAS=$(ls /etc/apache2/mods-enabled 2>/dev/null | grep -E '^mpm_|^php' | tr '\n' ' ')
PHPV=$(php -r 'echo PHP_MAJOR_VERSION.".".PHP_MINOR_VERSION;' 2>/dev/null)
KIDS=$(( MEM / 60 )); [ $KIDS -lt 10 ] && KIDS=10; [ $KIDS -gt 80 ] && KIDS=80          # PHP workers
WORKERS=$(( MEM / 25 )); [ $WORKERS -lt 20 ] && WORKERS=20; [ $WORKERS -gt 120 ] && WORKERS=120   # only if PHP-FPM can't be used

# A swap file stops the server freezing when memory runs out for a moment.
if [ "$(awk '/SwapTotal/{print $2}' /proc/meminfo)" = 0 ] && [ ! -e /swapfile ]; then
  if fallocate -l 1G /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=1024 status=none; then
    chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab
    echo "Added 1 GB of swap."
  fi
fi
# Memory: keep programs in RAM and use swap only in an emergency. Network: room for many connections at once.
cat > /etc/sysctl.d/99-adstools.conf <<SYS
vm.swappiness = 10
vm.vfs_cache_pressure = 50
net.core.somaxconn = 1024
net.ipv4.tcp_max_syn_backlog = 2048
net.ipv4.tcp_fin_timeout = 20
SYS
sysctl -q -p /etc/sysctl.d/99-adstools.conf >/dev/null 2>&1 || true

FPM_WAS=$(sum /etc/php/*/fpm/pool.d/zz-adstools.conf /etc/php/*/fpm/conf.d/99-adstools.ini)
# PHP settings, for every way PHP runs.
for d in /etc/php/*/apache2/conf.d /etc/php/*/fpm/conf.d /etc/php/*/cli/conf.d; do
  [ -d "$d" ] || continue
  cat > "$d/99-adstools.ini" <<INI
upload_max_filesize = 16M
post_max_size = 20M
memory_limit = 256M
max_execution_time = 300
opcache.enable = 1
opcache.memory_consumption = 96
opcache.max_accelerated_files = 6000
opcache.validate_timestamps = 1
opcache.revalidate_freq = 2
opcache.interned_strings_buffer = 16
realpath_cache_size = 4096K
realpath_cache_ttl = 600
INI
done

# PHP-FPM with Apache's event worker and HTTP/2. If anything about it fails, the old way stays.
MODE=prefork
if [ -n "$PHPV" ]; then
  [ -d /etc/php/$PHPV/fpm ] || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq php$PHPV-fpm >/dev/null 2>&1
  if [ -d /etc/php/$PHPV/fpm/pool.d ]; then
    cat > /etc/php/$PHPV/fpm/pool.d/zz-adstools.conf <<POOL
[www]
pm = dynamic
pm.max_children = $KIDS
pm.start_servers = 6
pm.min_spare_servers = 4
pm.max_spare_servers = 12
pm.max_requests = 1000
request_terminate_timeout = 0
listen.backlog = 1024
; Any request over 10 seconds is written down with what it was doing, to find slow code.
request_slowlog_timeout = 10s
slowlog = /var/log/php$PHPV-fpm-slow.log
POOL
    FPM_NOW=$(sum /etc/php/$PHPV/fpm/pool.d/zz-adstools.conf /etc/php/$PHPV/fpm/conf.d/99-adstools.ini)
    systemctl enable -q php$PHPV-fpm 2>/dev/null
    if ! systemctl is-active -q php$PHPV-fpm; then systemctl restart php$PHPV-fpm 2>/dev/null
    elif [ "$FPM_NOW" != "${FPM_WAS:-}" ]; then systemctl reload php$PHPV-fpm 2>/dev/null; fi
    if systemctl is-active -q php$PHPV-fpm; then
      a2dismod -q php$PHPV mpm_prefork >/dev/null 2>&1
      a2enmod -q mpm_event proxy_fcgi setenvif http2 >/dev/null 2>&1
      a2enconf -q php$PHPV-fpm >/dev/null 2>&1
      if apache2ctl configtest >/dev/null 2>&1; then MODE=fpm; else
        a2disconf -q php$PHPV-fpm >/dev/null 2>&1; a2dismod -q mpm_event http2 >/dev/null 2>&1; a2enmod -q mpm_prefork php$PHPV >/dev/null 2>&1
      fi
    fi
  fi
fi

cat > /etc/apache2/conf-available/adstools-tune.conf <<CONF
<IfModule mpm_prefork_module>
    StartServers 4
    MinSpareServers 3
    MaxSpareServers 8
    ServerLimit $WORKERS
    MaxRequestWorkers $WORKERS
    MaxConnectionsPerChild 1000
</IfModule>
<IfModule mpm_event_module>
    ServerLimit 16
    ThreadsPerChild 25
    MaxRequestWorkers 400
    MaxConnectionsPerChild 0
</IfModule>
<IfModule http2_module>
    Protocols h2 http/1.1
</IfModule>
KeepAlive On
KeepAliveTimeout 15
MaxKeepAliveRequests 1000
# A stalled browser (a paused video, a closed laptop) lets go after 30 seconds, not 5 minutes.
Timeout 30
# Publishing a big video to Facebook can take many minutes inside PHP.
ProxyTimeout 1800
RequestReadTimeout header=20-40,MinRate=500 body=120,MinRate=100
ListenBacklog 1024
# Smaller answers: pages, scripts, styles, JSON and pictures drawn in SVG are sent compressed.
<IfModule mod_deflate.c>
    AddOutputFilterByType DEFLATE text/html text/plain text/css text/javascript application/javascript application/json application/manifest+json image/svg+xml
</IfModule>
# Scripts and styles have their version in the address (?v=...), so browsers keep them and don't ask again.
<IfModule mod_headers.c>
    <If "%{QUERY_STRING} =~ /^v=/ && %{REQUEST_URI} =~ m#/assets/#">
        Header set Cache-Control "public, max-age=31536000, immutable"
    </If>
</IfModule>
CONF
a2enmod -q reqtimeout headers deflate >/dev/null 2>&1; a2enconf -q adstools-tune >/dev/null 2>&1
# A request for a .php file that doesn't exist (robots looking for wp-login.php and the like) gets a 404 from Apache,
# instead of going to PHP-FPM, which answers "Primary script unknown" (AH01071) and takes a PHP worker for it.
if [ $MODE = fpm ]; then
  cat > /etc/apache2/conf-available/zz-adstools-php.conf <<'CONF'
<FilesMatch "\.php$">
    <If "!-f %{REQUEST_FILENAME}">
        SetHandler None
    </If>
</FilesMatch>
CONF
  a2enconf -q zz-adstools-php >/dev/null 2>&1
fi

# The database: enough memory to keep everything cached, and room for every PHP worker.
if [ -d /etc/mysql/mariadb.conf.d ]; then
  POOL=$(( MEM / 8 )); [ $POOL -lt 128 ] && POOL=128; [ $POOL -gt 1024 ] && POOL=1024
  NEW="[mysqld]
innodb_buffer_pool_size = ${POOL}M
max_connections = $(( KIDS + 60 ))
innodb_flush_log_at_trx_commit = 2
skip_name_resolve = 1
tmp_table_size = 64M
max_heap_table_size = 64M
table_open_cache = 2000
slow_query_log = 1
slow_query_log_file = /var/log/mysql/adstools-slow.log
long_query_time = 1"
  if [ "$(cat /etc/mysql/mariadb.conf.d/99-adstools.cnf 2>/dev/null)" != "$NEW" ]; then
    echo "$NEW" > /etc/mysql/mariadb.conf.d/99-adstools.cnf
    systemctl restart mariadb 2>/dev/null || service mariadb restart >/dev/null 2>&1
  fi
fi

APACHE_NOW="$(mods) $(sum /etc/apache2/conf-available/adstools-tune.conf /etc/apache2/conf-available/zz-adstools-php.conf)"
MPM_NOW=$(ls /etc/apache2/mods-enabled 2>/dev/null | grep -E '^mpm_|^php' | tr '\n' ' ')
if [ "$APACHE_NOW" != "$APACHE_WAS" ]; then
  if ! apache2ctl configtest >/dev/null 2>&1; then
    a2disconf -q zz-adstools-php >/dev/null 2>&1   # never leave Apache unable to start
    echo "Apache's settings didn't pass the check, so the new ones weren't loaded. Run: sudo apache2ctl configtest"
  elif [ "$MPM_NOW" != "$MPM_WAS" ]; then systemctl restart apache2 2>/dev/null || service apache2 restart >/dev/null 2>&1   # a new worker model needs a restart
  else systemctl reload apache2 2>/dev/null || service apache2 reload >/dev/null 2>&1; fi   # graceful: open connections finish
fi
if [ $MODE = fpm ]; then echo "Server tuned: $MEM MB memory, PHP-FPM with up to $KIDS PHP workers, HTTP/2 on."
else echo "Server tuned: $MEM MB memory, up to $WORKERS web workers."; fi
