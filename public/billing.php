<?php
require __DIR__ . '/../app/bootstrap.php';
$u = require_user();
$id = (int)$u['id'];
if (query('csv')) log_csv(payment_log($id, 5000), 'payments.csv');
$error = on_post(function () use ($id) {
    q('UPDATE users SET billing=? WHERE id=?', [mb_substr(input('billing'), 0, 300), $id]);
    flash('Saved. New invoices will show it.');
    redirect('billing.php');
});
$orders = rows("SELECT o.*, p.name AS plan FROM orders o JOIN plans p ON p.id=o.plan_id WHERE o.user_id=? AND (o.status IN ('approved','review') OR (o.by_admin=1 AND o.status='waiting')) ORDER BY o.status='waiting' DESC, o.id DESC LIMIT 100", [$id]);
$plan = plan_of($u);
$spent = (float)val("SELECT COALESCE(SUM(amount),0) FROM orders WHERE user_id=? AND status='approved'", [$id]);
page_top('Billing', $u, 'billing.php');
?>
<div class="head"><h1>Billing</h1><a class="button primary" href="<?= url('pricing.php') ?>">Plans and prices</a></div>
<?php notice($error) ?>
<div class="tiles"><div class="tile"><span>Your plan</span><strong><?= e($plan['name']) ?></strong><small><?= (int)$plan['id'] !== 1 ? ($u['plan_until'] >= FOREVER ? 'No end date' : 'Until ' . when($u['plan_until'])) : 'Free' ?></small></div><div class="tile"><span>Paid so far</span><strong><?= money($spent) ?></strong><small><?= plural(count(array_filter($orders, fn($o) => $o['status'] === 'approved')), 'payment') ?></small></div><div class="tile"><span>To pay</span><strong><?= money(array_sum(array_map(fn($o) => $o['status'] === 'waiting' ? (float)$o['amount'] : 0, $orders))) ?></strong><small><?= plural(count(array_filter($orders, fn($o) => $o['status'] === 'waiting')), 'open invoice') ?></small></div></div>
<section class="panel"><h2>Invoices</h2><?php if (!$orders): ?><p class="muted">Your invoices show up here after you pay for a plan.</p><?php else: ?><table class="table"><thead><tr><th>Invoice</th><th>Plan</th><th>Date</th><th>Status</th><th class="num">Amount</th><th></th></tr></thead><tbody>
<?php foreach ($orders as $o): $has = has_invoice($o); ?><tr><td><?= $has ? e(invoice_no(invoice_for($o))) : 'Order ' . (int)$o['id'] ?></td><td><?= e($o['plan']) ?>, <?= plural((int)$o['months'], 'month') ?></td><td><?= when($o['decided_at'] ?? $o['created_at']) ?></td><td><span class="state <?= ['approved' => 'published', 'review' => 'pending', 'waiting' => 'failed'][$o['status']] ?>"><?= ['approved' => 'Paid', 'review' => 'Being checked', 'waiting' => 'Not paid'][$o['status']] ?></span></td><td class="num"><?= money($o['amount']) ?></td><td class="num"><?php if ($o['status'] === 'waiting'): ?><a class="button primary" href="<?= url('pay.php?order=' . (int)$o['id']) ?>">Pay</a> <?php endif; if ($has): ?><a class="button" href="<?= url('invoice.php?order=' . (int)$o['id']) ?>">Open invoice</a><?php endif ?></td></tr><?php endforeach ?></tbody></table><?php endif ?></section>
<section class="panel"><div class="head"><h2>Payment log</h2><a href="<?= url('billing.php?csv=1') ?>">Download as CSV</a></div><?php log_table(payment_log($id, 60)) ?></section>
<section class="panel"><h2>Details on your invoices</h2><form method="post" class="stack"><?= csrf_field() ?><label>Company, address, phone or tax number<textarea name="billing" rows="3" maxlength="300"><?= e($u['billing']) ?></textarea></label><button>Save details</button></form></section>
<?php page_bottom();
