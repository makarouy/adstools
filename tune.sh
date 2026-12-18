#!/usr/bin/env bash
# Fits Apache, PHP and memory to a small VPS (1-2 GB RAM), so the site doesn't stop answering when it's busy.
# setup.sh and update.sh run this. Safe to run again:  sudo bash tune.sh
set -uo pipefail
[ "$(id -u)" = 0 ] || { echo "Run this with sudo."; exit 1; }
MEM=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)
WORKERS=$(( MEM / 60 )); [ $WORKERS -lt 10 ] && WORKERS=10; [ $WORKERS -gt 60 ] && WORKERS=60

# A swap file stops the server freezing when memory runs out for a moment.
if [ "$(awk '/SwapTotal/{print $2}' /proc/meminfo)" = 0 ] && [ ! -e /swapfile ]; then
  if fallocate -l 1G /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=1024 status=none; then
    chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab
    sysctl -q vm.swappiness=10; echo 'vm.swappiness=10' > /etc/sysctl.d/99-adstools.conf
    echo "Added 1 GB of swap."
  fi
fi

# Apache: a worker limit that fits in memory.
cat > /etc/apache2/conf-available/adstools-tune.conf <<CONF
<IfModule mpm_prefork_module>
    StartServers 4
    MinSpareServers 3
    MaxSpareServers 8
    MaxRequestWorkers $WORKERS
    MaxConnectionsPerChild 1000
</IfModule>
# Each request gets its own connection. Something on the network path drops idle connections without
# telling the browser, so a reused one hangs for 20+ seconds ("Server didn't answer"). Fresh ones don't.
KeepAlive Off
Timeout 300
CONF
a2enconf -q adstools-tune >/dev/null 2>&1

# PHP: room for 8 MB upload chunks, and a code cache for speed.
for d in /etc/php/*/apache2/conf.d /etc/php/*/cli/conf.d; do
  [ -d "$d" ] || continue
  cat > "$d/99-adstools.ini" <<INI
upload_max_filesize = 16M
post_max_size = 20M
memory_limit = 256M
max_execution_time = 300
opcache.enable = 1
opcache.memory_consumption = 64
opcache.max_accelerated_files = 4000
opcache.validate_timestamps = 1
opcache.revalidate_freq = 2
INI
done
apache2ctl configtest >/dev/null 2>&1 && (systemctl restart apache2 2>/dev/null || service apache2 restart >/dev/null 2>&1)
echo "Server tuned: $MEM MB memory, up to $WORKERS web workers."
