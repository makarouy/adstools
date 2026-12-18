<?php
require __DIR__ . '/../app/bootstrap.php';
$u = require_user();
$show = in_array(query('show'), ['pending', 'published', 'failed'], true) ? query('show') : 'all';
$error = on_post(function () use ($u, $show) {
    if (input('do') === 'many_remove' || input('do') === 'clear_failed') {
        $ids = input('do') === 'clear_failed'
            ? array_column(rows("SELECT t.id FROM targets t JOIN posts p ON p.id=t.post_id WHERE p.user_id=? AND t.status='failed'", [$u['id']]), 'id')
            : array_map('intval', (array)($_POST['ids'] ?? []));
        $n = remove_from_history($u, $ids);
        flash($n ? plural($n, 'post') . ' removed from history.' : 'Nothing to remove. Only failed or cancelled posts can be removed.');
        redirect("posts.php?show=$show");
    }
    if (in_array(input('do'), ['many_delete', 'many_cancel'], true)) {
        session_write_close(); ignore_user_abort(true); set_time_limit(0);
        $ok = 0; $bad = [];
        foreach (array_slice(array_map('intval', (array)($_POST['ids'] ?? [])), 0, 200) as $id) {
            $t = row('SELECT t.* FROM targets t JOIN posts p ON p.id=t.post_id WHERE t.id=? AND p.user_id=?', [$id, $u['id']]);
            if (!$t) continue;
            if (input('do') === 'many_cancel') { $ok += q("UPDATE targets SET status='cancelled', finished_at=? WHERE id=? AND status='pending'", [now(), $id])->rowCount(); continue; }
            if ($t['status'] !== 'published') continue;
            try { delete_from_facebook($t); $ok++; } catch (Throwable $ex) { $bad[] = $t['page_name'] . ': ' . $ex->getMessage(); }
        }
        session_start();
        flash(input('do') === 'many_cancel' ? plural($ok, 'post') . ' cancelled.' : plural($ok, 'post') . ' deleted from Facebook.');
        if ($bad) flash(implode(' ', array_slice(array_unique($bad), 0, 3)), 'bad');
        redirect("posts.php?show=$show");
    }
    $t = row('SELECT t.* FROM targets t JOIN posts p ON p.id=t.post_id WHERE t.id=? AND p.user_id=?', [(int)input('id'), $u['id']]);
    if (!$t) return;
    if (input('do') === 'delete' && $t['status'] === 'published') {
        delete_from_facebook($t);
        flash('Deleted from ' . $t['page_name'] . '.');
    } elseif (input('do') === 'remove') {
        remove_from_history($u, [(int)$t['id']]) ? flash('Removed from history.') : flash('Only failed or cancelled posts can be removed.', 'bad');
    } elseif (input('do') === 'cancel') {
        $n = q("UPDATE targets SET status='cancelled', finished_at=? WHERE id=? AND status='pending'", [now(), $t['id']])->rowCount();
        $n ? flash('Post cancelled.') : flash('Too late to cancel: it’s already publishing or finished.', 'bad');
    } elseif (input('do') === 'retry') {
        if (!$t['page_id']) throw new UserError('That Page is no longer connected, so this post can’t be retried.');
        q("UPDATE targets SET status='pending', run_at=?, error=NULL, finished_at=NULL WHERE id=? AND status='failed'", [now(), $t['id']]);
        session_write_close();
        ignore_user_abort(true);
        set_time_limit(0);
        $r = publish_target((int)$t['id']);
        session_start();
        $r['status'] === 'published' ? flash('Published to ' . $t['page_name'] . '.') : flash($r['error'] ?? 'Publishing now.', $r['error'] ? 'bad' : 'ok');
    }
    redirect("posts.php?show=$show");
});
$per = 30;
$n = max(1, (int)query('page'));
$where = 'p.user_id=?' . ($show === 'all' ? '' : ' AND t.status=?');
$args = $show === 'all' ? [$u['id']] : [$u['id'], $show];
$find = mb_substr(query('q'), 0, 100);
$also = $find !== '' ? '&q=' . rawurlencode($find) : '';
if ($find !== '') { $where .= ' AND (COALESCE(t.message,p.message) LIKE ? OR t.page_name LIKE ?)'; $like = '%' . addcslashes($find, '%_\\') . '%'; array_push($args, $like, $like); }
$order = $show === 'pending' ? 't.run_at, t.id' : 't.run_at DESC, t.id DESC';
$list = rows("SELECT t.*, COALESCE(t.message,p.message) AS message, p.link, p.type FROM targets t JOIN posts p ON p.id=t.post_id WHERE $where ORDER BY $order LIMIT " . ($per + 1) . ' OFFSET ' . ($n - 1) * $per, $args);
$more = count($list) > $per;
$list = array_slice($list, 0, $per);
page_top('Post history', $u, 'posts.php');
?>
<div class="head"><h1>Post history</h1><a class="button primary" href="<?= url('post.php') ?>">Create post</a></div>
<?php notice($error) ?>
<nav class="tabs" aria-label="Filter posts">
<?php foreach (['all' => 'All', 'pending' => 'Waiting', 'published' => 'Published', 'failed' => 'Failed'] as $k => $l): ?><a href="<?= e(url("posts.php?show=$k$also")) ?>"<?= $k === $show ? ' aria-current="page"' : '' ?>><?= $l ?></a><?php endforeach ?>
</nav>
<?php if (!$list): ?><section class="panel"><p><?= $find !== '' ? 'Nothing found for “' . e($find) . '”.' : '' ?> <?= $find !== '' ? '' : ($show === 'all' ? 'No posts yet.' : 'No posts here.') ?></p></section><?php else: ?>
<?php $can = array_filter($list, fn($t) => in_array($t['status'], ['pending', 'failed', 'cancelled'], true) || ($t['status'] === 'published' && $t['fb_post_id'] && $t['type'] !== 'story')); if ($can): ?>
<form method="post" id="many" class="pickbar" data-many><?= csrf_field() ?><label class="check"><input type="checkbox" class="pickall"><span>Select all</span></label><strong class="picked">None selected</strong>
<?php if ($show !== 'pending' && array_filter($can, fn($t) => $t['status'] === 'published')): ?><button class="danger pickgo" name="do" value="many_delete" data-ask="Delete the selected posts from Facebook? This can’t be undone." disabled><?= icon('trash') ?>Delete from Facebook</button><?php endif ?>
<?php if ($show === 'pending' || $show === 'all' && array_filter($can, fn($t) => $t['status'] === 'pending')): ?><button class="pickgo" name="do" value="many_cancel" data-ask="Cancel the selected waiting posts?" disabled>Cancel selected</button><?php endif ?>
<?php if (array_filter($can, fn($t) => in_array($t['status'], ['failed', 'cancelled'], true))): ?><button class="pickgo" name="do" value="many_remove" data-ask="Remove the selected failed or cancelled posts from your history? Nothing changes on Facebook." disabled><?= icon('trash') ?>Remove from history</button><?php endif ?>
<?php if ($show === 'failed'): ?><button class="danger" name="do" value="clear_failed" data-ask="Remove every failed post from your history? Nothing changes on Facebook.">Clear all failed</button><?php endif ?></form><?php endif ?>
<ul class="list history">
<?php foreach ($list as $t): ?>
  <li><?php if (isset($can[array_search($t, $list, true)])): ?><label class="picker"><input type="checkbox" form="many" name="ids[]" value="<?= (int)$t['id'] ?>" data-kind="<?= e($t['status']) ?>" aria-label="Select this post"></label><?php else: ?><span class="picker"></span><?php endif ?><?= page_pic($t['page_id'] ? (int)$t['page_id'] : null, $t['page_name']) ?><div class="grow"><strong><?= e($t['page_name']) ?></strong><span class="clip"><?= e($t['message'] ?: $t['link'] ?: POST_TYPES[$t['type']]) ?></span>
    <small><?= when($t['finished_at'] && $t['status'] !== 'cancelled' ? $t['finished_at'] : $t['run_at']) ?></small><?php if ($t['error']): ?><small class="err"><?= e($t['error']) ?></small><?php endif ?><?php if ($t['comment_status'] && $t['comment_status'] !== 'sent'): ?><small><?= $t['comment_status'] === 'failed' ? 'The first comment couldn’t be added.' : 'First comment is waiting.' ?></small><?php endif ?></div>
    <span class="tag <?= e($t['status']) ?>"><?= STATUS[$t['status']] ?></span>
    <?php if ($t['status'] === 'published' && $t['fb_post_id']): ?><a href="https://www.facebook.com/<?= e($t['fb_post_id']) ?>" target="_blank" rel="noopener">View</a><form method="post" data-confirm="Delete this post from <?= e($t['page_name']) ?> on Facebook? This can’t be undone."><?= csrf_field() ?><input type="hidden" name="id" value="<?= (int)$t['id'] ?>"><button class="danger" name="do" value="delete"><?= icon('trash') ?>Delete</button></form>
    <?php elseif ($t['status'] === 'pending'): ?><form method="post" data-confirm="Cancel this post to <?= e($t['page_name']) ?>?"><?= csrf_field() ?><input type="hidden" name="id" value="<?= (int)$t['id'] ?>"><button name="do" value="cancel">Cancel</button></form>
    <?php elseif ($t['status'] === 'failed' && $t['page_id']): ?><form method="post"><?= csrf_field() ?><input type="hidden" name="id" value="<?= (int)$t['id'] ?>"><button name="do" value="retry">Retry</button></form><?php endif ?>
    <?php if (in_array($t['status'], ['failed', 'cancelled'], true)): ?><form method="post" data-confirm="Remove this post from your history? Nothing changes on Facebook."><?= csrf_field() ?><input type="hidden" name="id" value="<?= (int)$t['id'] ?>"><button class="iconbtn" name="do" value="remove" aria-label="Remove from history" title="Remove from history"><?= icon('trash') ?></button></form><?php endif ?></li>
<?php endforeach ?>
</ul>
<p class="pager"><?php if ($n > 1): ?><a href="<?= e(url("posts.php?show=$show$also&page=" . ($n - 1))) ?>">Previous page</a><?php endif ?> <?php if ($more): ?><a href="<?= e(url("posts.php?show=$show$also&page=" . ($n + 1))) ?>">Next page</a><?php endif ?></p>
<?php endif; page_bottom();
