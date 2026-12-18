<?php
require __DIR__ . '/../app/bootstrap.php';
$u = require_user();
$error = on_post(function () use ($u) {
    $a = row('SELECT * FROM fb_accounts WHERE id=? AND user_id=?', [(int)input('id'), $u['id']]);
    if (!$a) return;
    if (input('do') === 'ads') {
        $list = json_decode($a['ad_accounts'] ?? '', true) ?: [];
        q('UPDATE fb_accounts SET ad_account=? WHERE id=?', [isset($list[input('ad')]) ? input('ad') : null, $a['id']]);
        flash('Ad account saved.');
        redirect('accounts.php');
    }
    db()->beginTransaction();
    foreach (rows('SELECT id FROM fb_pages WHERE account_id=?', [$a['id']]) as $p) remove_page((int)$p['id']);
    q('DELETE FROM fb_accounts WHERE id=?', [$a['id']]);
    db()->commit();
    flash($a['name'] . ' was disconnected.');
    redirect('accounts.php');
});
$plan = plan_of($u);
$accounts = rows('SELECT * FROM fb_accounts WHERE user_id=? ORDER BY name', [$u['id']]);
$ready = cfg('fb_app_id') && cfg('fb_app_secret');
page_top('Facebook accounts', $u, 'accounts.php');
?>
<div class="head"><div><h1>Facebook accounts</h1><p class="muted">Connect an account, and its Pages are ready to post to.</p></div>
<?php if ($ready): ?><form method="post" action="<?= url('fb_connect.php') ?>"><?= csrf_field() ?><button class="primary">Connect Facebook</button></form><?php endif ?></div>
<?php notice($error);
if (!$ready) notice('Facebook isn’t set up yet. The site owner needs to add the Facebook app on the Admin page first.');
$allPages = (int)val('SELECT COUNT(*) FROM fb_pages WHERE user_id=?', [$u['id']]);
$counts = array_column(rows("SELECT t.page_id, COUNT(*) AS n FROM targets t JOIN posts p ON p.id=t.post_id WHERE p.user_id=? AND t.status='published' AND t.finished_at>? GROUP BY t.page_id", [$u['id'], now(-30 * 86400)]), 'n', 'page_id');
$initials = fn($s) => mb_strtoupper(implode('', array_map(fn($w) => mb_substr($w, 0, 1), array_slice(preg_split('/\s+/u', trim($s)), 0, 2))));
if (!$accounts): ?>
<section class="panel closed"><h2>No accounts yet</h2><p>When you connect, Facebook asks which Pages <?= e(cfg('site_name')) ?> may use. You log in on Facebook, so <?= e(cfg('site_name')) ?> never sees your password.</p></section>
<?php else: ?>
<div class="tiles"><div class="tile"><span>Accounts</span><strong><?= count($accounts) ?> <i>of <?= number_format((int)$plan['max_accounts']) ?></i></strong><progress max="<?= max(1, (int)$plan['max_accounts']) ?>" value="<?= count($accounts) ?>" aria-label="Accounts used"></progress></div><div class="tile"><span>Pages</span><strong><?= number_format($allPages) ?></strong><small>Ready to post to</small></div><div class="tile"><span>Posts sent</span><strong><?= number_format(array_sum($counts)) ?></strong><small>Last 30 days</small></div></div>
<?php endif;
foreach ($accounts as $a):
    $pages = rows('SELECT * FROM fb_pages WHERE account_id=? ORDER BY name', [$a['id']]);
    $ended = $a['token_expires'] && $a['token_expires'] < now();
    $soon = !$ended && $a['token_expires'] && $a['token_expires'] < now(7 * 86400); ?>
<section class="panel fbcard">
  <header><span class="face"><?= e($initials($a['name'])) ?></span><div class="grow"><h2><?= e($a['name']) ?></h2><small><?= plural(count($pages), 'Page') ?>, updated <?= when($a['updated_at']) ?></small></div>
  <span class="state <?= $ended ? 'failed' : ($soon ? 'pending' : 'published') ?>"><?= $ended ? 'Ended' : ($soon ? 'Ends ' . when($a['token_expires']) : 'Connected') ?></span>
  <?php if ($ready): ?><form method="post" action="<?= url('fb_connect.php') ?>"><?= csrf_field() ?><button class="<?= $ended || $soon ? 'primary' : '' ?>">Refresh Pages</button></form><?php endif ?>
  <form method="post" data-confirm="Disconnect <?= e($a['name']) ?>? Posts waiting for its Pages will be cancelled."><?= csrf_field() ?><input type="hidden" name="id" value="<?= (int)$a['id'] ?>"><button class="danger">Disconnect</button></form></header>
  <?php if ($ended) notice('This connection has ended. Connect this account again to keep posting.'); ?>
  <?php if ($pages): ?><?php if (count($pages) > 9): ?><input type="search" data-filter placeholder="Find a Page" aria-label="Find a Page"><?php endif ?><ul class="pagegrid"><?php foreach ($pages as $p): ?><li><?= page_pic((int)$p['id'], $p['name'], 'pagepic big') ?><div class="grow"><strong><?= e($p['name']) ?></strong><small><?= plural((int)($counts[$p['id']] ?? 0), 'post') ?> in 30 days</small></div><a href="https://www.facebook.com/<?= e($p['fb_page_id']) ?>" target="_blank" rel="noopener" aria-label="Open <?= e($p['name']) ?> on Facebook">Open</a></li><?php endforeach ?></ul>
  <?php else: ?><p>No Pages found. Connect again and allow the Pages you want to use.</p><?php endif ?>
  <?php if (cfg('fb_ads')): $ads = json_decode($a['ad_accounts'] ?? '', true) ?: []; ?><footer>
  <?php if ($ads): ?><div class="grow"><strong>Ad account</strong><small>Builds cards and button posts. It never starts an ad or spends money.</small></div><form method="post" class="pick"><?= csrf_field() ?><input type="hidden" name="id" value="<?= (int)$a['id'] ?>"><select name="ad" aria-label="Ad account"><?php foreach ($ads as $k => $n): ?><option value="<?= e($k) ?>"<?= $k === $a['ad_account'] ? ' selected' : '' ?>><?= e($n) ?></option><?php endforeach ?><option value=""<?= $a['ad_account'] ? '' : ' selected' ?>>None</option></select><button name="do" value="ads">Save</button></form>
  <?php else: ?><p class="muted">No ad account found. Video cards and video button posts need one.</p><?php endif ?></footer><?php endif ?>
</section>
<?php endforeach; page_bottom();
