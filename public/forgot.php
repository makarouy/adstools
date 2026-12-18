<?php
require __DIR__ . '/../app/bootstrap.php';
$sent = false;
$error = on_post(function () use (&$sent) {
    $email = mb_strtolower(input('email'));
    throttle('forgot', $email, 3, 10);
    $u = row('SELECT * FROM users WHERE email=?', [$email]);
    if ($u) {
        $token = bin2hex(random_bytes(32));
        q('DELETE FROM password_resets WHERE user_id=?', [$u['id']]);
        q('INSERT INTO password_resets VALUES (?,?,?)', [hash('sha256', $token), $u['id'], now(3600)]);
        $ok = send_mail($u['email'], 'Reset your ' . cfg('site_name') . ' password',
            "Open this link within one hour to choose a new password:\n\n" . url("reset.php?token=$token") . "\n\nIf you didn't ask for this, ignore this email.");
        if (!$ok) error_log('Password reset email could not be sent.');
    }
    $sent = true;   // same answer either way, so nobody can test which emails exist
});
page_top('Reset password');
?>
<h1>Reset your password</h1>
<?php notice($error); if ($sent): notice('If that email has an account, a reset link is on its way. It works for one hour.', 'ok'); else: ?>
<form method="post" class="stack"><?= csrf_field() ?>
  <label>Email<input type="email" name="email" required autocomplete="email"></label>
  <button class="primary">Send reset link</button>
</form>
<?php endif ?>
<p><a href="<?= url('login.php') ?>">Back to log in</a></p>
<?php page_bottom();
