<?php
/* Ends "see the site as this person" and signs the admin back in. */
require __DIR__ . '/../app/bootstrap.php';
on_post(function () {
    $b = $_SESSION['back'] ?? null;
    $_SESSION = [];
    session_regenerate_id(true);
    $a = $b ? row('SELECT * FROM users WHERE id=? AND is_admin=1 AND blocked=0', [(int)$b['uid']]) : null;
    if (!$a || (int)$a['session_version'] !== (int)$b['ver']) redirect('login.php');
    sign_in($a);
    redirect('admin.php?s=users&id=' . (int)$b['to']);
});
redirect('dashboard.php');
