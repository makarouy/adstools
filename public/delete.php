<?php
require __DIR__ . '/../app/bootstrap.php';
$u = require_user();
feature_page('delete', $u, 'Delete Post', 'delete.php');
$pages = rows('SELECT id,name FROM fb_pages WHERE user_id=? ORDER BY name', [$u['id']]);
page_top('Delete Post', $u, 'delete.php');
?>
<h1>Delete Post</h1><p class="muted">Find posts and Reels on your Pages, including old ones and ones you didn’t make here, then delete them together.</p>
<?php if (!$pages): ?><section class="panel"><p>Connect a Facebook Page first.</p><a class="button primary" href="<?= url('accounts.php') ?>">Connect Facebook</a></section>
<?php else: ?>
<div id="browse"><div class="bar"><label>Page<select id="bpage"><?php foreach ($pages as $p): ?><option value="<?= (int)$p['id'] ?>" data-pic="<?= e(url('pagepic.php?id=' . (int)$p['id'])) ?>"><?= e($p['name']) ?></option><?php endforeach ?></select></label>
<label>Show<select id="bkind"><option value="posts">Posts</option><option value="reels">Reels</option><option value="scheduled">Scheduled on Facebook</option></select></label></div>
<div class="selbar"><label class="check"><input type="checkbox" id="pickall" disabled><span>Select all</span></label><span id="queued" role="status">Tap the posts you want to delete</span><button type="button" id="unpick" class="linklike" hidden>Clear</button><button type="button" id="stopdelete" hidden>Stop</button><button type="button" class="danger" id="delete" disabled>Delete</button></div>
<p class="notice" id="browsestate" role="status" hidden></p><ul class="postgrid" id="found"></ul><button type="button" id="more" hidden>Show more</button>
<p class="muted">Your choices stay while you switch Pages. Photo and video posts may also keep a copy in the Page’s albums.</p></div>
<?php endif; page_bottom();
