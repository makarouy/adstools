<?php
/* Numbers for the admin Overview. Dates are picked in the site's own time zone (Admin > Site settings). */

function site_tz(): DateTimeZone
{
    try { return new DateTimeZone(setting('timezone') ?: 'Asia/Phnom_Penh'); } catch (Throwable) { return new DateTimeZone('Asia/Phnom_Penh'); }
}

/** The range the admin picked. Returns local dates, UTC limits, the period before it, and how to group. */
function admin_range(): array
{
    $tz = site_tz();
    $today = new DateTimeImmutable('today', $tz);
    $quick = [
        'today' => ['Today', $today, $today],
        'yesterday' => ['Yesterday', $today->modify('-1 day'), $today->modify('-1 day')],
        '7' => ['7 days', $today->modify('-6 days'), $today],
        '30' => ['30 days', $today->modify('-29 days'), $today],
        'month' => ['This month', $today->modify('first day of this month'), $today],
        'last' => ['Last month', $today->modify('first day of last month'), $today->modify('last day of last month')],
        'year' => ['This year', $today->setDate((int)$today->format('Y'), 1, 1), $today],
        'all' => ['All time', null, $today],
    ];
    $pick = query('r');
    $from = $to = null;
    $ok = fn($s) => is_string($s) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $s) ? DateTimeImmutable::createFromFormat('!Y-m-d', $s, $tz) : null;
    if (!isset($quick[$pick]) && ($f = $ok(query('from'))) && ($t = $ok(query('to')))) {
        [$from, $to] = $f <= $t ? [$f, $t] : [$t, $f];
        $pick = '';
    } else {
        $pick = isset($quick[$pick]) ? $pick : '30';
        [, $from, $to] = $quick[$pick];
        if ($pick === 'all') {
            $first = val('SELECT LEAST(COALESCE((SELECT MIN(created_at) FROM users), NOW()), COALESCE((SELECT MIN(created_at) FROM orders), NOW()))');
            $from = $first ? (new DateTimeImmutable($first, new DateTimeZone('UTC')))->setTimezone($tz)->setTime(0, 0) : $today;
        }
    }
    if ($to > $today) $to = $today;
    if ($from > $to) $from = $to;
    $days = (int)$from->diff($to)->days + 1;
    $utc = fn(DateTimeImmutable $d) => $d->setTimezone(new DateTimeZone('UTC'))->format('Y-m-d H:i:s');
    $end = $to->modify('+1 day');
    return [
        'pick' => $pick, 'quick' => array_map(fn($q) => $q[0], $quick),
        'from' => $from, 'to' => $to, 'days' => $days,
        'a' => $utc($from), 'b' => $utc($end),
        'pa' => $utc($from->modify("-$days days")), 'pb' => $utc($from),
        'month' => $days > 92,
        'offset' => $from->format('P'),
    ];
}

/** One row per day (or month for long ranges) with every number the Overview charts use. */
function admin_daily(array $r): array
{
    $group = $r['month'] ? '%Y-%m' : '%Y-%m-%d';
    $local = fn(string $col) => "DATE_FORMAT(CONVERT_TZ($col,'+00:00','{$r['offset']}'),'$group')";
    $out = [];
    for ($d = $r['from']; $d <= $r['to']; $d = $d->modify('+1 day')) $out[$d->format($r['month'] ? 'Y-m' : 'Y-m-d')] = ['income' => 0.0, 'paid' => 0, 'joined' => 0, 'posters' => 0, 'published' => 0, 'failed' => 0];
    $put = function (string $sql, array $cols) use (&$out, $r) {
        foreach (rows($sql, [$r['a'], $r['b']]) as $x) if (isset($out[$x['d']])) foreach ($cols as $c) $out[$x['d']][$c] = $c === 'income' ? (float)$x[$c] : (int)$x[$c];
    };
    $put('SELECT ' . $local('decided_at') . " AS d, SUM(amount) AS income, COUNT(*) AS paid FROM orders WHERE status='approved' AND amount>0 AND decided_at>=? AND decided_at<? GROUP BY d", ['income', 'paid']);
    $put('SELECT ' . $local('created_at') . ' AS d, COUNT(*) AS joined FROM users WHERE created_at>=? AND created_at<? GROUP BY d', ['joined']);
    $put('SELECT ' . $local('created_at') . ' AS d, COUNT(DISTINCT user_id) AS posters FROM posts WHERE created_at>=? AND created_at<? GROUP BY d', ['posters']);
    $put('SELECT ' . $local('finished_at') . " AS d, SUM(status='published' OR status='deleted') AS published, SUM(status='failed') AS failed FROM targets WHERE finished_at>=? AND finished_at<? GROUP BY d", ['published', 'failed']);
    return $out;
}

/** The headline numbers for a period. */
function admin_totals(string $a, string $b): array
{
    $n = fn($sql) => (float)val($sql, [$a, $b]);
    $pub = $n("SELECT COUNT(*) FROM targets WHERE status IN ('published','deleted') AND finished_at>=? AND finished_at<?");
    $bad = $n("SELECT COUNT(*) FROM targets WHERE status='failed' AND finished_at>=? AND finished_at<?");
    return [
        'income' => $n("SELECT COALESCE(SUM(amount),0) FROM orders WHERE status='approved' AND decided_at>=? AND decided_at<?"),
        'paid' => $n("SELECT COUNT(*) FROM orders WHERE status='approved' AND amount>0 AND decided_at>=? AND decided_at<?"),
        'buyers' => $n("SELECT COUNT(DISTINCT user_id) FROM orders WHERE status='approved' AND amount>0 AND decided_at>=? AND decided_at<?"),
        'joined' => $n('SELECT COUNT(*) FROM users WHERE created_at>=? AND created_at<?'),
        'posters' => $n('SELECT COUNT(DISTINCT user_id) FROM posts WHERE created_at>=? AND created_at<?'),
        'published' => $pub, 'failed' => $bad, 'rate' => $pub + $bad ? $pub / ($pub + $bad) * 100 : 0,
        'replies' => $n('SELECT COUNT(*) FROM replies WHERE ok=1 AND created_at>=? AND created_at<?'),
    ];
}

function admin_csv(array $r): never
{
    $f = 'overview-' . $r['from']->format('Y-m-d') . '-to-' . $r['to']->format('Y-m-d') . '.csv';
    header('Content-Type: text/csv; charset=utf-8');
    header('Content-Disposition: attachment; filename="' . $f . '"');
    $o = fopen('php://output', 'w');
    fwrite($o, "\xEF\xBB\xBF");
    fputcsv($o, [$r['month'] ? 'Month' : 'Date', 'Income (USD)', 'Payments', 'New clients', 'Clients who posted', 'Posts published', 'Posts failed'], ',', '"', '');
    foreach (admin_daily($r) as $d => $x) fputcsv($o, [$d, number_format($x['income'], 2, '.', ''), $x['paid'], $x['joined'], $x['posters'], $x['published'], $x['failed']], ',', '"', '');
    exit;
}

/** Quick date buttons plus From and To. $keep holds other filters to carry along. */
function range_form(array $r, string $room, array $keep = [], string $extra = ''): string
{
    $link = fn(array $q) => url('admin.php?' . http_build_query(['s' => $room] + $q + array_filter($keep, fn($v) => $v !== '')));
    $max = (new DateTimeImmutable('today', site_tz()))->format('Y-m-d');
    $h = '<form class="range panel" method="get" action="' . url('admin.php') . '"><input type="hidden" name="s" value="' . e($room) . '">';
    foreach ($keep as $k => $v) if ($v !== '') $h .= '<input type="hidden" name="' . e($k) . '" value="' . e($v) . '">';
    $h .= '<nav class="seg" aria-label="Quick dates">';
    foreach ($r['quick'] as $k => $l) $h .= '<a href="' . $link(['r' => $k]) . '"' . ($r['pick'] === (string)$k ? ' aria-current="true"' : '') . '>' . $l . '</a>';
    return $h . '</nav><div class="dates"><label>From<input type="date" name="from" value="' . $r['from']->format('Y-m-d') . '" max="' . $max . '"></label><label>To<input type="date" name="to" value="' . $r['to']->format('Y-m-d') . '" max="' . $max . '"></label>' . $extra . '<button class="primary">Show</button></div></form>';
}
