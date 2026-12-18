<?php
require __DIR__ . '/../app/bootstrap.php';
if (user()) redirect('dashboard.php');
$error = on_post(function () {
    $email = mb_strtolower(input('email'));
    throttle('login', $email, 10, 40);
    $u = row('SELECT * FROM users WHERE email=?', [$email]);
    // Check a dummy hash for unknown emails so both cases take the same time.
    $hash = $u['password_hash'] ?? '$2y$10$iCEwf6nzE/bV4pqqFCKDm.O/v1VB.908L.OSZ8uI8ntdAY.CrEDoC';
    if (!password_verify((string)($_POST['password'] ?? ''), $hash) || !$u) throw new UserError('That email and password don’t match.');
    if ($u['blocked']) throw new UserError('This account is blocked.' . ($u['blocked_why'] !== '' ? ' Reason: ' . $u['blocked_why'] : '') . (cfg('support_email') ? ' Contact ' . cfg('support_email') . '.' : ''));
    q("DELETE FROM login_attempts WHERE action='login' AND email=?", [$email]);
    sign_in($u);
    redirect('dashboard.php');
});
page_top('Log in');
?>
<h1>Log in</h1>
<?php notice($error) ?>
<form method="post" class="stack"><?= csrf_field() ?>
  <label>Email<input type="email" name="email" required autocomplete="email" value="<?= e(input('email')) ?>"></label>
  <label>Password<input type="password" name="password" required autocomplete="current-password"></label>
  <button class="primary">Log in</button>
</form>
<p><a href="<?= url('forgot.php') ?>">Forgot your password?</a></p>
<p>New here? <a href="<?= url('register.php') ?>">Create an account</a></p>
<?php page_bottom();
