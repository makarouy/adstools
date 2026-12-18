<?php
require __DIR__ . '/../app/bootstrap.php';
$u = require_user();
$error = on_post(function () use ($u) {
    if (input('do') === 'edit') {
        $n = edit_scheduled($u, (int)input('id'), input('message'), input('run_at'), isset($_POST['all']));
        flash($n === 1 ? 'Post changed.' : "Changed for $n Pages.");
    } else {
        $ids = array_slice(array_filter(array_map(fn($v) => is_string($v) ? (int)$v : 0, (array)($_POST['ids'] ?? []))), 0, 500);
        if (!$ids) throw new UserError('Choose at least one post.');
        $marks = implode(',', array_fill(0, count($ids), '?'));
        $n = q("UPDATE targets t JOIN posts p ON p.id=t.post_id SET t.status='cancelled', t.finished_at=? WHERE t.user_id=? AND t.status='pending' AND t.id IN ($marks)", [now(), $u['id'], ...$ids])->rowCount();
        $n ? flash(plural($n, 'post') . ' cancelled.') : flash('Too late to cancel: already publishing or finished.', 'bad');
    }
    redirect('scheduled.php');
});
$list = rows("SELECT t.*, COALESCE(t.message,p.message) AS text, p.link, p.type, (SELECT COUNT(*) FROM targets x WHERE x.post_id=t.post_id AND x.status='pending') AS same,
    (SELECT m.id FROM media m WHERE m.post_id=p.id ORDER BY m.position LIMIT 1) AS media, (SELECT m.kind FROM media m WHERE m.post_id=p.id ORDER BY m.position LIMIT 1) AS kind
    FROM targets t JOIN posts p ON p.id=t.post_id WHERE t.user_id=? AND t.status='pending' ORDER BY t.run_at, t.id LIMIT 300", [$u['id']]);
page_top('Calendar', $u, 'scheduled.php');
?>
<div class="head"><h1>Calendar</h1><a class="button primary" href="<?= url('post.php') ?>">Create post</a></div>
<?php notice($error) ?>
<section class="panel" data-cal="month" data-items="<?= e(json_encode(calendar_items((int)$u['id']), JSON_UNESCAPED_UNICODE)) ?>"></section>
<?php if (!$list): ?><section class="panel"><p>Nothing is waiting. When you create a post, choose Later to schedule it.</p></section>
<?php else: ?>
<h2>Waiting posts</h2>
<form method="post" id="bulk" class="bar" data-confirm="Cancel the chosen posts?"><?= csrf_field() ?><span><?= plural(count($list), 'post') ?> waiting</span><button type="button" id="bulkall">Choose all</button><button class="danger" name="do" value="cancel">Cancel chosen</button></form>
<ul class="list"><?php foreach ($list as $t): ?>
<li class="sched"><input type="checkbox" name="ids[]" value="<?= (int)$t['id'] ?>" form="bulk" aria-label="Choose post to <?= e($t['page_name']) ?>">
<?php if ($t['media'] && $t['kind'] === 'photo'): ?><img class="stick" src="<?= url('media.php?id=' . (int)$t['media']) ?>" alt=""><?php elseif ($t['media']): ?><video class="stick" src="<?= url('media.php?id=' . (int)$t['media']) ?>#t=0.5" preload="metadata" muted></video><?php else: echo icon($t['type']); endif ?>
<div class="grow"><strong><?= when($t['run_at']) ?></strong><span class="pageline"><?= page_pic($t['page_id'] ? (int)$t['page_id'] : null, $t['page_name'], 'pagepic tiny') ?><?= e($t['page_name']) ?>,&nbsp;<span><?= e(POST_TYPES[$t['type']]) ?></span></span><span class="clip"><?= e($t['text'] ?: $t['link'] ?: 'No text') ?></span></div>
<form method="post" data-confirm="Cancel this post to <?= e($t['page_name']) ?>?"><?= csrf_field() ?><input type="hidden" name="ids[]" value="<?= (int)$t['id'] ?>"><button name="do" value="cancel">Cancel</button></form>
<details class="edit"><summary>Change text or time</summary><form method="post" class="stack" data-when="<?= e(str_replace(' ', 'T', $t['run_at'])) ?>Z"><?= csrf_field() ?><input type="hidden" name="id" value="<?= (int)$t['id'] ?>"><input type="hidden" name="run_at">
<?php if ($t['type'] !== 'story'): ?><label><?= $t['type'] === 'text' ? 'Text' : 'Caption' ?><textarea name="message" rows="4" maxlength="20000"><?= e($t['text']) ?></textarea></label><?php endif ?>
<label>Date and time <small>Your local time</small><input type="datetime-local" required></label>
<?php if ($t['same'] > 1): ?><label class="check"><input type="checkbox" name="all" checked><span>Change all <?= (int)$t['same'] ?> Pages waiting for this post, and keep the time between them</span></label><?php endif ?>
<button class="primary" name="do" value="edit">Save changes</button></form></details></li><?php endforeach ?></ul>
<?php endif; page_bottom();
