<?php
require __DIR__ . '/../app/bootstrap.php';
if (user()) redirect('dashboard.php');
if (cfg('closed')) closed_page();
if (!cfg('signup_open')) {
    page_top('Create an account');
    echo '<h1>Sign-up is closed</h1><p>New accounts aren’t open right now.</p><p><a href="', url('login.php'), '">Log in</a></p>';
    page_bottom();
    exit;
}
$error = on_post(function () {
    $name = mb_substr(input('name'), 0, 100);
    $email = mb_strtolower(input('email'));
    $pw = (string)($_POST['password'] ?? '');
    if ($name === '') throw new UserError('Enter your name.');
    if (!filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($email) > 190) throw new UserError('Enter a valid email address.');
    check_password_rules($pw);
    throttle('register', $email, 10, 10);
    try {
        $trial = (int)cfg('trial_days') > 0 && val('SELECT id FROM plans WHERE id=?', [(int)cfg('trial_plan')]) ? (int)cfg('trial_plan') : 0;
        q('INSERT INTO users (name,email,password_hash,plan_id,plan_until) VALUES (?,?,?,?,?)', [$name, $email, password_hash($pw, PASSWORD_BCRYPT), $trial ?: 1, $trial ? now(86400 * (int)cfg('trial_days')) : null]);
    } catch (PDOException $ex) {
        if ($ex->getCode() === '23000') throw new UserError('An account with that email already exists. Log in instead.');
        throw $ex;
    }
    sign_in(row('SELECT * FROM users WHERE email=?', [$email]));
    redirect('accounts.php');
});
page_top('Create an account');
?>
<h1>Create an account</h1>
<p class="muted">Write a post once and send it to all your Facebook Pages.</p>
<?php notice($error) ?>
<form method="post" class="stack"><?= csrf_field() ?>
  <label>Name<input name="name" required maxlength="100" autocomplete="name" value="<?= e(input('name')) ?>"></label>
  <label>Email<input type="email" name="email" required autocomplete="email" value="<?= e(input('email')) ?>"></label>
  <label>Password<input type="password" name="password" required minlength="8" maxlength="72" autocomplete="new-password"><small>At least 8 characters</small></label>
  <button class="primary">Create account</button>
</form>
<p>Already have an account? <a href="<?= url('login.php') ?>">Log in</a></p>
<?php page_bottom();
