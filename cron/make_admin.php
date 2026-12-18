<?php
// php cron/make_admin.php you@example.com
if (PHP_SAPI !== 'cli') exit;
require __DIR__ . '/../app/bootstrap.php';
$n = q('UPDATE users SET is_admin=1 WHERE email=?', [strtolower($argv[1] ?? '')])->rowCount();
echo $n ? "Done. That account is now an admin.\n" : "No change: no account with that email, or it is already an admin.\n";
