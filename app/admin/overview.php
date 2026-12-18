<?php
$r = admin_range();
[$a, $b] = [$r['a'], $r['b']];
$now = admin_totals($a, $b);
$was = admin_totals($r['pa'], $r['pb']);
$daily = admin_daily($r);
$fmtd = fn(DateTimeImmutable $d) => $d->format('j M Y');
$span = $r['days'] === 1 ? $fmtd($r['from']) : $fmtd($r['from']) . ' – ' . $fmtd($r['to']);

/* The change against the same number of days just before. */
$change = function (string $k) use ($now, $was, $r): string {
    if ($r['pick'] === 'all') return '';
    [$x, $y] = [$now[$k], $was[$k]];
    if (!$y) return $x ? '<small class="up">Up from zero</small>' : '<small>No change</small>';
    $p = round(($x - $y) / $y * 100);
    return $p == 0 ? '<small>No change</small>' : '<small class="' . ($p > 0 ? 'up' : 'down') . '">' . ($p > 0 ? '+' : '') . $p . '%</small>';
};
$paying = (int)val('SELECT COUNT(*) FROM users WHERE plan_id<>1 AND plan_until>?', [now()]);
$ending = rows('SELECT u.*, p.name AS plan FROM users u JOIN plans p ON p.id=u.plan_id WHERE u.plan_id<>1 AND u.plan_until BETWEEN ? AND ? ORDER BY u.plan_until LIMIT 8', [now(), now(7 * 86400)]);
$tiles = [
    ['Income', money($now['income']), $change('income'), plural((int)$now['paid'], 'payment')],
    ['New clients', number_format($now['joined']), $change('joined'), ''],
    ['Clients who posted', number_format($now['posters']), $change('posters'), ''],
    ['Posts published', number_format($now['published']), $change('published'), round($now['rate']) . '% worked'],
    ['Comments answered', number_format($now['replies']), $change('replies'), ''],
    ['Paying clients now', number_format($paying), '', count($ending) ? plural(count($ending), 'plan') . ' end within 7 days' : ''],
];

/* From sign-up to paying, for the people who joined in this range. */
$joined = 'SELECT id FROM users WHERE created_at>=? AND created_at<?';
$funnel = [
    ['Joined', (int)$now['joined']],
    ['Connected Facebook', (int)val("SELECT COUNT(DISTINCT user_id) FROM fb_accounts WHERE user_id IN ($joined)", [$a, $b])],
    ['Posted at least once', (int)val("SELECT COUNT(DISTINCT user_id) FROM posts WHERE user_id IN ($joined)", [$a, $b])],
    ['Paid at least once', (int)val("SELECT COUNT(DISTINCT user_id) FROM orders WHERE status='approved' AND amount>0 AND user_id IN ($joined)", [$a, $b])],
];
$byPlan = rows('SELECT p.name, COUNT(u.id) AS n FROM plans p LEFT JOIN users u ON p.id = CASE WHEN u.plan_id<>1 AND u.plan_until>? THEN u.plan_id ELSE 1 END GROUP BY p.id ORDER BY p.sort, p.id', [now()]);
$income = rows("SELECT p.name, SUM(o.amount) AS n, COUNT(*) AS c FROM orders o JOIN plans p ON p.id=o.plan_id WHERE o.status='approved' AND o.amount>0 AND o.decided_at>=? AND o.decided_at<? GROUP BY p.id ORDER BY n DESC", [$a, $b]);
$methods = rows("SELECT method, SUM(amount) AS n, COUNT(*) AS c FROM orders WHERE status='approved' AND amount>0 AND decided_at>=? AND decided_at<? GROUP BY method ORDER BY n DESC", [$a, $b]);
$kinds = rows('SELECT type, COUNT(*) AS n FROM posts WHERE created_at>=? AND created_at<? GROUP BY type ORDER BY n DESC', [$a, $b]);
$top = rows("SELECT u.*, COUNT(t.id) AS posts, COUNT(DISTINCT t.page_id) AS pages,
    (SELECT COALESCE(SUM(o.amount),0) FROM orders o WHERE o.user_id=u.id AND o.status='approved' AND o.decided_at>=? AND o.decided_at<?) AS spent
    FROM users u JOIN posts p ON p.user_id=u.id JOIN targets t ON t.post_id=p.id AND t.status IN ('published','deleted') AND t.finished_at>=? AND t.finished_at<?
    GROUP BY u.id ORDER BY posts DESC LIMIT 10", [$a, $b, $a, $b]);
$errors = rows("SELECT error, COUNT(*) AS n, COUNT(DISTINCT p.user_id) AS people FROM targets t JOIN posts p ON p.id=t.post_id WHERE t.status='failed' AND t.finished_at>=? AND t.finished_at<? GROUP BY error ORDER BY n DESC LIMIT 5", [$a, $b]);

$todo = array_filter([
    cfg('fb_app_id') && cfg('fb_app_secret') ? null : ['facebook', 'Add your Facebook app so people can connect Pages.'], setting('cron_last') > now(-600) ? null : ['server', 'Start the timer job.'],
    payment_methods() ? null : ['payment', 'Choose how customers pay.'], $review ? ['orders', plural($review, 'payment') . ' waiting for your check.'] : null, cfg('support_email') ? null : ['legal', 'Add a support email.'], str_starts_with(cfg('base_url'), 'https://') ? null : ['server', 'Turn on HTTPS.']]);
$link = fn(array $q) => url('admin.php?' . http_build_query(['s' => 'overview'] + $q));
$keep = $r['pick'] ? ['r' => $r['pick']] : ['from' => $r['from']->format('Y-m-d'), 'to' => $r['to']->format('Y-m-d')];
$list = fn(array $rows, string $none, callable $name, ?callable $small = null) => '<div class="rankbox">' . ($rows ? '<ul class="rank">' . implode('', array_map(function ($x) use ($rows, $name, $small) {
    $max = max(array_map(fn($y) => (float)$y['n'], $rows)) ?: 1;
    return '<li><strong>' . e($name($x)) . '</strong><b>' . ($small ? $small($x) : number_format((float)$x['n'])) . '</b><span class="track"><span data-w="' . round((float)$x['n'] / $max * 100) . '"></span></span></li>';
}, $rows)) . '</ul>' : '<p class="muted">' . $none . '</p>') . '</div>';
?>
<div class="head"><div><h1>Overview</h1><p class="muted"><?= $span ?><?= $r['pick'] === 'all' ? '' : '. Changes are against the ' . plural($r['days'], 'day') . ' before.' ?></p></div>
<a class="button" href="<?= $link($keep + ['csv' => 1]) ?>">Download CSV</a></div>
<?php notice($error) ?>
<?= range_form($r, 'overview') ?>
<?php if ($todo): ?><section class="panel"><h2>To do</h2><ul class="list"><?php foreach ($todo as [$s, $t]): ?><li><span class="grow"><?= e($t) ?></span><a class="button" href="<?= url("admin.php?s=$s") ?>">Open</a></li><?php endforeach ?></ul></section><?php endif ?>
<div class="tiles six"><?php foreach ($tiles as [$l, $v, $c, $s]): ?><div class="tile"><span><?= $l ?></span><strong><?= $v ?></strong><?= $c ?><?= $s ? '<small>' . $s . '</small>' : '' ?></div><?php endforeach ?></div>
<?php $by = $r['month'] ? ', by month' : ', by day';
$charts = [['Income' . $by, '$', array_map(fn($d, $x) => [$d, $x['income']], array_keys($daily), $daily)], ['New clients' . $by, '', array_map(fn($d, $x) => [$d, $x['joined']], array_keys($daily), $daily)],
    ['Posts' . $by, '', array_map(fn($d, $x) => [$d, $x['published'], $x['failed']], array_keys($daily), $daily)], ['Clients who posted' . $by, '', array_map(fn($d, $x) => [$d, $x['posters']], array_keys($daily), $daily)]]; ?>
<div class="grid2 gap"><?php foreach ($charts as [$l, $unit, $x]): ?><section class="panel"><h2><?= $l ?></h2><div class="chart" data-series="<?= e(json_encode($x)) ?>" data-unit="<?= $unit ?>" data-name="<?= e($l) ?>"></div><?php if (count($x[0]) === 3): ?><div class="legend"><span class="k sent">Published</span><span class="k failed">Failed</span></div><?php endif ?></section><?php endforeach ?></div>

<h2 class="band">Clients</h2>
<div class="grid2 gap"><section class="panel"><h2>From sign-up to paying</h2><p class="muted">People who joined in these dates.</p>
<?php if (!$funnel[0][1]): ?><p class="muted">Nobody joined in these dates.</p><?php else: ?><ul class="rank funnel"><?php foreach ($funnel as $i => [$l, $v]): $p = round($v / $funnel[0][1] * 100); ?><li><strong><?= $l ?></strong><b><?= number_format($v) ?> <small><?= $p ?>%</small></b><span class="track"><span data-w="<?= $p ?>"></span></span></li><?php endforeach ?></ul><?php endif ?></section>
<section class="panel"><h2>Clients by plan, now</h2><?= $list($byPlan, 'No clients yet.', fn($x) => $x['name']) ?></section></div>
<section class="panel"><h2>Most active clients</h2><?php if (!$top): ?><p class="muted">No posts in these dates.</p><?php else: ?><table class="table"><thead><tr><th>Client</th><th>Plan</th><th class="num">Posts</th><th class="num">Pages</th><th class="num">Paid</th><th>Last seen</th></tr></thead><tbody><?php foreach ($top as $x): ?><tr><td class="who"><?= avatar($x) ?><div><a href="<?= url('admin.php?s=users&id=' . (int)$x['id']) ?>"><?= e($x['email']) ?></a><small><?= e($x['name']) ?></small></div></td><td><?= plan_badge($x) ?></td><td class="num" data-label="Posts"><?= number_format($x['posts']) ?></td><td class="num" data-label="Pages"><?= (int)$x['pages'] ?></td><td class="num" data-label="Paid"><?= $x['spent'] > 0 ? money($x['spent']) : '' ?></td><td><?= when($x['last_seen']) ?></td></tr><?php endforeach ?></tbody></table><?php endif ?></section>
<?php if ($ending): ?><section class="panel"><h2>Plans ending in the next 7 days</h2><ul class="list"><?php foreach ($ending as $x): ?><li class="who"><?= avatar($x) ?><a class="grow" href="<?= url('admin.php?s=users&id=' . (int)$x['id']) ?>"><?= e($x['email']) ?></a><?= plan_badge($x) ?><small><?= when($x['plan_until']) ?></small><a class="button" href="<?= url('admin.php?s=orders&for=' . rawurlencode($x['email'])) ?>">Make invoice</a></li><?php endforeach ?></ul></section><?php endif ?>

<h2 class="band">Money and posts</h2>
<div class="grid2 gap"><section class="panel"><h2>Income by plan</h2><?= $list($income, 'No payments in these dates.', fn($x) => $x['name'], fn($x) => money($x['n']) . ' <small>' . plural((int)$x['c'], 'payment') . '</small>') ?></section>
<section class="panel"><h2>How people paid</h2><?= $list($methods, 'No payments in these dates.', fn($x) => PAID_BY[$x['method']] ?? $x['method'], fn($x) => money($x['n']) . ' <small>' . plural((int)$x['c'], 'payment') . '</small>') ?></section>
<section class="panel"><h2>What people post</h2><?= $list($kinds, 'No posts in these dates.', fn($x) => POST_TYPES[$x['type']] ?? $x['type']) ?></section>
<section class="panel"><h2>Why posts failed</h2><?php if (!$errors): ?><p class="muted">No failed posts in these dates.</p><?php else: ?><ul class="list"><?php foreach ($errors as $x): ?><li><span class="grow"><?= e($x['error'] ?: 'No reason given') ?></span><small><span><?= plural((int)$x['n'], 'time') ?></span> · <span><?= plural((int)$x['people'], 'client') ?></span></small></li><?php endforeach ?></ul><?php endif ?></section></div>
