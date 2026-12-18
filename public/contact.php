<?php
require __DIR__ . '/../app/bootstrap.php';
$u = user();
page_top('Contact us', $u, 'contact.php');
$reach = contact_list();
?>
<article class="legalpage"><h1>Contact us</h1><p class="muted">Questions about your account, a payment or a post? We’re happy to help.</p>
<?php if (cfg('contact_hours')): ?><p class="note"><?= icon('clock') ?><span><?= e(cfg('contact_hours')) ?></span></p><?php endif ?>
<?php if ($reach): ?><div class="reachcards"><?php foreach ($reach as [$ic, $l, $href]): ?><a class="reachcard" href="<?= e($href) ?>"<?= str_starts_with($href, 'http') ? ' target="_blank" rel="noopener"' : '' ?>><span class="puck"><?= icon($ic) ?></span><span><?= e($l) ?></span></a><?php endforeach ?></div>
<?php else: ?><p>Contact details aren’t added yet.</p><?php endif ?>
<?php if (cfg('contact_note')): ?><p><?= nl2br(e(cfg('contact_note'))) ?></p><?php endif ?>
<?php if ($pay = pay_logos()): ?><h2>Ways to pay</h2><div class="weaccept big"><?= $pay ?></div><?php endif ?>
</article>
<?php page_bottom();
