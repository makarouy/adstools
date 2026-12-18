<?php
require __DIR__ . '/../app/bootstrap.php';
require_user();
$err = on_post(function () {
    $_SESSION['fb_state'] = bin2hex(random_bytes(16));
    header('Location: ' . fb_login_url($_SESSION['fb_state']));
    exit;
});
if ($err) flash($err, 'bad');
redirect('accounts.php');
