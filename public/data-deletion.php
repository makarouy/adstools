<?php
require __DIR__ . '/../app/bootstrap.php';
page_top('Delete your data', user());
$site = e(cfg('site_name') ?: 'adstools');
?>
<article class="legalpage"><h1>Delete your data</h1>
<p>You can remove the data <?= $site ?> keeps about you at any time. Here is how.</p>
<?php if (preg_match('/^[a-f0-9]{16}$/', (string)query('code'))): ?><p class="notice good">Your request from Facebook was received and your Facebook connection was deleted. Confirmation code: <strong><?= e(query('code')) ?></strong></p><?php endif ?>
<h2>Remove your Facebook connection</h2>
<ol><li>Log in and open the <a href="<?= url('accounts.php') ?>">Facebook accounts</a> page.</li>
<li>Press <strong>Disconnect</strong> beside the account. Its access keys and its Pages are deleted from our server at once.</li>
<li>You can also remove the app on Facebook: Settings and privacy, Settings, Business integrations, then Remove.</li></ol>
<h2>Delete your whole account</h2>
<ol><li>Open <a href="<?= url('account.php') ?>">My account</a>.</li>
<li>Enter your password and press <strong>Delete my account</strong>. Your account, posts, pictures, rules and Facebook keys are deleted. Invoices are kept only as long as the law asks.</li></ol>
<h2>Can’t log in?</h2>
<p>Write to us from the <a href="<?= url('contact.php') ?>">Contact us</a> page with the email of your account. We delete your data within 30 days and tell you when it’s done.</p>
<p class="muted">Posts already on your Facebook Pages stay there. Delete them on Facebook, or on the Delete posts page before you go. See also our <a href="<?= url('privacy.php') ?>">Privacy Policy</a>.</p></article>
<?php page_bottom();
