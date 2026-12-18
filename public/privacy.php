<?php
require __DIR__ . '/../app/bootstrap.php';
page_top('Privacy Policy', user());
?>
<article class="legalpage"><h1>Privacy Policy</h1><?= rich_text(legal_text('privacy')) ?>
<p class="muted">See also the <a href="<?= url('terms.php') ?>">Terms of Service</a>. Questions or a request to delete your data? <a href="<?= url('contact.php') ?>">Contact us</a>.</p></article>
<?php page_bottom();
