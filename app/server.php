<?php
/** What the server is doing: read from Linux itself, and kept once a minute by the timer job for the charts. */

function read_proc(string $f): string { return is_readable($f) ? (string)@file_get_contents($f) : ''; }

/** Memory in MB: total, used (what programs really hold), swap total and swap used. */
function server_memory(): array
{
    $m = [];
    foreach (explode("\n", read_proc('/proc/meminfo')) as $l) if (preg_match('/^(\w+):\s+(\d+)/', $l, $x)) $m[$x[1]] = (int)$x[2];
    $t = intdiv($m['MemTotal'] ?? 0, 1024); $avail = intdiv($m['MemAvailable'] ?? 0, 1024);
    $st = intdiv($m['SwapTotal'] ?? 0, 1024);
    return ['total' => $t, 'used' => max(0, $t - $avail), 'swap' => $st, 'swap_used' => max(0, $st - intdiv($m['SwapFree'] ?? 0, 1024))];
}

/** CPU busy share, 0-100, since the last call (or over a short look when there is none). */
function server_cpu(bool $look = true): ?float
{
    $now = preg_match('/^cpu\s+(.+)$/m', read_proc('/proc/stat'), $x) ? array_map('intval', preg_split('/\s+/', trim($x[1]))) : [];
    if (count($now) < 5) return null;
    $was = json_decode((string)setting('cpu_prev'), true);
    if (!is_array($was) || count($was) !== count($now) || array_sum($now) - array_sum($was) <= 0) {
        if (!$look) { set_setting('cpu_prev', json_encode($now)); return null; }
        $was = $now;
        usleep(300000);
        $now = array_map('intval', preg_split('/\s+/', trim(preg_match('/^cpu\s+(.+)$/m', read_proc('/proc/stat'), $x) ? $x[1] : '')));
    }
    if (!$look) set_setting('cpu_prev', json_encode($now));
    $idle = fn($a) => ($a[3] ?? 0) + ($a[4] ?? 0);
    $all = array_sum($now) - array_sum($was);
    return $all > 0 ? round(100 * (1 - ($idle($now) - $idle($was)) / $all), 1) : null;
}

function server_cores(): int { return max(1, preg_match_all('/^processor\s*:/m', read_proc('/proc/cpuinfo'))); }

/** Web workers running now, and the most allowed. */
function server_workers(): array
{
    $fpm = 0; $web = 0;
    foreach (glob('/proc/[0-9]*/comm') ?: [] as $f) { $c = trim(read_proc($f)); if (str_starts_with($c, 'php-fpm')) $fpm++; elseif ($c === 'apache2' || $c === 'httpd') $web++; }
    $max = 0;
    if ($fpm) foreach (glob('/etc/php/*/fpm/pool.d/zz-adstools.conf') ?: [] as $f) if (preg_match('/pm\.max_children\s*=\s*(\d+)/', read_proc($f), $x)) $max = (int)$x[1];
    if (!$fpm) foreach (['/etc/apache2/conf-available/adstools-tune.conf', '/etc/apache2/mods-available/mpm_prefork.conf'] as $f) if (preg_match('/MaxRequestWorkers\s+(\d+)/', read_proc($f), $x)) { $max = (int)$x[1]; break; }
    $n = $fpm ?: $web;
    return ['now' => max(0, $n - ($n > 0 ? 1 : 0)), 'max' => $max];   // the first process only hands out work
}

/** Share of time the disk was busy (0-100) since the last call. */
function server_io(): ?float
{
    $busy = 0; $now = microtime(true);
    foreach (explode("\n", read_proc('/proc/diskstats')) as $l) {
        $f = preg_split('/\s+/', trim($l));
        if (count($f) > 12 && preg_match('/^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme\d+n\d+)$/', $f[2])) $busy += (int)$f[12];   // ms spent doing I/O
    }
    $was = json_decode((string)setting('io_prev'), true);
    set_setting('io_prev', json_encode([$busy, $now]));
    if (!is_array($was) || $now - $was[1] < 5) return null;
    return round(min(100, max(0, ($busy - $was[0]) / (($now - $was[1]) * 10))), 1);
}
/** Video programs (ffmpeg) running now: Live videos and edits. */
function server_videos(): int
{
    $n = 0;
    foreach (glob('/proc/[0-9]*/comm') ?: [] as $f) if (trim(read_proc($f)) === 'ffmpeg') $n++;
    return $n;
}
/** Pages and quick API answers in the minutes before this one: how many, the slowest 5% (ms), and how many took over 2 seconds. */
function server_requests(): array
{
    $all = [];
    $dir = storage_dir() . '/cache';
    $mine = "$dir/req-" . gmdate('YmdHi');
    foreach (glob("$dir/req-*") ?: [] as $f) {
        if ($f >= $mine) continue;   // this minute is still being written
        foreach (explode("\n", (string)@file_get_contents($f)) as $v) if ($v !== '') $all[] = (int)$v;
        @unlink($f);
    }
    if (!$all) return ['n' => 0, 'p95' => null, 'slow' => 0];
    sort($all);
    return ['n' => count($all), 'p95' => $all[(int)floor(0.95 * (count($all) - 1))], 'slow' => count(array_filter($all, fn($v) => $v > 2000))];
}

function server_disk(): array
{
    $dir = is_dir(storage_dir()) ? storage_dir() : '/';
    $t = (float)@disk_total_space($dir); $f = (float)@disk_free_space($dir);
    return ['total' => round($t / 1073741824, 1), 'used' => round(($t - $f) / 1073741824, 1)];
}

/** Waiting posts that should already be out, posts going out now, and Live videos playing. */
function server_queue(): array
{
    return [
        'late' => (int)val("SELECT COUNT(*) FROM targets WHERE status='pending' AND run_at<?", [now(-120)]),
        'busy' => (int)val("SELECT COUNT(*) FROM targets WHERE status='publishing'"),
        'live' => (int)val("SELECT COUNT(*) FROM lives WHERE status='open' AND pid IS NOT NULL"),
    ];
}

function server_snapshot(): array
{
    $load = function_exists('sys_getloadavg') ? (sys_getloadavg() ?: [0, 0, 0]) : [0, 0, 0];
    $os = preg_match('/^PRETTY_NAME="?([^"\n]+)/m', read_proc('/etc/os-release'), $x) ? $x[1] : PHP_OS_FAMILY;
    $db = row("SELECT COALESCE(SUM(data_length+index_length),0) AS bytes, COUNT(*) AS tables FROM information_schema.tables WHERE table_schema=DATABASE()");
    $op = function_exists('opcache_get_status') ? @opcache_get_status(false) : false;
    return [
        'cpu' => null, 'cores' => server_cores(), 'load' => array_map(fn($v) => round((float)$v, 2), $load),
        'mem' => server_memory(), 'disk' => server_disk(), 'workers' => server_workers(), 'queue' => server_queue(),
        'uptime' => (int)(float)read_proc('/proc/uptime'), 'os' => $os, 'host' => gethostname() ?: '',
        'php' => PHP_VERSION, 'php_mem' => ini_get('memory_limit'), 'upload' => ini_get('upload_max_filesize'), 'post' => ini_get('post_max_size'),
        'opcache' => $op && !empty($op['opcache_enabled']) ? round((float)($op['opcache_statistics']['opcache_hit_rate'] ?? 0), 1) : null,
        'db_version' => (string)val('SELECT VERSION()'), 'db_bytes' => (int)$db['bytes'], 'db_conn' => (int)(row("SHOW STATUS LIKE 'Threads_connected'")['Value'] ?? 0),
        'files' => (int)val('SELECT COALESCE(SUM(size),0) FROM media'), 'file_count' => (int)val('SELECT COUNT(*) FROM media'),
    ];
}

/** Called each minute by the timer job. Keeps 14 days. */
function record_server_stats(): void
{
    $m = server_memory(); $d = server_disk(); $w = server_workers(); $qq = server_queue();
    $load = function_exists('sys_getloadavg') ? (sys_getloadavg() ?: [0]) : [0];
    $r = server_requests();
    q('INSERT IGNORE INTO server_stats (at, cpu, load1, mem_used, mem_total, disk_used, disk_total, workers, late, busy, online, swap_used, io_busy, videos, reqs, req_p95, req_slow) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', [
        gmdate('Y-m-d H:i:00'), server_cpu(false), round((float)$load[0], 2), $m['used'], $m['total'], $d['used'], $d['total'], $w['now'], $qq['late'], $qq['busy'],
        (int)val('SELECT COUNT(*) FROM users WHERE last_seen>?', [now(-300)]), $m['swap_used'], server_io(), server_videos(), $r['n'], $r['p95'], $r['slow'],
    ]);
    if (random_int(1, 60) === 1) q('DELETE FROM server_stats WHERE at<?', [now(-14 * 86400)]);
}

/** Points for the charts: one per minute for an hour, per 10 minutes for a day, per hour for a week. */
function server_history(string $range): array
{
    [$secs, $bucket] = ['1h' => [3600, 60], '24h' => [86400, 600], '7d' => [604800, 3600], '14d' => [1209600, 7200]][$range] ?? [86400, 600];
    return rows("SELECT FLOOR(UNIX_TIMESTAMP(at)/$bucket)*$bucket AS t, ROUND(AVG(cpu),1) AS cpu, ROUND(MAX(load1),2) AS load1, ROUND(AVG(mem_used)) AS mem, MAX(mem_total) AS mem_total,
        ROUND(MAX(disk_used),1) AS disk, MAX(disk_total) AS disk_total, MAX(workers) AS workers, MAX(late) AS late, MAX(busy) AS busy, MAX(online) AS online,
        ROUND(AVG(swap_used)) AS swap, ROUND(AVG(io_busy),1) AS io, MAX(videos) AS videos, SUM(reqs) AS reqs, MAX(req_p95) AS p95, SUM(req_slow) AS slow
        FROM server_stats WHERE at>=? GROUP BY t ORDER BY t", [gmdate('Y-m-d H:i:s', time() - $secs)]);
}

function nice_bytes(float $b): string
{
    foreach (['B', 'KB', 'MB', 'GB', 'TB'] as $i => $u) if ($b < 1024 ** ($i + 1) || $u === 'TB') return round($b / 1024 ** $i, $i > 1 ? 1 : 0) . ' ' . $u;
    return '';
}
function nice_uptime(int $s): string
{
    $d = intdiv($s, 86400); $h = intdiv($s % 86400, 3600); $m = intdiv($s % 3600, 60);
    return $d ? plural($d, 'day') . ', ' . plural($h, 'hour') : ($h ? plural($h, 'hour') . ', ' . plural($m, 'minute') : plural($m, 'minute'));
}
