<?php
$r = admin_range();
$f = ['a' => $r['pick'] === 'all' ? '' : $r['a'], 'b' => $r['b'], 'q' => query('q'), 'method' => query('method'), 'type' => query('type'), 'order' => (int)query('order') ?: ''];
if ($f['order']) $f['a'] = '';   // one order: show its whole story
$log = payment_log(null, 5000, null, $f);
$per = 100; $n = max(1, (int)query('page')); $pages = max(1, (int)ceil(count($log) / $per));
$keep = ['q' => $f['q'], 'method' => $f['method'], 'type' => $f['type'], 'order' => (string)$f['order']];
$rk = $r['pick'] ? ['r' => $r['pick']] : ['from' => $r['from']->format('Y-m-d'), 'to' => $r['to']->format('Y-m-d')];
$link = fn(array $q) => url('admin.php?' . http_build_query(array_filter(['s' => 'paylog'] + $q + $rk + $keep, fn($v) => $v !== '' && $v !== null)));
/* Totals come straight from the orders, so they match the Overview. */
$w = "o.status='approved' AND o.decided_at>=? AND o.decided_at<?"; $wa = [$r['a'], $r['b']];
if ($f['q'] !== '') { $like = '%' . addcslashes($f['q'], '%_\\') . '%'; $w .= ' AND (u.email LIKE ? OR u.name LIKE ?)'; array_push($wa, $like, $like); }
$got = row("SELECT COALESCE(SUM(o.amount),0) AS usd, SUM(o.amount>0) AS n, SUM(o.why='Gift') AS gifts FROM orders o JOIN users u ON u.id=o.user_id WHERE $w", $wa);
$waiting = (int)val("SELECT COUNT(*) FROM orders WHERE status IN ('waiting','review') AND created_at>=? AND created_at<?", [$r['a'], $r['b']]);
$closed = (int)val("SELECT COUNT(*) FROM orders WHERE status='rejected' AND decided_at>=? AND decided_at<?", [$r['a'], $r['b']]);
$methods = ['' => 'Every method', 'khqr' => 'KHQR', 'payway' => 'ABA PayWay', 'manual' => 'Bank transfer', 'free' => 'Free', 'gift' => 'Gift'];
$types = ['' => 'Everything', 'paid' => 'Money received', 'started' => 'Plan started', 'made' => 'Orders and invoices', 'tried' => 'Checkout opened', 'waiting' => 'Waiting for a check', 'closed' => 'Closed', 'free' => 'Free and gifts'];
$sel = fn(string $name, array $opts, string $v) => '<label>' . ['method' => 'Method', 'type' => 'What happened'][$name] . '<select name="' . $name . '">' . implode('', array_map(fn($k, $l) => '<option value="' . e($k) . '"' . ((string)$k === $v ? ' selected' : '') . '>' . $l . '</option>', array_keys($opts), $opts)) . '</select></label>';
?>
<div class="head"><div><h1>Payment log</h1><p class="muted">Every step of every payment: orders, invoices, KHQR and PayWay checkouts, money received, plans started, gifts and closed orders.</p></div><a class="button" href="<?= $link(['csv' => 1]) ?>">Download CSV</a></div>
<?php notice($error) ?>
<?= range_form($r, 'paylog', ['order' => (string)$f['order']], '<label class="grow">Client, email or reference<input type="search" name="q" value="' . e($f['q']) . '"></label>' . $sel('method', $methods, $f['method']) . $sel('type', $types, $f['type'])) ?>
<?php if ($f['order']): ?><p class="notice ok">Showing order <?= (int)$f['order'] ?> only. <a href="<?= url('admin.php?s=paylog') ?>">Show all</a><?php if ($o = row('SELECT * FROM orders WHERE id=?', [$f['order']])) if (has_invoice($o)): ?> · <a href="<?= url('invoice.php?order=' . (int)$o['id']) ?>">Invoice</a><?php endif ?></p><?php endif ?>
<div class="tiles"><div class="tile"><span>Money received</span><strong><?= money($got['usd']) ?></strong><small><?= plural((int)$got['n'], 'payment') ?></small></div><div class="tile"><span>Gifts given</span><strong><?= number_format((int)$got['gifts']) ?></strong></div><div class="tile"><span>Waiting</span><strong><?= number_format($waiting) ?></strong><small>Not paid or to check</small></div><div class="tile"><span>Closed</span><strong><?= number_format($closed) ?></strong></div></div>
<section class="panel"><p class="muted"><?= plural(count($log), 'event') ?><?= count($log) >= 5000 ? '. Only the newest 5,000 are shown. Pick fewer days to see older ones.' : '' ?></p><?php log_table(array_slice($log, ($n - 1) * $per, $per), true) ?>
<p class="pager"><?php if ($n > 1): ?><a href="<?= e($link(['page' => $n - 1])) ?>">Previous page</a><?php endif; if ($n < $pages): ?><a href="<?= e($link(['page' => $n + 1])) ?>">Next page</a><?php endif ?></p></section>
