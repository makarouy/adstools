<?php
require __DIR__ . '/../app/bootstrap.php';
$u = require_user();
$error = on_post(function () use ($u) {
    if (input('do') === 'avatar') {
        $a = (int)input('avatar');
        if ($a < 0 || $a > AVATARS) throw new UserError('Choose one of the avatars.');
        q('UPDATE users SET avatar=? WHERE id=?', [$a, $u['id']]);
        flash('Avatar saved.');
        redirect('account.php');
    }
    if (input('do') === 'name') {
        if (input('name') === '') throw new UserError('Enter your name.');
        q('UPDATE users SET name=? WHERE id=?', [mb_substr(input('name'), 0, 100), $u['id']]);
        flash('Name saved.');
        redirect('account.php');
    }
    throttle('confirm', $u['email'], 10, 40);
    if (!password_verify((string)($_POST['current'] ?? ''), $u['password_hash'])) throw new UserError('Your current password isn’t right.');
    if (input('do') === 'password') {
        $pw = (string)($_POST['password'] ?? '');
        check_password_rules($pw);
        q('UPDATE users SET password_hash=?, session_version=session_version+1 WHERE id=?', [password_hash($pw, PASSWORD_BCRYPT), $u['id']]);
        sign_in(row('SELECT * FROM users WHERE id=?', [$u['id']]));
        flash('Password changed. Other devices were logged out.');
        redirect('account.php');
    }
    if (input('do') === 'delete') {
        delete_user($u);
        $_SESSION = [];
        session_regenerate_id(true);
        flash('Your account and its data were deleted.');
        redirect('login.php');
    }
});
$plan = plan_of($u);
page_top('My account', $u, 'account.php');
?>
<h1>My account</h1>
<?php notice($error) ?>
<?php
$paid = (int)$plan['id'] !== 1;
$forever = $u['plan_until'] >= FOREVER;
$daysLeft = $paid && !$forever ? max(0, (int)ceil((strtotime($u['plan_until']) - time()) / 86400)) : null;
$started = $paid ? val("SELECT MAX(decided_at) FROM orders WHERE user_id=? AND plan_id=? AND status='approved'", [$u['id'], $plan['id']]) : null;
$accounts = (int)val('SELECT COUNT(*) FROM fb_accounts WHERE user_id=?', [$u['id']]);
$pagesN = (int)val('SELECT COUNT(*) FROM fb_pages WHERE user_id=?', [$u['id']]);
$usedToday = posts_today((int)$u['id']);
$spent = (float)val("SELECT COALESCE(SUM(amount),0) FROM orders WHERE user_id=? AND status='approved'", [$u['id']]);
$disc = $u['discount'] && (!$u['discount_until'] || $u['discount_until'] > now()) ? (int)$u['discount'] : 0;
$state = !$paid ? ['Free plan', ''] : ($forever ? ['Active, no end date', 'published'] : ($daysLeft <= 7 ? ['Ends soon', 'pending'] : ['Active', 'published']));
?>
<section class="panel profile"><?= avatar($u, 'avatar large') ?><div class="grow"><h2><?= e($u['name']) ?></h2><p class="muted"><?= e($u['email']) ?></p><?= plan_badge($u) ?></div><a class="button primary" href="<?= url('pricing.php') ?>"><?= $paid ? 'Renew or change plan' : 'Upgrade' ?></a></section>
<section class="panel myplan"><div class="head"><h2>My plan</h2><span class="tag <?= $state[1] ?>"><?= $state[0] ?></span></div>
<dl class="facts">
<div><dt>Current plan</dt><dd><?= plan_badge($u) ?><?= $paid ? ' <small>' . money($plan['price']) . ' a month</small>' : '' ?></dd></div>
<div><dt>Member since</dt><dd><?= when($u['created_at']) ?></dd></div>
<?php if ($paid): ?><div><dt>Plan started</dt><dd><?= $started ? when($started) : '—' ?></dd></div>
<div><dt>Expiry date</dt><dd><?= $forever ? 'No end date' : when($u['plan_until']) ?></dd></div>
<?php if (!$forever): ?><div><dt>Days left</dt><dd><strong><?= number_format($daysLeft) ?></strong></dd></div><?php endif; endif ?>
<div><dt>Posts today</dt><dd><?= number_format($usedToday) ?> of <?= number_format((int)$plan['daily_posts']) ?></dd></div>
<div><dt>Facebook accounts</dt><dd><?= $accounts ?> of <?= (int)$plan['max_accounts'] ?></dd></div>
<div><dt>Pages connected</dt><dd><?= $pagesN ?></dd></div>
<?php if ($disc): ?><div><dt>Your discount</dt><dd><?= $disc ?>% off<?= $u['discount_until'] ? ' <small>until ' . when($u['discount_until']) . '</small>' : '' ?></dd></div><?php endif ?>
<div><dt>Paid in total</dt><dd><?= money($spent) ?></dd></div>
</dl>
<?php if ($paid && !$forever && $daysLeft <= 7): ?><p class="note"><?= icon('bell') ?><span>Your plan ends in <?= plural($daysLeft, 'day') ?>. Renew now: the new time is added after your current end date, so you lose nothing.</span></p><?php endif ?>
<details class="howto"><summary>How renewing and changing plans works</summary><ul>
<li><strong>Renew the same plan:</strong> the new months are added after your current end date.</li>
<li><strong>Upgrade or downgrade:</strong> the new plan starts right away. The days you have left are not lost. They are turned into days on the new plan, by price. For example, 20 days of a $3.99 plan become 26 days of a $2.99 plan, or 15 days of a $4.99 plan.</li>
<li>When a plan ends, your account moves to the free plan. Your Pages and history stay.</li></ul></details>
</section>
<section class="panel"><h2>Avatar</h2><form method="post"><?= csrf_field() ?><div class="avatars" role="radiogroup" aria-label="Avatar"><label class="avpick"><input type="radio" name="avatar" value="0"<?= (int)$u['avatar'] === 0 ? ' checked' : '' ?>><span><?= avatar(['avatar' => 0] + $u) ?><small>Automatic</small></span></label><?php for ($i = 1; $i <= AVATARS; $i++): ?><label class="avpick"><input type="radio" name="avatar" value="<?= $i ?>" aria-label="Avatar <?= $i ?>"<?= (int)$u['avatar'] === $i ? ' checked' : '' ?>><span><?= avatar(['avatar' => $i] + $u) ?></span></label><?php endfor ?></div><button class="primary" name="do" value="avatar">Save avatar</button></form></section>
<section class="panel"><div class="head"><h2>Payments</h2><a class="button" href="<?= url('billing.php') ?>">Billing and invoices</a></div><p class="muted">Your invoices, payment log and invoice details are on the Billing page.</p></section>
<section class="panel"><h2>Profile</h2><form method="post" class="stack"><?= csrf_field() ?><label>Name<input name="name" required maxlength="100" value="<?= e($u['name']) ?>"></label><label>Email<input value="<?= e($u['email']) ?>" disabled></label><button name="do" value="name">Save name</button></form></section>
<section class="panel"><h2>Password</h2><form method="post" class="stack"><?= csrf_field() ?><label>Current password<input type="password" name="current" required autocomplete="current-password"></label><label>New password<input type="password" name="password" required minlength="8" maxlength="72" autocomplete="new-password"></label><button name="do" value="password">Change password</button></form></section>
<section class="panel"><h2>Delete account</h2><p>This removes your account, Facebook connections, waiting posts and uploads. It can’t be undone. Posts already on Facebook stay there.</p><form method="post" class="stack" data-confirm="Delete your account for good?"><?= csrf_field() ?><label>Current password<input type="password" name="current" required autocomplete="current-password"></label><button class="danger" name="do" value="delete">Delete account</button></form></section>
<?php page_bottom();
