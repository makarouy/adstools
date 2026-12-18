<?php
require __DIR__ . '/../app/bootstrap.php';
$u = require_user();
$id = (int)$u['id'];
$plan = plan_of($u);
$used = posts_today($id);
$pages = rows('SELECT id,name FROM fb_pages WHERE user_id=? ORDER BY name', [$id]);
// Half a year, so that 90 days can be compared with the 90 days before. Worked out again when a post finishes, or after 2 minutes.
$last = (string)val("SELECT MAX(finished_at) FROM targets WHERE user_id=? AND status IN ('published','failed')", [$id]);
$sentJson = cached("dash:$id:$last", 120, function () use ($id) {
    $sent = rows("SELECT t.finished_at AS at, t.status, t.page_name, p.type, t.likes, t.comments, t.shares, t.fb_post_id, COALESCE(t.message,p.message) AS text FROM targets t JOIN posts p ON p.id=t.post_id
        WHERE t.user_id=? AND t.status IN ('published','failed') AND t.finished_at>? ORDER BY t.finished_at DESC LIMIT 10000", [$id, now(-181 * 86400)]);
    $score = fn($t) => (int)$t['likes'] + (int)$t['comments'] + (int)$t['shares'];
    $best = $sent; usort($best, fn($a, $b) => $score($b) <=> $score($a));
    $keep = []; foreach (array_slice($best, 0, 300) as $b) $keep[$b['fb_post_id'] . $b['at']] = true;   // only the best ones need their words
    return json_encode(array_map(fn($t) => [strtotime($t['at'] . ' UTC'), $t['status'] === 'published' ? 1 : 0, $t['page_name'], $t['type'], $t['likes'] === null ? null : [(int)$t['likes'], (int)$t['comments'], (int)$t['shares']], isset($keep[$t['fb_post_id'] . $t['at']]) ? mb_substr($t['text'] ?: POST_TYPES[$t['type']], 0, 90) : ''], $sent), JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
});
$soon = array_slice(array_values(array_unique(array_column(rows("SELECT post_id FROM targets WHERE user_id=? AND status='pending' ORDER BY run_at LIMIT 60", [$id]), 'post_id'))), 0, 6);
$next = $soon ? rows("SELECT p.type, COALESCE(MAX(t.message),p.message) AS text, MIN(t.run_at) AS at, COUNT(*) AS n, MIN(t.page_name) AS page, MIN(t.page_id) AS pid FROM posts p JOIN targets t ON t.post_id=p.id WHERE p.id IN (" . implode(',', array_map('intval', $soon)) . ") AND t.status='pending' GROUP BY p.id ORDER BY at LIMIT 6") : [];
$bad = rows("SELECT p.type, t.page_name AS page, t.page_id AS pid, t.error, t.finished_at AS at FROM targets t JOIN posts p ON p.id=t.post_id WHERE t.user_id=? AND t.status='failed' AND t.finished_at>? ORDER BY t.finished_at DESC LIMIT 6", [$id, now(-14 * 86400)]);
$waiting = (int)val("SELECT COUNT(*) FROM targets WHERE user_id=? AND status='pending'", [$id]);
$owed = rows("SELECT id,amount FROM orders WHERE user_id=? AND by_admin=1 AND status='waiting' ORDER BY id", [$id]);
page_top('Dashboard', $u, 'dashboard.php');
?>
<div class="hi"><div><h1>Hello <?= e(explode(' ', trim($u['name']))[0]) ?></h1><p>Welcome back!</p></div><?php if ($pages): ?><div class="filters"><select id="dpage" aria-label="Page"><option value="">All Pages</option><?php foreach ($pages as $p): ?><option data-pic="<?= e(url('pagepic.php?id=' . (int)$p['id'])) ?>"><?= e($p['name']) ?></option><?php endforeach ?></select>
<select id="ddays" aria-label="Time"><option value="7">Last 7 days</option><option value="30" selected>Last 30 days</option><option value="90">Last 90 days</option></select></div><?php endif ?></div>
<?php foreach ($owed as $o): ?><p class="notice wait">You have an invoice of <?= money($o['amount']) ?> to pay. <a href="<?= url('pay.php?order=' . (int)$o['id']) ?>">See it and pay</a></p><?php endforeach;
if (!$pages): ?><section class="hello"><div><h2>Welcome, <?= e($u['name']) ?></h2><p>Connect Facebook, and your Pages are ready to post to. It takes about a minute.</p><a class="button big dark" href="<?= url('accounts.php') ?>">Connect Facebook</a></div><?= art() ?></section>
<?php else: ?>
<div id="dash" data-pics="<?= e(json_encode(array_combine(array_column($pages, 'name'), array_map(fn($p) => url('pagepic.php?id=' . (int)$p['id']), $pages)), JSON_UNESCAPED_UNICODE)) ?>" data-sent="<?= e($sentJson) ?>" data-types="<?= e(json_encode(POST_TYPES, JSON_UNESCAPED_UNICODE)) ?>">
<?php $arrow = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 18L18 6M8 6h10v10"/></svg>'; $dial = fn($k) => '<span class="dial"><svg viewBox="0 0 84 84" aria-hidden="true"><circle class="rail" cx="42" cy="42" r="38"/><circle class="arc" cx="42" cy="42" r="38" pathLength="100" stroke-dasharray="0 100"/></svg><span data-k="' . $k . '">0%</span></span>'; ?>
<div class="board"><div>
<div class="keys"><div class="tile"><span class="puck"><?= icon('send') ?></span><span>Posts sent</span><strong data-k="sent">0</strong><small data-k="sentd"></small></div>
<div class="tile"><span class="puck"><?= icon('heart') ?></span><span>Engagement</span><strong data-k="act">0</strong><small data-k="actd"></small></div>
<div class="tile"><span class="puck"><?= icon('calendar') ?></span><span>Scheduled</span><strong><?= number_format($waiting) ?></strong><small><?= $next ? 'Next ' . when($next[0]['at']) : 'Nothing waiting' ?></small></div></div>
<div class="rings"><a class="ring" href="<?= url('posts.php') ?>"><div><h2>Delivered</h2><small>Sent without a problem</small><strong data-k="rated"></strong></div><?= $dial('rate') ?><?= $arrow ?></a>
<a class="ring" href="<?= url('accounts.php') ?>"><div><h2>Active Pages</h2><small>Got a post in this time</small><strong data-k="pgn"></strong></div><?= $dial('pgp') ?><?= $arrow ?></a>
<a class="ring usedtoday" href="<?= url('pricing.php') ?>"><div><h2>Used today</h2><small><?= e($plan['name']) ?> plan</small><strong><?= number_format($used) ?> of <?= number_format((int)$plan['daily_posts']) ?></strong></div><?= str_replace('>0%<', ' data-set="' . min(100, (int)ceil($used * 100 / max(1, (int)$plan['daily_posts']))) . '">0%<', $dial('day')) ?><?= $arrow ?></a></div></div>
<aside class="side"><div><h2>Engagement</h2><ul><?php foreach (['heart' => ['likes', 'Reactions'], 'reply' => ['comments', 'Comments'], 'share' => ['shares', 'Shares'], 'tag' => ['each', 'For each post']] as $ic => [$k, $l]): ?><li><span class="puck"><?= icon($ic) ?></span><span><strong data-k="<?= $k ?>">0</strong><span><?= $l ?></span></span></li><?php endforeach ?></ul></div><div><h2>Posts by weekday</h2><div class="well"><div class="chart" data-chart="week" data-h="190"></div></div></div></aside></div>
<div class="charts">
  <section class="panel wide"><div class="head"><h2>Posts sent</h2><div class="legend"><span class="k sent">Sent</span><span class="k failed">Failed</span></div></div><div class="chart" data-chart="posts" data-h="290"></div></section>
  <section class="panel"><h2>Best time to post</h2><p class="muted">Average engagement for each post, in your local time.</p><div class="chart" data-chart="heat"></div></section>
  <section class="panel wide"><h2>Engagement by day</h2><div class="chart" data-chart="act"></div></section>
  <section class="panel"><h2>By Page</h2><div data-chart="pages"></div></section>
  <section class="panel wide"><h2>Top posts</h2><div data-chart="top"></div></section>
  <section class="panel"><h2>By format</h2><div data-chart="types"></div></section>
</div>
<details class="numbers"><summary>See the numbers as a table</summary><div data-chart="table"></div></details></div>
<div class="grid2"><section class="panel"><div class="head"><h2>Coming up</h2><a href="<?= url('scheduled.php') ?>">Open calendar</a></div><?php if (!$next): ?><p class="muted">Nothing is waiting.</p><?php else: ?><ul class="list tight"><?php foreach ($next as $n): ?><li><?= page_pic($n['pid'] ? (int)$n['pid'] : null, $n['page']) ?><div class="grow"><strong class="clip"><?= e($n['text'] ?: POST_TYPES[$n['type']]) ?></strong><small><?= when($n['at']) ?>, <?= $n['n'] > 1 ? plural((int)$n['n'], 'Page') : e($n['page']) ?></small></div></li><?php endforeach ?></ul><?php endif ?></section>
<section class="panel"><div class="head"><h2>Needs attention</h2><?php if ($bad): ?><a href="<?= url('posts.php?show=failed') ?>">See all</a><?php endif ?></div><?php if (!$bad): ?><p class="muted">All good. Nothing failed in the last two weeks.</p><?php else: ?><ul class="list tight"><?php foreach ($bad as $b): ?><li><?= page_pic($b['pid'] ? (int)$b['pid'] : null, $b['page']) ?><div class="grow"><strong><?= e($b['page']) ?></strong><small class="err"><?= e($b['error']) ?></small><small><?= when($b['at']) ?></small></div></li><?php endforeach ?></ul><?php endif ?></section></div>
<?php endif;
page_bottom();
