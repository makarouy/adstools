<?php
require __DIR__ . '/../app/bootstrap.php';
page_top('Privacy Policy', user());
?>
<article class="legalpage"><h1>Privacy Policy</h1><?= rich_text(legal_text('privacy')) ?>
<p class="muted"><span>See also:</span> <a href="<?= url('terms.php') ?>">Terms of Service</a>. <span>Questions or a request to delete your data?</span> <a href="<?= url('contact.php') ?>">Contact us</a>.</p></article>
<?php page_bottom();
