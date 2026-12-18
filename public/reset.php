<?php
require __DIR__ . '/../app/bootstrap.php';
header('Referrer-Policy: no-referrer');
$hash = hash('sha256', query('token'));
$reset = row('SELECT * FROM password_resets WHERE token_hash=? AND expires_at>?', [$hash, now()]);
$error = on_post(function () use ($reset) {
    if (!$reset) return;
    $pw = (string)($_POST['password'] ?? '');
    check_password_rules($pw);
    q('UPDATE users SET password_hash=?, session_version=session_version+1 WHERE id=?', [password_hash($pw, PASSWORD_BCRYPT), $reset['user_id']]);
    q('DELETE FROM password_resets WHERE user_id=?', [$reset['user_id']]);
    flash('Password changed. Log in with the new one.');
    redirect('login.php');
});
page_top('Choose a new password');
?>
<h1>Choose a new password</h1>
<?php notice($error); if (!$reset): ?>
<p>This link has expired or was already used. <a href="<?= url('forgot.php') ?>">Get a new link</a></p>
<?php else: ?>
<form method="post" class="stack"><?= csrf_field() ?>
  <label>New password<input type="password" name="password" required minlength="8" maxlength="72" autocomplete="new-password"><small>At least 8 characters</small></label>
  <button class="primary">Save password</button>
</form>
<?php endif; page_bottom();
