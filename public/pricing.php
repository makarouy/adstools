<?php
require __DIR__ . '/../app/bootstrap.php';
$u = require_user();
$error = on_post(function () use ($u) {
    $id = create_order($u, (int)input('plan'), (int)input('months'), input('code'));
    redirect("pay.php?order=$id");
});
$mine = plan_of($u);
$plans = rows('SELECT * FROM plans WHERE active=1 ORDER BY sort');
$own = $u['discount'] && (!$u['discount_until'] || $u['discount_until'] > now()) ? (int)$u['discount'] : 0;
$open = row("SELECT o.*, p.name FROM orders o JOIN plans p ON p.id=o.plan_id WHERE o.user_id=? AND o.status IN ('waiting','review') AND o.created_at>? ORDER BY o.id DESC LIMIT 1", [$u['id'], now(-7 * 86400)]);
page_top('Plans', $u, 'billing.php');
?>
<div class="head"><h1>Choose your plan</h1><a href="<?= url('billing.php') ?>">Billing and invoices</a></div>
<?php notice($error);
if ($own) notice("You have a personal discount of $own%" . ($u['discount_until'] ? ' until ' . substr($u['discount_until'], 0, 10) : '') . '. It’s already taken off below.', 'ok');
if ($open): ?><section class="panel head"><div><h2><?= $open['status'] === 'review' ? 'Payment being checked' : 'Unfinished order' ?></h2><p><?= e($open['name']) ?>, <?= plural((int)$open['months'], 'month') ?>, <?= money($open['amount']) ?></p></div><a class="button" href="<?= url('pay.php?order=' . (int)$open['id']) ?>"><?= $open['status'] === 'review' ? 'See order' : 'Continue to payment' ?></a></section><?php endif ?>
<?php $mine = plan_of($u); if ((int)$mine['id'] !== 1 && $u['plan_until'] < FOREVER):
    $alts = array_filter(array_map(fn($p) => ($c = carry_days($u, (int)$p['id']))['days'] ? $p['name'] . ': ' . plural($c['days'], 'day') : null, array_filter($plans, fn($p) => (float)$p['price'] > 0 && (int)$p['id'] !== (int)$mine['id']))); ?>
<p class="note"><?= icon('bell') ?><span><span>You have <?= plural(max(0, (int)floor((strtotime($u['plan_until']) - time()) / 86400)), 'day') ?> of <?= e($mine['name']) ?> left.</span> <span>Renewing <?= e($mine['name']) ?> adds the new months after your end date.</span><?php if ($alts): ?> <span>Changing plan starts it today and turns your days left into: <?= e(implode(', ', $alts)) ?>, plus the months you buy.</span><?php endif ?></span></p>
<?php endif ?>
<form method="post" class="buyplan"><?= csrf_field() ?><div class="planhead"><p class="muted">Pick how long, then a plan. Longer is cheaper.</p><label class="code">Discount code<input name="code" maxlength="40" autocomplete="off" placeholder="Optional" value="<?= e(input('code')) ?>"></label></div>
<?php plan_cards($plans, $u) ?></form>
<?php page_bottom();
