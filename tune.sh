#!/usr/bin/env bash
# Fits Apache, PHP and the database to this VPS, so the site keeps answering when it's busy.
# Runs PHP in PHP-FPM behind Apache's event worker with HTTP/2: one connection per browser carries
# every request at once, and a slow upload or video no longer holds a whole Apache process.
# setup.sh and update.sh run this. Safe to run again:  sudo bash tune.sh
set -uo pipefail
[ "$(id -u)" = 0 ] || { echo "Run this with sudo."; exit 1; }
MEM=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)
PHPV=$(php -r 'echo PHP_MAJOR_VERSION.".".PHP_MINOR_VERSION;' 2>/dev/null)
KIDS=$(( MEM / 60 )); [ $KIDS -lt 10 ] && KIDS=10; [ $KIDS -gt 80 ] && KIDS=80          # PHP workers
WORKERS=$(( MEM / 25 )); [ $WORKERS -lt 20 ] && WORKERS=20; [ $WORKERS -gt 120 ] && WORKERS=120   # only if PHP-FPM can't be used

# A swap file stops the server freezing when memory runs out for a moment.
if [ "$(awk '/SwapTotal/{print $2}' /proc/meminfo)" = 0 ] && [ ! -e /swapfile ]; then
  if fallocate -l 1G /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=1024 status=none; then
    chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab
    sysctl -q vm.swappiness=10; echo 'vm.swappiness=10' > /etc/sysctl.d/99-adstools.conf
    echo "Added 1 GB of swap."
  fi
fi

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
POOL
    systemctl enable -q php$PHPV-fpm 2>/dev/null; systemctl restart php$PHPV-fpm 2>/dev/null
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
CONF
a2enmod -q reqtimeout >/dev/null 2>&1; a2enconf -q adstools-tune >/dev/null 2>&1

# The database: enough memory to keep everything cached, and room for every PHP worker.
if [ -d /etc/mysql/mariadb.conf.d ]; then
  POOL=$(( MEM / 8 )); [ $POOL -lt 128 ] && POOL=128; [ $POOL -gt 1024 ] && POOL=1024
  NEW="[mysqld]
innodb_buffer_pool_size = ${POOL}M
max_connections = $(( KIDS + 60 ))
innodb_flush_log_at_trx_commit = 2
skip_name_resolve = 1"
  if [ "$(cat /etc/mysql/mariadb.conf.d/99-adstools.cnf 2>/dev/null)" != "$NEW" ]; then
    echo "$NEW" > /etc/mysql/mariadb.conf.d/99-adstools.cnf
    systemctl restart mariadb 2>/dev/null || service mariadb restart >/dev/null 2>&1
  fi
fi

apache2ctl configtest >/dev/null 2>&1 && (systemctl restart apache2 2>/dev/null || service apache2 restart >/dev/null 2>&1)
if [ $MODE = fpm ]; then echo "Server tuned: $MEM MB memory, PHP-FPM with up to $KIDS PHP workers, HTTP/2 on."
else echo "Server tuned: $MEM MB memory, up to $WORKERS web workers."; fi
