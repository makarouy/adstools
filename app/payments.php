<?php
/* Prices, discounts and orders, and payments through ABA PayWay and KHQR (Bakong). */

/** Works out what a person pays. The longer-term discount comes first, then the better of their own discount and the coupon. */
function price_for(array $u, array $plan, int $months, ?array $coupon = null): array
{
    $full = round((float)$plan['price'] * $months, 2);
    $term = $months > 1 ? (int)(cfg("disc_$months") ?? 0) : 0;
    $own = ($u['discount'] && (!$u['discount_until'] || $u['discount_until'] > now())) ? (int)$u['discount'] : 0;
    $code = $coupon ? (int)$coupon['percent'] : 0;
    $best = max($own, $code);
    $pay = round($full * (100 - $term) / 100 * (100 - $best) / 100, 2);
    $why = array_filter([$term ? "$term% off for " . plural($months, 'month') : '', $best ? "$best% " . ($code > $own ? "with code {$coupon['code']}" : 'personal discount') : '']);
    return ['full' => $full, 'pay' => $pay, 'why' => implode(', ', $why), 'coupon' => $best && $code > $own ? (int)$coupon['id'] : null];
}
function find_coupon(array $u, string $code, int $planId): ?array
{
    if ($code === '') return null;
    $c = row('SELECT * FROM coupons WHERE code=?', [strtoupper($code)]);
    if (!$c || !$c['active'] || ($c['expires_at'] && $c['expires_at'] < now())) throw new UserError('That code isn’t valid or has ended.');
    if ($c['plan_id'] && (int)$c['plan_id'] !== $planId) throw new UserError('That code is for another plan.');
    if ($c['max_uses'] && (int)val("SELECT COUNT(*) FROM orders WHERE coupon_id=? AND status='approved'", [$c['id']]) >= $c['max_uses']) throw new UserError('That code has been used up.');
    if (val("SELECT 1 FROM orders WHERE coupon_id=? AND user_id=? AND status='approved'", [$c['id'], $u['id']])) throw new UserError('You already used that code.');
    return $c;
}
function create_order(array $u, int $planId, int $months, string $code): int
{
    $p = row('SELECT * FROM plans WHERE id=? AND active=1 AND price>0', [$planId]);
    if (!$p || !in_array($months, [1, 3, 6, 12], true)) throw new UserError('Choose a plan and a number of months.');
    $price = price_for($u, $p, $months, find_coupon($u, $code, $planId));
    q("UPDATE orders SET status='rejected', decided_at=? WHERE user_id=? AND status='waiting' AND by_admin=0 AND NOT EXISTS (SELECT 1 FROM payments y WHERE y.order_id=orders.id AND y.status='pending' AND y.created_at>?)", [now(), $u['id'], now(-3600)]);
    q('INSERT INTO orders (user_id,plan_id,months,full_amount,amount,why,coupon_id,created_at) VALUES (?,?,?,?,?,?,?,?)', [$u['id'], $p['id'], $months, $price['full'], $price['pay'], $price['why'], $price['coupon'], now()]);
    $id = (int)db()->lastInsertId();
    if ($price['pay'] <= 0) fulfil_order($id, 'free');
    return $id;
}
/** Starts or extends the plan. Safe to call twice: only the first call counts. */
function fulfil_order(int $id, string $method): bool
{
    $own = !db()->inTransaction();
    if ($own) db()->beginTransaction();
    $o = row('SELECT * FROM orders WHERE id=? FOR UPDATE', [$id]);
    $go = $o && $o['status'] !== 'approved';
    if ($go) {
        q("UPDATE orders SET status='approved', method=?, decided_at=? WHERE id=?", [$method, now(), $id]);
        $c = row('SELECT * FROM users WHERE id=? FOR UPDATE', [$o['user_id']]);
        // Same plan: add to the time left. Another plan: starts today, and the days left are carried over by price.
        $carry = carry_days($c, (int)$o['plan_id']);
        $from = ((int)$c['plan_id'] === (int)$o['plan_id'] && $c['plan_until'] > now()) ? $c['plan_until'] : gmdate('Y-m-d H:i:s', time() + $carry['days'] * 86400);
        if ($from < FOREVER) q('UPDATE users SET plan_id=?, plan_until=DATE_ADD(?, INTERVAL ? MONTH) WHERE id=?', [$o['plan_id'], $from, $o['months'], $c['id']]);
        if ($carry['days']) q('UPDATE orders SET note=TRIM(CONCAT(note, ?)) WHERE id=?', [' Includes ' . plural($carry['days'], 'day') . " carried over from {$carry['from']}.", $id]);
    }
    if ($go) invoice_for(row('SELECT * FROM orders WHERE id=?', [$id]));
    if ($own) db()->commit();
    return (bool)$go;
}
/**
 * When someone changes to another plan, the days they have left are not lost.
 * Their value is turned into days on the new plan: days left x old price / new price.
 * Upgrading gives fewer, better days; downgrading gives more days.
 */
function carry_days(array $u, int $newPlan): array
{
    $none = ['days' => 0, 'left' => 0, 'from' => ''];
    if ((int)$u['plan_id'] === 1 || (int)$u['plan_id'] === $newPlan || !$u['plan_until'] || $u['plan_until'] <= now() || $u['plan_until'] >= FOREVER) return $none;
    $old = row('SELECT * FROM plans WHERE id=?', [$u['plan_id']]);
    $new = row('SELECT * FROM plans WHERE id=?', [$newPlan]);
    if (!$old || !$new || (float)$new['price'] <= 0) return $none;
    $left = max(0, (strtotime($u['plan_until']) - time()) / 86400);
    return ['days' => (int)floor($left * (float)$old['price'] / (float)$new['price']), 'left' => (int)floor($left), 'from' => $old['name']];
}
function payment_methods(): array
{
    return array_filter([
        'khqr' => cfg('khqr_on') && cfg('khqr_account') !== '' && cfg('khqr_name') !== '' && cfg('bakong_token') !== '' ? 'KHQR' : null,
        'payway' => cfg('payway_on') && cfg('payway_merchant') !== '' && cfg('payway_key') !== '' ? 'ABA PayWay' : null,
        'manual' => cfg('manual_on') ? 'Bank transfer' : null,
    ]);
}

function json_post(string $url, array $body, array $headers = []): array
{
    $ch = curl_init($url);
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_POST => true, CURLOPT_POSTFIELDS => json_encode($body), CURLOPT_CONNECTTIMEOUT => 10, CURLOPT_IPRESOLVE => CURL_IPRESOLVE_V4, CURLOPT_TIMEOUT => 25,
        CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'Accept: application/json', ...$headers]]);
    $r = curl_exec($ch);
    $code = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    if ($r === false) error_log('Payment check: ' . curl_error($ch));
    curl_close($ch);
    return ['http' => $code] + (is_array($j = json_decode((string)$r, true)) ? $j : []);
}

/* ---- ABA PayWay ---- */
function payway_url(string $path): string
{
    $base = $GLOBALS['config']['payway_test_url'] ?? (cfg('payway_mode') === 'live' ? 'https://checkout.payway.com.kh' : 'https://checkout-sandbox.payway.com.kh');
    return "$base/api/payment-gateway/v1/payments/$path";
}
function payway_hash(string $text): string { return base64_encode(hash_hmac('sha512', $text, cfg('payway_key'), true)); }
/** The signed fields the browser sends to PayWay's own checkout page. Each try gets a new transaction number. */
function payway_fields(array $order, array $u): array
{
    $tran = 'A' . $order['id'] . 'T' . strtoupper(bin2hex(random_bytes(3)));
    q("INSERT INTO payments (order_id,method,ref,amount,currency,expires_at,created_at) VALUES (?,'payway',?,?,'USD',?,?)", [$order['id'], $tran, $order['amount'], now(1800), now()]);
    $name = explode(' ', trim(preg_replace('/[^\p{L}\p{M} ]/u', '', $u['name'])) ?: 'Customer', 2);
    $f = ['req_time' => gmdate('YmdHis'), 'merchant_id' => cfg('payway_merchant'), 'tran_id' => $tran, 'amount' => number_format((float)$order['amount'], 2, '.', ''),
        'items' => base64_encode(json_encode([['name' => 'Plan ' . $order['plan'], 'quantity' => 1, 'price' => (float)$order['amount']]])), 'firstname' => mb_substr($name[0], 0, 20), 'lastname' => mb_substr($name[1] ?? $name[0], 0, 20), 'email' => $u['email'],
        'type' => 'purchase', 'return_url' => base64_encode(url('payway.php')), 'cancel_url' => url("pay.php?order={$order['id']}"), 'continue_success_url' => url("pay.php?order={$order['id']}&back=1"), 'currency' => 'USD', 'lifetime' => '30'];
    // The order of these values is fixed by PayWay. Fields that aren't sent count as empty.
    $order = ['req_time', 'merchant_id', 'tran_id', 'amount', 'items', 'shipping', 'firstname', 'lastname', 'email', 'phone', 'type', 'payment_option', 'return_url', 'cancel_url', 'continue_success_url',
        'return_deeplink', 'currency', 'custom_fields', 'return_params', 'payout', 'lifetime', 'additional_params', 'google_pay_token', 'skip_success_page'];
    $f['hash'] = payway_hash(implode('', array_map(fn($k) => $f[$k] ?? '', $order)));
    return $f + ['view_type' => 'hosted_view'];
}
function payway_paid(array $y): ?string
{
    $t = gmdate('YmdHis');
    $m = cfg('payway_merchant');
    $r = json_post(payway_url('check-transaction-2'), ['req_time' => $t, 'merchant_id' => $m, 'tran_id' => $y['ref'], 'hash' => payway_hash($t . $m . $y['ref'])]);
    $d = $r['data'] ?? [];
    if (($d['payment_status'] ?? '') !== 'APPROVED') return null;
    $amount = $d['original_amount'] ?? $d['total_amount'] ?? $d['payment_amount'] ?? null;
    $cur = $d['payment_currency'] ?? $d['original_currency'] ?? 'USD';
    if ($amount === null || abs((float)$amount - (float)$y['amount']) > 0.001 || $cur !== $y['currency']) { error_log("PayWay {$y['ref']}: paid amount doesn't match the order"); return null; }
    return (string)($d['apv'] ?? '') . ':' . $y['ref'];
}

/* ---- KHQR ---- */
function tlv(string $tag, string $v): string { return $tag . str_pad((string)strlen($v), 2, '0', STR_PAD_LEFT) . $v; }
function crc16(string $s): string
{
    $c = 0xFFFF;
    for ($i = 0, $n = strlen($s); $i < $n; $i++) {
        $c ^= ord($s[$i]) << 8;
        for ($k = 0; $k < 8; $k++) $c = $c & 0x8000 ? (($c << 1) ^ 0x1021) & 0xFFFF : ($c << 1) & 0xFFFF;
    }
    return strtoupper(str_pad(dechex($c), 4, '0', STR_PAD_LEFT));
}
/** $i: account, name, city, merchant, bank, currency, amount, bill, store, made, ends (milliseconds) */
function khqr_text(array $i): string
{
    $acc = tlv('00', $i['account']);
    if ($i['merchant'] !== '') $acc .= tlv('01', $i['merchant']) . tlv('02', $i['bank']);
    $riel = $i['currency'] === 'KHR';
    $amount = $riel ? (string)(int)$i['amount'] : (fmod((float)$i['amount'], 1.0) === 0.0 ? (string)(int)$i['amount'] : number_format((float)$i['amount'], 2, '.', ''));
    $s = tlv('00', '01') . tlv('01', '12') . tlv($i['merchant'] !== '' ? '30' : '29', $acc) . tlv('52', '5999') . tlv('53', $riel ? '116' : '840') . tlv('54', $amount) . tlv('58', 'KH')
        . tlv('59', $i['name']) . tlv('60', $i['city']) . tlv('62', tlv('01', $i['bill']) . tlv('03', $i['store'])) . tlv('99', tlv('00', (string)$i['made']) . tlv('01', (string)$i['ends'])) . '6304';
    return $s . crc16($s);
}
/** The KHQR to show for an order. The same one is kept until it runs out. */
function khqr_payment(array $order): array
{
    $y = row("SELECT * FROM payments WHERE order_id=? AND method='khqr' AND status='pending' AND expires_at>? AND amount>0 ORDER BY id DESC LIMIT 1", [$order['id'], now(60)]);
    if ($y) return $y;
    $riel = cfg('khqr_currency') === 'KHR';
    $amount = $riel ? ceil((float)$order['amount'] * (int)cfg('khr_rate') / 100) * 100 : (float)$order['amount'];
    $ascii = fn($s, $n) => substr(trim(preg_replace('/[^\x20-\x7E]/', '', $s)), 0, $n);
    $text = khqr_text(['account' => trim(cfg('khqr_account')), 'name' => $ascii(cfg('khqr_name'), 25) ?: 'Shop', 'city' => $ascii(cfg('khqr_city'), 15) ?: 'Phnom Penh', 'merchant' => $ascii(cfg('khqr_merchant_id'), 32), 'bank' => $ascii(cfg('khqr_bank'), 32) ?: 'Bank',
        'currency' => cfg('khqr_currency'), 'amount' => $amount, 'bill' => 'ORDER' . $order['id'] . '-' . strtoupper(bin2hex(random_bytes(2))), 'store' => $ascii(cfg('site_name'), 25) ?: 'Online', 'made' => (int)(microtime(true) * 1000), 'ends' => (time() + 900) * 1000]);
    q("INSERT INTO payments (order_id,method,ref,amount,currency,data,expires_at,created_at) VALUES (?,'khqr',?,?,?,?,?,?)", [$order['id'], md5($text), $amount, cfg('khqr_currency'), $text, now(900), now()]);
    return row('SELECT * FROM payments WHERE id=?', [db()->lastInsertId()]);
}
function bakong_url(string $path): string { return ($GLOBALS['config']['bakong_test_url'] ?? 'https://api-bakong.nbc.gov.kh') . "/v1/$path"; }
function khqr_paid(array $y): ?string
{
    $r = json_post(bakong_url('check_transaction_by_md5'), ['md5' => $y['ref']], ['Authorization: Bearer ' . cfg('bakong_token')]);
    set_setting('bakong_state', $r['http'] === 401 || ($r['errorCode'] ?? 0) === 6 ? 'The token was refused. Renew it.' : ($r['http'] === 200 || $r['http'] === 404 ? 'ok' : "No good answer from Bakong (HTTP {$r['http']})."));
    $d = $r['data'] ?? null;
    if (($r['responseCode'] ?? 1) !== 0 || !is_array($d) || empty($d['hash'])) return null;
    if (strcasecmp((string)($d['toAccountId'] ?? ''), trim(cfg('khqr_account'))) !== 0 || ($d['currency'] ?? '') !== $y['currency'] || abs((float)($d['amount'] ?? 0) - (float)$y['amount']) > 0.001) { error_log("KHQR {$y['ref']}: payment doesn't match the order"); return null; }
    return $d['hash'];
}
/** Asks Bakong for a new token a week before the old one ends. */
function renew_bakong(bool $now = false): bool
{
    $token = cfg('bakong_token');
    if ($token === '' || cfg('bakong_email') === '') return false;
    $exp = json_decode((string)base64_decode(strtr(explode('.', $token)[1] ?? '', '-_', '+/')), true)['exp'] ?? null;
    if (!$now && (!$exp || $exp > time() + 7 * 86400 || setting('bakong_renewed') > now(-86400))) return false;
    set_setting('bakong_renewed', now());
    $new = json_post(bakong_url('renew_token'), ['email' => cfg('bakong_email')])['data']['token'] ?? '';
    if ($new === '') return false;
    set_setting('cfg.bakong_token', encrypt($new));
    return true;
}

/** Asks the payment company whether a payment went through, and starts the plan if it did. */
function check_payment(array $y): bool
{
    if ($y['status'] === 'paid') return true;
    // One question every 4 seconds for each payment, however many windows are open.
    if (!q("UPDATE payments SET checked_at=? WHERE id=? AND status='pending' AND (checked_at IS NULL OR checked_at<=?)", [now(), $y['id'], now(-4)])->rowCount()) return false;
    $proof = $y['method'] === 'khqr' ? khqr_paid($y) : payway_paid($y);
    if ($proof === null) return false;
    try {
        db()->beginTransaction();
        q("UPDATE payments SET status='paid', proof=?, paid_at=? WHERE id=? AND status='pending'", [$proof, now(), $y['id']]);   // proof is unique, so one payment can't pay two orders
        fulfil_order((int)$y['order_id'], $y['method']);
        db()->commit();
        return true;
    } catch (PDOException $ex) { db()->rollBack(); error_log('Payment proof used twice: ' . $ex->getMessage()); return false; }
}
/** From cron: finds payments whose customer closed the page too early. */
function check_open_payments(): void
{
    foreach (rows("SELECT * FROM payments WHERE status='pending' AND ((created_at>? AND (checked_at IS NULL OR checked_at<?)) OR (created_at>? AND checked_at<?)) ORDER BY checked_at LIMIT 30", [now(-5400), now(-50), now(-6 * 86400), now(-7200)]) as $y) {
        if ($y['method'] === 'khqr' && $y['created_at'] < now(-86400)) continue;
        try { check_payment($y); } catch (Throwable $ex) { error_log('Payment check: ' . $ex->getMessage()); }
    }
    renew_bakong();
}
