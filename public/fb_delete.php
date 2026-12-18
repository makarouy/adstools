<?php
// Facebook calls this when someone removes the app (deauthorize) or asks Facebook to delete their data.
// It checks Facebook's signature, removes that person's Facebook connections and Pages, and answers as Facebook asks.
require __DIR__ . '/../app/bootstrap.php';
session_write_close();
header('Content-Type: application/json');

$signed = (string)($_POST['signed_request'] ?? '');
[$sig, $body] = array_pad(explode('.', $signed, 2), 2, '');
$b64 = fn($s) => base64_decode(strtr($s, '-_', '+/') . str_repeat('=', (4 - strlen($s) % 4) % 4));
$data = json_decode((string)$b64($body), true);
if (!$signed || !cfg('fb_app_secret') || !is_array($data) || !hash_equals(hash_hmac('sha256', $body, cfg('fb_app_secret'), true), (string)$b64($sig))) {
    http_response_code(400);
    exit(json_encode(['error' => 'bad signed_request']));
}
$fbUser = (string)($data['user_id'] ?? '');
$code = substr(hash('sha256', $fbUser . '|' . microtime(true)), 0, 16);
db()->beginTransaction();
foreach (rows('SELECT id FROM fb_accounts WHERE fb_user_id=?', [$fbUser]) as $a) {
    foreach (rows('SELECT id FROM fb_pages WHERE account_id=?', [$a['id']]) as $p) remove_page((int)$p['id']);
    q('DELETE FROM fb_accounts WHERE id=?', [$a['id']]);
}
db()->commit();
error_log("adstools: Facebook asked to remove user $fbUser (" . (($_GET['kind'] ?? '') === 'deauth' ? 'app removed' : 'data deletion') . "), code $code");
echo json_encode(['url' => url('data-deletion.php?code=' . $code), 'confirmation_code' => $code]);
