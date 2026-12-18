<?php
/* Invoices and the payment log. An invoice keeps its own copy of the words and numbers, so later changes to plans or settings don't alter it. */

const PAID_BY = ['khqr' => 'KHQR', 'payway' => 'ABA PayWay', 'manual' => 'Bank transfer', 'free' => 'Free', '' => ''];

/** Makes the invoice the first time it is needed. */
function invoice_for(array $o): array
{
    if ($i = row('SELECT * FROM invoices WHERE order_id=?', [$o['id']])) return $i;
    $c = row('SELECT name,email,billing FROM users WHERE id=?', [$o['user_id']]);
    $plan = (string)val('SELECT name FROM plans WHERE id=?', [$o['plan_id']]);
    $data = ['seller' => ['name' => cfg('invoice_name') ?: cfg('site_name'), 'about' => cfg('invoice_about')], 'client' => ['name' => $c['name'], 'email' => $c['email'], 'about' => $c['billing']],
        'item' => $plan . ' plan, ' . plural((int)$o['months'], 'month'), 'full' => (float)$o['full_amount'] ?: (float)$o['amount'], 'why' => $o['why'], 'total' => (float)$o['amount'], 'order_note' => $o['note'], 'note' => cfg('invoice_note')];
    q('INSERT IGNORE INTO invoices (order_id,user_id,data,created_at) VALUES (?,?,?,?)', [$o['id'], $o['user_id'], json_encode($data, JSON_UNESCAPED_UNICODE), $o['decided_at'] ?? now()]);
    return row('SELECT * FROM invoices WHERE order_id=?', [$o['id']]);
}
function has_invoice(array $o): bool { return $o['status'] === 'approved' || ($o['by_admin'] && $o['status'] !== 'rejected'); }
function invoice_no(array $i): string { return cfg('invoice_prefix') . substr($i['created_at'], 0, 4) . '-' . str_pad((string)$i['id'], 5, '0', STR_PAD_LEFT); }
/** What the browser draws as the picture. */
function invoice_picture(array $o): array
{
    $i = invoice_for($o);
    $y = row("SELECT * FROM payments WHERE order_id=? AND status='paid' ORDER BY id DESC LIMIT 1", [$o['id']]);
    $iso = fn($t) => $t ? str_replace(' ', 'T', $t) . 'Z' : null;
    return json_decode($i['data'], true) + ['no' => invoice_no($i), 'order' => (int)$o['id'], 'paid' => $o['status'] === 'approved', 'made' => $iso($i['created_at']), 'paid_at' => $o['status'] === 'approved' ? $iso($y['paid_at'] ?? $o['decided_at']) : null,
        'method' => PAID_BY[$o['method']] ?? $o['method'], 'ref' => $y['ref'] ?? $o['reference'], 'riel' => $y && $y['currency'] === 'KHR' ? (float)$y['amount'] : null, 'accent' => cfg('accent'), 'letter' => mb_strtoupper(mb_substr(cfg('site_name'), 0, 1))];
}
function invoice_view(array $o): void
{
    $d = invoice_picture($o); ?>
<section class="invoice" data-invoice="<?= e(json_encode($d, JSON_UNESCAPED_UNICODE)) ?>"><div class="sheetbar"><strong><?= $d['paid'] ? 'Invoice ' : 'Unpaid invoice ' ?><?= e($d['no']) ?></strong><button type="button" class="primary" data-save-as="png">Save as PNG</button><button type="button" class="primary" data-save-as="jpg">Save as JPG</button><button type="button" data-print>Print</button></div>
<div class="paper"><canvas width="1240" height="1754" role="img" aria-label="Invoice <?= e($d['no']) ?>, <?= e($d['item']) ?>, <?= money($d['total']) ?>, <?= $d['paid'] ? 'paid' : 'not paid yet' ?>"></canvas></div></section>
<?php
}

/** Everything that happened with someone's payments, newest first. Built from the records themselves, so it can't drift from them. */
/**
 * Everything that happened to payments, newest first.
 * $f can hold: a, b (UTC limits), q (client email or name), method, order.
 */
function payment_log(?int $userId, int $limit = 200, ?int $orderId = null, array $f = []): array
{
    $at = []; $where = '1=1'; $a = [];
    if ($userId) { $where .= ' AND o.user_id=?'; $a[] = $userId; }
    if ($orderId) { $where .= ' AND o.id=?'; $a[] = $orderId; }
    if (!empty($f['order'])) { $where .= ' AND o.id=?'; $a[] = (int)$f['order']; }
    if (($f['q'] ?? '') !== '') { $like = '%' . addcslashes($f['q'], '%_\\') . '%'; $where .= ' AND (u.email LIKE ? OR u.name LIKE ? OR o.reference LIKE ?)'; array_push($a, $like, $like, $like); }
    $ow = $where; $oa = $a; $yw = $where; $ya = $a;
    if (!empty($f['a'])) {
        $ow .= ' AND ((o.created_at>=? AND o.created_at<?) OR (o.decided_at>=? AND o.decided_at<?))'; array_push($oa, $f['a'], $f['b'], $f['a'], $f['b']);
        $yw .= ' AND ((y.created_at>=? AND y.created_at<?) OR (y.paid_at>=? AND y.paid_at<?))'; array_push($ya, $f['a'], $f['b'], $f['a'], $f['b']);
    }
    $base = "SELECT o.id AS order_id, o.user_id, u.email, pl.name AS plan, o.months";
    $from = 'JOIN users u ON u.id=o.user_id JOIN plans pl ON pl.id=o.plan_id';
    foreach (rows("$base, o.amount, o.by_admin, o.why, o.created_at, o.decided_at, o.status, o.method, o.reference, (SELECT MAX(y.paid_at) FROM payments y WHERE y.order_id=o.id) AS auto FROM orders o $from WHERE $ow ORDER BY o.id DESC LIMIT $limit", $oa) as $o) {
        $gift = $o['why'] === 'Gift';
        $x = ['order' => (int)$o['order_id'], 'uid' => (int)$o['user_id'], 'email' => $o['email'], 'plan' => $o['plan'] . ', ' . plural((int)$o['months'], 'month'), 'amount' => money($o['amount']), 'usd' => (float)$o['amount']];
        if (!$gift) $at[] = $x + ['at' => $o['created_at'], 'what' => $o['by_admin'] ? 'Invoice sent by the site' : 'Order made', 'by' => '', 'ref' => '', 'kind' => '', 'type' => 'made'];
        if ($o['reference'] !== '') $at[] = $x + ['at' => $o['created_at'], 'what' => 'Reference given', 'by' => 'Bank transfer', 'ref' => $o['reference'], 'kind' => 'pending', 'type' => 'waiting'];
        if ($o['status'] === 'approved') $at[] = $x + ['at' => $o['decided_at'] ?: $o['created_at'], 'what' => $gift ? 'Gift from admin, plan started' : ($o['auto'] || $o['method'] === 'free' ? 'Plan started' : 'Approved by the site, plan started'), 'by' => $gift ? 'Gift' : PAID_BY[$o['method']] ?? '', 'ref' => '', 'kind' => 'published', 'type' => $gift || $o['method'] === 'free' ? 'free' : 'started', 'method' => $gift ? 'gift' : $o['method']];
        if ($o['status'] === 'rejected' && $o['decided_at']) $at[] = $x + ['at' => $o['decided_at'], 'what' => 'Order closed without payment', 'by' => '', 'ref' => '', 'kind' => 'failed', 'type' => 'closed'];
    }
    foreach (rows("$base, o.user_id, y.amount, y.currency, y.method, y.ref, y.created_at, y.paid_at FROM payments y JOIN orders o ON o.id=y.order_id $from WHERE $yw ORDER BY y.id DESC LIMIT $limit", $ya) as $y) {
        $x = ['order' => (int)$y['order_id'], 'uid' => (int)$y['user_id'], 'email' => $y['email'], 'plan' => $y['plan'] . ', ' . plural((int)$y['months'], 'month'), 'amount' => $y['currency'] === 'KHR' ? number_format((float)$y['amount']) . ' KHR' : money($y['amount']), 'by' => PAID_BY[$y['method']] ?? '', 'ref' => $y['ref'], 'method' => $y['method']];
        $at[] = $x + ['at' => $y['created_at'], 'what' => $y['method'] === 'khqr' ? 'KHQR code shown' : 'PayWay checkout opened', 'kind' => '', 'type' => 'tried'];
        if ($y['paid_at']) $at[] = $x + ['at' => $y['paid_at'], 'what' => 'Payment received', 'kind' => 'published', 'type' => 'paid'];
    }
    if (!empty($f['a'])) $at = array_filter($at, fn($e) => $e['at'] >= $f['a'] && $e['at'] < $f['b']);
    if (!empty($f['method'])) $at = array_filter($at, fn($e) => ($e['method'] ?? '') === $f['method'] || ($f['method'] === 'manual' && $e['by'] === 'Bank transfer'));
    if (!empty($f['type'])) $at = array_filter($at, fn($e) => $e['type'] === $f['type'] || ($f['type'] === 'paid' && $e['type'] === 'started' && $e['by'] === 'Bank transfer'));
    $rank = ['Order made' => 0, 'Invoice sent by the site' => 0, 'Payment received' => 2];
    usort($at, fn($a, $b) => [$b['at'], $b['order'], $rank[$b['what']] ?? (str_contains($b['what'], 'started') ? 3 : 1)] <=> [$a['at'], $a['order'], $rank[$a['what']] ?? (str_contains($a['what'], 'started') ? 3 : 1)]);
    return array_slice(array_values($at), 0, $limit);
}
function log_table(array $log, bool $who = false): void
{
    if (!$log) { echo '<p class="muted">Nothing yet.</p>'; return; }
    echo '<table class="table"><thead><tr><th>When</th><th>What happened</th>', $who ? '<th>Client</th>' : '', '<th>Order</th><th>Method</th><th class="num">Amount</th></tr></thead><tbody>';
    foreach ($log as $l) echo '<tr><td>', when($l['at']), '</td><td><span class="state ', $l['kind'], '">', e($l['what']), '</span>', $l['ref'] !== '' ? '<small>' . e($l['ref']) . '</small>' : '', '</td>', $who ? '<td><a href="' . url('admin.php?s=users&id=' . (int)($l['uid'] ?? 0)) . '">' . e($l['email']) . '</a></td>' : '', '<td>', $who ? '<a href="' . url('admin.php?s=paylog&order=' . $l['order']) . '">' . $l['order'] . '</a>' : $l['order'], '<small>', e($l['plan']), '</small></td><td>', e($l['by']), '</td><td class="num">', e($l['amount']), '</td></tr>';
    echo '</tbody></table>';
}
/** Sends the log as a spreadsheet file. Cells that a spreadsheet could run as a formula are made plain text. */
function log_csv(array $log, string $file): never
{
    header('Content-Type: text/csv; charset=utf-8');
    header('Content-Disposition: attachment; filename="' . $file . '"');
    $f = fopen('php://output', 'w');
    fwrite($f, "\xEF\xBB\xBF");
    $put = fn(array $r) => fputcsv($f, array_map(fn($v) => preg_match('/^[=+\-@\t\r]/', (string)$v) ? "'$v" : $v, $r), ',', '"', '');
    $put(['Time (UTC)', 'What happened', 'Client', 'Order', 'Plan', 'Method', 'Amount', 'Reference']);
    foreach ($log as $l) $put([$l['at'], $l['what'], $l['email'], $l['order'], $l['plan'], $l['by'], $l['amount'], $l['ref']]);
    exit;
}
