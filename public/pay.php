<?php
require __DIR__ . '/../app/bootstrap.php';
$u = require_user();
$o = row('SELECT o.*, p.name AS plan FROM orders o JOIN plans p ON p.id=o.plan_id WHERE o.id=? AND o.user_id=?', [(int)query('order'), $u['id']]);
if (!$o) redirect('pricing.php');
$methods = payment_methods();
$error = on_post(function () use ($u, $o) {
    if (input('do') === 'paid' && cfg('manual_on')) {
        $ref = mb_substr(input('reference'), 0, 100);
        if ($ref === '') throw new UserError('Enter the payment reference or transaction number.');
        if (in_array(input('bank'), array_column(json_decode((string)cfg('banks'), true) ?: [], 'bank'), true)) $ref = mb_substr(input('bank') . ', ' . $ref, 0, 120);
        q("UPDATE orders SET reference=?, status='review', method='manual' WHERE id=? AND status='waiting'", [$ref, $o['id']]);
        flash('Thanks. Your plan starts as soon as we confirm the payment.');
    } elseif (input('do') === 'drop') {
        q("UPDATE orders SET status='rejected', decided_at=? WHERE id=? AND status='waiting' AND by_admin=0", [now(), $o['id']]);
        redirect('pricing.php');
    }
    redirect("pay.php?order={$o['id']}");
});
if (query('back') && $o['status'] === 'waiting') {   // just returned from PayWay
    foreach (rows("SELECT * FROM payments WHERE order_id=? AND status='pending' ORDER BY id DESC LIMIT 3", [$o['id']]) as $y) if (check_payment($y)) redirect("pay.php?order={$o['id']}");
}
$with = isset($methods[query('with')]) ? query('with') : (string)array_key_first($methods);
page_top('Payment', $u, 'billing.php');
?>
<h1><?= $o['status'] === 'approved' ? 'Payment complete' : 'Pay for ' . e($o['plan']) ?></h1>
<?php notice($error); if ($o['status'] === 'approved'): ?>
<section class="panel closed"><span class="badge good">Paid</span><h2><?= e($o['plan']) ?> is active, <?= $u['plan_until'] >= FOREVER ? 'no end date' : 'until ' . when($u['plan_until']) ?></h2><p>Order <?= (int)$o['id'] ?>, <?= money($o['amount']) ?></p><a class="button primary" href="<?= url('post.php') ?>">Create a post</a> <a class="button" href="<?= url('billing.php') ?>">All invoices</a></section>
<h2>Your invoice</h2><?php invoice_view($o); page_bottom(); exit;
elseif ($o['status'] === 'rejected'): ?><section class="panel closed"><h2>This order was closed</h2><a class="button primary" href="<?= url('pricing.php') ?>">Choose a plan</a></section><?php page_bottom(); exit;
elseif ($o['status'] === 'review'): ?><section class="panel closed"><span class="badge">Being checked</span><h2>We’re checking your payment</h2><p>Reference: <?= e($o['reference']) ?>. Your plan starts when it’s confirmed.</p></section><?php page_bottom(); exit; endif ?>
<div class="checkout fit"><section class="panel">
<?php if (!$methods): ?><p>Payments aren’t set up yet.<?= cfg('support_email') ? ' Contact ' . e(cfg('support_email')) . '.' : '' ?></p>
<?php else: $info = ['khqr' => 'Scan with any bank app. Starts by itself.', 'payway' => 'Card, ABA Pay or KHQR. Starts by itself.', 'manual' => 'Send it yourself. We check it by hand.']; ?>
<div class="payhead"><h2>How do you want to pay?</h2><strong class="paytotal"><span>Total</span> <?= money($o['amount']) ?></strong></div><nav class="methods" aria-label="Payment method"><?php foreach ($methods as $k => $l): ?><a class="method m-<?= $k ?>" href="<?= url("pay.php?order={$o['id']}&with=$k") ?>"<?= $k === $with ? ' aria-current="page"' : '' ?>><span class="logo"><?= ['khqr' => 'KHQR', 'payway' => 'ABA', 'manual' => icon('bank')][$k] ?></span><span><strong><?= e($l) ?></strong><small><?= $info[$k] ?></small></span></a><?php endforeach ?></nav><?php
if ($with === 'khqr'): $y = khqr_payment($o); ?>
<div class="center payrow" id="paywait" data-order="<?= (int)$o['id'] ?>" data-ends="<?= e(str_replace(' ', 'T', $y['expires_at'])) ?>Z">
<div class="qr"><header>KHQR</header><div><?= e(cfg('khqr_name')) ?><strong><?= $y['currency'] === 'KHR' ? number_format((float)$y['amount']) . ' KHR' : '$' . number_format((float)$y['amount'], 2) ?></strong></div><canvas data-qr="<?= e($y['data']) ?>" width="4" height="4" role="img" aria-label="KHQR code"></canvas></div>
<div class="paywords"><h2>Scan with any bank app</h2><p id="payclock" class="muted"></p><p>Keep this page open. It changes by itself when the payment arrives.</p><p class="notice bad" id="payended" hidden>This code has ended. <a href="">Show a new one</a></p></div></div>
<?php elseif ($with === 'payway'): $f = payway_fields($o, $u); ?>
<h2>Pay with ABA PayWay</h2><p>You go to PayWay’s secure page to pay by card, ABA Pay or KHQR, then come back here.<?= cfg('payway_mode') === 'live' ? '' : ' <strong>PayWay is in sandbox mode, so no real money moves.</strong>' ?></p>
<form method="post" action="<?= e(payway_url('purchase')) ?>" enctype="multipart/form-data"><?php foreach ($f as $k => $v): ?><input type="hidden" name="<?= e($k) ?>" value="<?= e($v) ?>"><?php endforeach ?><button class="primary big paywaybtn"><span class="pwmark" aria-hidden="true"><b>ABA</b> PAY<i>WAY</i></span>Pay <?= money($o['amount']) ?></button></form>
<div id="paywait" data-order="<?= (int)$o['id'] ?>"></div>
<?php else: $qr = cfg('payment_qr_url'); $banks = json_decode((string)cfg('banks'), true) ?: []; ?>
<?php if ($banks): ?><h2>1. Tap your bank</h2><div class="banks" role="radiogroup" aria-label="Bank"><?php foreach ($banks as $i => $b): ?><label class="bank"><input type="radio" name="bank" form="paidform" value="<?= e($b['bank']) ?>"<?= $i ? '' : ' checked' ?>><span><span class="face c<?= $i % 5 ?>"><?= e(mb_strtoupper(mb_substr($b['bank'], 0, 3))) ?></span><strong><?= e($b['bank']) ?></strong></span></label><?php endforeach ?></div>
<h2>2. Send the money</h2><?php foreach ($banks as $i => $b): ?><div class="bankinfo" data-bank="<?= $i ?>"<?= $i ? ' hidden' : '' ?>><dl><?php foreach (['Account number' => $b['number'], 'Account name' => $b['holder'], 'Amount' => number_format((float)$o['amount'], 2, '.', ''), 'Payment note' => 'Order ' . (int)$o['id']] as $l => $v): if ($v === '') continue; ?><div><dt><?= $l ?></dt><dd><?= $l === 'Amount' ? '$' : '' ?><?= e($v) ?></dd><button type="button" data-copytext="<?= e($v) ?>" aria-label="Copy <?= strtolower($l) ?>">Copy</button></div><?php endforeach ?></dl><?php if ($b['qr'] !== ''): ?><img src="<?= e($b['qr']) ?>" alt="QR code for <?= e($b['bank']) ?>" width="200"><?php endif ?></div><?php endforeach ?>
<?php if (cfg('payment_instructions') !== ''): ?><p><?= nl2br(e(cfg('payment_instructions'))) ?></p><?php endif ?><h2>3. Tell us you paid</h2>
<?php else: ?><h2>Pay by bank transfer</h2><p>Send <?= money($o['amount']) ?> and put order number <strong><?= (int)$o['id'] ?></strong> in the payment note.</p>
<p><?= cfg('payment_instructions') !== '' ? nl2br(e(cfg('payment_instructions'))) : 'Contact ' . e(cfg('support_email')) . ' for payment details.' ?></p><?php endif; if ($qr): ?><p><img src="<?= e($qr) ?>" alt="Payment QR code" width="240"></p><?php endif ?>
<form method="post" class="stack" id="paidform"><?= csrf_field() ?><label>Payment reference<input name="reference" required maxlength="100" placeholder="Transaction number from your bank app"></label><button class="primary" name="do" value="paid">I’ve paid</button></form>
<?php endif; endif ?></section>
<section class="panel"><h2>Order <?= (int)$o['id'] ?></h2><div class="sum"><span><?= e($o['plan']) ?>, <?= plural((int)$o['months'], 'month') ?></span><span><?= money($o['full_amount']) ?></span></div><?php if ($o['why'] !== ''): ?><div class="sum"><span><?= e($o['why']) ?></span><span>-<?= money($o['full_amount'] - $o['amount']) ?></span></div><?php endif ?><div class="sum total"><span>Total</span><span><?= money($o['amount']) ?></span></div>
<?php if ($o['note'] !== ''): ?><p><?= e($o['note']) ?></p><?php endif; if ($o['by_admin']): ?><a href="<?= url('invoice.php?order=' . (int)$o['id']) ?>">Open the invoice</a><?php else: ?><form method="post"><?= csrf_field() ?><button class="linklike" name="do" value="drop">Cancel this order</button></form><?php endif ?></section></div>
<?php page_bottom();
