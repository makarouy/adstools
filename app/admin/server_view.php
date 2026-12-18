<?php
/** Admin, Server: what the machine is doing now, and over time. Refreshes itself every 30 seconds. */
$snap = server_snapshot();
$range = in_array(query('r'), ['1h', '24h', '7d', '14d'], true) ? query('r') : '24h';
$hist = server_history($range);
$pct = fn($a, $b) => $b > 0 ? round(100 * $a / $b) : 0;
$gb = fn($mb) => round($mb / 1024, 1);
$level = fn($p) => $p >= 90 ? 'bad' : ($p >= 70 ? 'warn' : 'ok');
$m = $snap['mem']; $d = $snap['disk']; $w = $snap['workers']; $qq = $snap['queue'];
$online = (int)val('SELECT COUNT(*) FROM users WHERE last_seen>?', [now(-300)]);
// The average over the last minute, from the timer job. A look taken right now would mostly see this page being made.
$last = row('SELECT cpu FROM server_stats WHERE at>? AND cpu IS NOT NULL ORDER BY at DESC LIMIT 1', [now(-180)]);
$cpu = $last ? (float)$last['cpu'] : ($snap['cpu'] ?? 0);
$loadp = $pct($snap['load'][0], $snap['cores']);
$tiles = [
    ['CPU', round($cpu) . '%', $cpu, ($last ? 'Last minute · ' : '') . plural($snap['cores'], 'core') . ' · load ' . implode(' / ', $snap['load'])],
    ['Memory', $gb($m['used']) . ' / ' . $gb($m['total']) . ' GB', $pct($m['used'], $m['total']), $m['swap'] ? 'Swap ' . $gb($m['swap_used']) . ' / ' . $gb($m['swap']) . ' GB' : 'No swap'],
    ['Disk', $d['used'] . ' / ' . $d['total'] . ' GB', $pct($d['used'], $d['total']), round($d['total'] - $d['used'], 1) . ' GB free'],
    ['Web workers', $w['now'] . ($w['max'] ? ' / ' . $w['max'] : ''), $w['max'] ? $pct($w['now'], $w['max']) : 0, $w['max'] ? 'When all are busy, pages wait.' : 'Most allowed is unknown.'],
];
$speed = row('SELECT SUM(reqs) AS n, MAX(req_p95) AS p95, SUM(req_slow) AS slow FROM server_stats WHERE at>?', [now(-600)]);
$p95 = (int)($speed['p95'] ?? 0);
$pts = array_map(fn($r) => (int)$r['t'], $hist);
$col = fn($k, $f = null) => array_map(fn($r) => $r[$k] === null ? null : ($f ? $f($r) : (float)$r[$k]), $hist);
$charts = [
    ['CPU', '%', 100, [['CPU', 'a', $col('cpu')]]],
    ['Memory', '%', 100, [['Memory', 'b', $col('mem', fn($r) => $r['mem_total'] ? round(100 * $r['mem'] / $r['mem_total'], 1) : 0)]]],
    ['Web workers', '', $w['max'] ?: null, [['Web workers', 'c', $col('workers')]]],
    ['Posts and people', '', null, [['People online', 'a', $col('online')], ['Publishing', 'd', $col('busy')], ['Late', 'e', $col('late')]]],
    ['Disk', ' GB', $d['total'] ?: null, [['Disk', 'd', $col('disk')]]],
    ['Load', '', null, [['Load', 'b', $col('load1')]]],
    ['Page speed (slowest 5%)', ' ms', null, [['Page speed (slowest 5%)', 'a', $col('p95')]]],
    ['Pages and API answers', '', null, [['Answers', 'c', $col('reqs')], ['Over 2 seconds', 'e', $col('slow')]]],
    ['Swap and disk', '', null, [['Swap used (MB)', 'b', $col('swap')], ['Disk busy (%)', 'd', $col('io')], ['Video programs', 'e', $col('videos')]]],
];
$facts = [
    ['Server', e($snap['os']) . ($snap['host'] ? ' · ' . e($snap['host']) : '')],
    ['Up for', nice_uptime($snap['uptime'])],
    ['Server time', e(gmdate('Y-m-d H:i') . ' UTC · ' . (new DateTime('now', site_tz()))->format('H:i') . ' ' . site_tz()->getName())],
    ['Timer job', setting('cron_last') ? when(setting('cron_last')) : 'Never'],
    ['PHP', e($snap['php']) . ' · memory ' . e($snap['php_mem']) . ' · upload ' . e($snap['upload']) . ' / ' . e($snap['post'])],
    ['Code cache (OPcache)', $snap['opcache'] === null ? 'Off' : 'On · ' . $snap['opcache'] . '% hits'],
    ['Database', e($snap['db_version']) . ' · ' . nice_bytes($snap['db_bytes']) . ' · ' . plural($snap['db_conn'], 'connection')],
    ['Stored files', plural($snap['file_count'], 'file') . ' · ' . nice_bytes($snap['files'])],
    ['Live videos playing', $qq['live'] . ' · most at once ' . max_players()],
    ['Video programs (ffmpeg)', (string)server_videos()],
    ['Facebook', fb_resting() ? 'Asked apps to slow down. Auto Reply and results wait until ' . e(when(setting('fb_rest_until'))) : 'Normal'],
];
?>
<div id="srv" data-refresh="30">
<div class="srvhead"><h2>Right now</h2><span class="muted small" role="status"><span>Updated</span> <time><?= e((new DateTime('now', site_tz()))->format('H:i:s')) ?></time> · <span>every 30 seconds</span></span></div>
<div class="tiles srvtiles"><?php foreach ($tiles as [$l, $v, $p, $s]): ?><div class="tile <?= $level($p) ?>"><span><?= $l ?></span><strong><?= $v ?></strong><div class="track" role="meter" aria-valuenow="<?= (int)$p ?>" aria-valuemin="0" aria-valuemax="100" aria-label="<?= $l ?>"><span data-w="<?= (int)$p ?>"></span></div><small><?= $s ?></small></div><?php endforeach ?>
<div class="tile <?= $p95 > 2000 ? 'bad' : ($p95 > 800 ? 'warn' : 'ok') ?>"><span>Page speed</span><strong><?= $speed['n'] ? $p95 . ' ms' : '–' ?></strong><small><?= $speed['n'] ? 'Slowest 5%, last 10 minutes · ' . plural((int)$speed['slow'], 'slow answer') : 'No pages opened in the last 10 minutes' ?></small></div>
<div class="tile"><span>People online</span><strong><?= $online ?></strong><small>Used the site in the last 5 minutes</small></div>
<div class="tile <?= $qq['late'] ? 'warn' : 'ok' ?>"><span>Posts</span><strong><?= $qq['busy'] ?> <small>publishing</small></strong><small><?= $qq['late'] ? plural($qq['late'], 'post') . ' late. Check the timer job.' : 'None late' ?></small></div></div>
<section class="panel"><div class="srvhead"><h2>Over time</h2><nav class="tabs small" aria-label="Time"><?php foreach (['1h' => '1 hour', '24h' => '24 hours', '7d' => '7 days', '14d' => '14 days'] as $k => $l): ?><a href="<?= e(url("admin.php?s=server&r=$k")) ?>"<?= $k === $range ? ' aria-current="page"' : '' ?>><?= $l ?></a><?php endforeach ?></nav></div>
<?php if (count($hist) < 2): ?><p class="muted">The timer job saves a reading every minute. Charts appear after a few minutes.</p><?php else: ?>
<div class="grid2 gap srvcharts"><?php foreach ($charts as [$l, $unit, $max, $series]): ?><div><h3><?= $l ?></h3><div class="lines" data-lines="<?= e(json_encode(['t' => $pts, 'unit' => $unit, 'max' => $max, 's' => array_map(fn($x) => [tr($x[0]), $x[1], $x[2]], $series)])) ?>" data-name="<?= e($l) ?>"></div><?php if (count($series) > 1): ?><div class="legend"><?php foreach ($series as [$n, $c]): ?><span class="k l-<?= $c ?>"><?= $n ?></span><?php endforeach ?></div><?php endif ?></div><?php endforeach ?></div>
<?php endif ?></section>
<section class="panel"><h2>Details</h2><dl class="srvfacts"><?php foreach ($facts as [$k, $v]): ?><div><dt><?= $k ?></dt><dd><?= $v ?></dd></div><?php endforeach ?></dl></section>
</div>
