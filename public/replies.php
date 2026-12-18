<?php
require __DIR__ . '/../app/bootstrap.php';
$u = require_user();
feature_page('autoreply', $u, 'Answer comments', 'replies.php');
$max = (int)plan_of($u)['max_rules'];
$error = on_post(function () use ($u, $max) {
    $id = (int)input('id');
    if (input('do') === 'add' || input('do') === 'save') {
        $page = (int)input('page') ?: null;
        $reply = mb_substr(input('reply'), 0, 2000);
        $sticker = clean_sticker($u, mb_substr(input('sticker'), 0, 60));
        if ($reply === '' && $sticker === '') throw new UserError('Write the reply or choose a sticker.');
        if ($page && !val('SELECT id FROM fb_pages WHERE id=? AND user_id=?', [$page, $u['id']])) throw new UserError('Choose one of your Pages.');
        if (input('do') === 'save') {
            q('UPDATE rules SET page_id=?, keywords=?, reply=?, sticker=? WHERE id=? AND user_id=?', [$page, mb_substr(input('keywords'), 0, 500), $reply, $sticker, $id, $u['id']]);
            flash('Rule saved.');
            redirect('replies.php');
        }
        if (val('SELECT COUNT(*) FROM rules WHERE user_id=?', [$u['id']]) >= $max) throw new UserError("Your plan allows $max rules. Delete one or upgrade.");
        q('INSERT INTO rules (user_id,page_id,keywords,reply,sticker,created_at) VALUES (?,?,?,?,?,?)', [$u['id'], $page, mb_substr(input('keywords'), 0, 500), $reply, $sticker, now()]);
        flash('Rule added. It answers new comments from now on.');
    } elseif (input('do') === 'toggle') {
        q('UPDATE rules SET active=1-active WHERE id=? AND user_id=?', [$id, $u['id']]);
    } elseif (input('do') === 'many') {
        $ids = array_slice(array_map('intval', (array)($_POST['ids'] ?? [])), 0, 500);
        $n = 0;
        foreach ($ids as $i) $n += q('DELETE FROM rules WHERE id=? AND user_id=?', [$i, $u['id']])->rowCount();
        flash(plural($n, 'rule') . ' deleted.');
    } elseif (input('do') === 'delete') {
        q('DELETE FROM rules WHERE id=? AND user_id=?', [$id, $u['id']]);
        flash('Rule deleted.');
    }
    redirect('replies.php');
});
$rules = rows('SELECT r.*, p.name AS page FROM rules r LEFT JOIN fb_pages p ON p.id=r.page_id WHERE r.user_id=? ORDER BY r.id', [$u['id']]);
$log = rows('SELECT r.*, (SELECT g.id FROM fb_pages g WHERE g.user_id=r.user_id AND g.name=r.page_name LIMIT 1) AS pid FROM replies r WHERE r.user_id=? ORDER BY r.created_at DESC LIMIT 20', [$u['id']]);
$edit = row('SELECT * FROM rules WHERE id=? AND user_id=?', [(int)query('edit'), $u['id']]);
page_top('Answer comments', $u, 'replies.php');
?>
<h1>Answer comments</h1>
<p>Answers new comments on your Pages’ posts and Reels from the last 7 days, including ones you didn’t make here. Each comment gets one reply, usually within a few minutes.</p>
<?php notice($error);
if ($rules): ?><form method="post" id="many" class="pickbar" data-many data-confirm="Delete the rules you selected?"><?= csrf_field() ?><label class="check"><input type="checkbox" class="pickall"><span>Select all</span></label><strong class="picked">None selected</strong><button class="danger pickgo" name="do" value="many" disabled><?= icon('trash') ?>Delete selected</button></form><ul class="list rules"><?php foreach ($rules as $i => $r): ?>
<li><label class="picker"><input type="checkbox" form="many" name="ids[]" value="<?= (int)$r['id'] ?>" aria-label="Select this rule"></label><?= icon('reply') ?><?php if ($r['sticker'] !== ''): ?><img class="stick" src="<?= e(sticker_url($r['sticker'])) ?>" alt="Sticker"><?php endif ?><div class="grow"><strong><?= $r['keywords'] !== '' ? 'Comment contains: ' . e($r['keywords']) : 'Any comment' ?></strong><span><?= e($r['reply']) ?></span><small><?= e($r['page'] ?? 'All Pages') ?></small></div>
<span class="tag <?= $r['active'] && $i < $max ? 'published' : '' ?>"><?= $i >= $max ? 'Over plan limit' : ($r['active'] ? 'On' : 'Off') ?></span>
<a class="button" href="<?= url('replies.php?edit=' . (int)$r['id'] . '#rule') ?>">Edit</a>
<form method="post"><?= csrf_field() ?><input type="hidden" name="id" value="<?= (int)$r['id'] ?>"><button name="do" value="toggle"><?= $r['active'] ? 'Turn off' : 'Turn on' ?></button></form>
<form method="post" data-confirm="Delete this rule?"><?= csrf_field() ?><input type="hidden" name="id" value="<?= (int)$r['id'] ?>"><button name="do" value="delete">Delete</button></form></li><?php endforeach ?></ul><?php endif;
if (!$max): ?><section class="panel"><p>Answering comments isn’t part of your plan. <a href="<?= url('pricing.php') ?>">See plans</a></p></section>
<?php else: ?><section class="panel" id="rule"><h2><?= $edit ? 'Edit rule' : 'Add a rule' ?></h2><p class="muted"><?= count($rules) ?> of <?= plural($max, 'rule') ?> used</p><form method="post" action="<?= url('replies.php') ?>" class="stack"><?= csrf_field() ?><input type="hidden" name="id" value="<?= (int)($edit['id'] ?? 0) ?>">
<label>Page<select name="page"><option value="0">All Pages</option><?php foreach (rows('SELECT id,name FROM fb_pages WHERE user_id=? ORDER BY name', [$u['id']]) as $p): ?><option value="<?= (int)$p['id'] ?>" data-pic="<?= e(url('pagepic.php?id=' . (int)$p['id'])) ?>"<?= $edit && $edit['page_id'] === $p['id'] ? ' selected' : '' ?>><?= e($p['name']) ?></option><?php endforeach ?></select></label>
<label>Words to look for <small>Optional</small><input name="keywords" maxlength="500" value="<?= e($edit['keywords'] ?? '') ?>" placeholder="price, how much, តម្លៃ"><small>Separate with commas. Leave empty to answer every comment.</small></label>
<label>Reply<textarea name="reply" id="comment" rows="4" maxlength="2000"><?= e($edit['reply'] ?? '') ?></textarea><small>{name} becomes the person’s name. For several replies, put --- on its own line between them, and one is picked at random.</small></label><?php if (feature_on('stickers', $u)): ?><div data-sticker="<?= e($edit['sticker'] ?? '') ?>" data-url="<?= !empty($edit['sticker']) ? e(sticker_url($edit['sticker'])) : '' ?>"></div><?php endif; if (feature_on('presets', $u)): ?><div data-presets="comment"></div><?php endif ?><button class="primary" name="do" value="<?= $edit ? 'save' : 'add' ?>"><?= $edit ? 'Save rule' : 'Add rule' ?></button><?php if ($edit): ?> <a href="<?= url('replies.php') ?>">Stop editing</a><?php endif ?></form></section><?php endif;
if ($log): ?><h2>Latest replies</h2><ul class="list"><?php foreach ($log as $r): ?><li><?= page_pic($r['pid'] ? (int)$r['pid'] : null, $r['page_name']) ?><div class="grow"><strong><?= e($r['page_name']) ?></strong><span class="clip"><?= e($r['comment']) ?></span><span><?= e($r['reply']) ?></span></div><small><?= when($r['created_at']) ?></small><span class="tag <?= $r['ok'] ? 'published' : 'failed' ?>"><?= $r['ok'] ? 'Sent' : 'Not sent' ?></span></li><?php endforeach ?></ul><?php endif;
page_bottom();
