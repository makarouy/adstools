<?php
require __DIR__ . '/../app/bootstrap.php';
$u = require_user();
$o = row('SELECT * FROM orders WHERE id=?', [(int)query('order')]);
if (!$o || ((int)$o['user_id'] !== (int)$u['id'] && !can($u, 'payments')) || !has_invoice($o)) redirect('billing.php');
$mine = (int)$o['user_id'] === (int)$u['id'];
page_top('Invoice', $u, $mine ? 'billing.php' : 'admin.php');
?>
<p><a href="<?= $mine ? url('billing.php') : url('admin.php?s=orders') ?>"><?= $mine ? 'Back to billing' : 'Back to payments' ?></a></p><h1 class="quiet">Invoice</h1>
<div class="checkout"><?php invoice_view($o) ?>
<section class="panel"><h2>Payment log</h2><ol class="steps"><?php foreach (array_reverse(payment_log(null, 60, (int)$o['id'])) as $l): ?><li class="<?= $l['kind'] ?>"><strong><?= e($l['what']) ?></strong><small><?= when($l['at']) ?><?= $l['by'] !== '' ? ', ' . e($l['by']) : '' ?></small><?php if ($l['ref'] !== ''): ?><small><?= e($l['ref']) ?></small><?php endif ?></li><?php endforeach ?></ol>
<?php if ($mine && $o['status'] === 'waiting'): ?><a class="button primary big" href="<?= url('pay.php?order=' . (int)$o['id']) ?>">Pay <?= money($o['amount']) ?></a><?php endif ?></section></div>
<?php page_bottom();
