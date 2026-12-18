<?php
// PayWay calls this address when a customer has paid. What it sends is only a hint:
// the plan starts after PayWay itself confirms the payment, so a fake call does nothing.
require __DIR__ . '/../app/bootstrap.php';
session_write_close();
$body = json_decode((string)file_get_contents('php://input', false, null, 0, 20000), true);
$ref = is_array($body) ? ($body['tran_id'] ?? '') : ($_POST['tran_id'] ?? '');
if (!$ref && is_string($_POST['response'] ?? null)) $ref = json_decode($_POST['response'], true)['tran_id'] ?? '';
$y = is_scalar($ref) ? row("SELECT * FROM payments WHERE ref=? AND method='payway'", [(string)$ref]) : null;
if ($y) check_payment($y);
header('Content-Type: application/json');
echo '{"status":"ok"}';
