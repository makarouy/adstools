<?php
require __DIR__ . '/../app/bootstrap.php';
page_top('Terms of Service', user());
?>
<article class="legalpage"><h1>Terms of Service</h1><?= rich_text(legal_text('terms')) ?>
<p class="muted"><span>See also:</span> <a href="<?= url('privacy.php') ?>">Privacy Policy</a>. <span>Questions?</span> <a href="<?= url('contact.php') ?>">Contact us</a>.</p></article>
<?php page_bottom();
