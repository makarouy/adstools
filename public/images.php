<?php
require __DIR__ . '/../app/bootstrap.php';
$u = require_user();
feature_page('library', $u, 'My pictures', 'images.php');
$error = on_post(function () use ($u) {
    if (input('do') === 'many') {
        $done = 0; $kept = 0;
        foreach (array_slice(array_map('intval', (array)($_POST['ids'] ?? [])), 0, 500) as $id) {
            try { storage_delete('library', $id, (int)$u['id'], 'user', 'Deleted in My pictures.', (int)$u['id']); $done++; }
            catch (UserError $ex) { if (storage_item('library', $id, (int)$u['id'])) $kept++; }
        }
        flash(plural($done, 'picture') . ' deleted.' . ($kept ? ' ' . plural($kept, 'picture') . ' kept, because a comment rule or a waiting post uses them.' : ''));
        redirect('images.php');
    }
    if (storage_item('library', (int)input('id'), (int)$u['id'])) {
        if (library_in_use((int)$u['id'], (int)input('id'))) throw new UserError('This image is the sticker for a waiting comment or an auto-reply rule. Change that first.');
        storage_delete('library', (int)input('id'), (int)$u['id'], 'user', 'Deleted in My pictures.', (int)$u['id']);
        flash('Image deleted.');
    }
    redirect('images.php');
});
$list = rows('SELECT * FROM library WHERE user_id=? ORDER BY id DESC', [$u['id']]);
page_top('My pictures', $u, 'images.php');
?>
<h1>My pictures</h1>
<p>Keep logos, product photos and thumbnails here, then pick them while you create a post.</p>
<?php notice($error) ?>
<label class="drop" id="libdrop"><input type="file" id="libfiles" accept="image/jpeg,image/png" multiple><strong>Add images</strong><span>JPG or PNG, up to <?= (int)cfg('max_photo_mb') ?> MB each</span></label>
<p class="notice" id="libstate" role="status" hidden></p>
<?php if (!$list): ?><p class="muted">No images yet.</p><?php else: ?>
<form method="post" id="many" class="pickbar" data-many data-confirm="Delete the pictures you selected? This can’t be undone."><?= csrf_field() ?><label class="check"><input type="checkbox" class="pickall"><span>Select all</span></label><strong class="picked">None selected</strong><button class="danger pickgo" name="do" value="many" disabled><?= icon('trash') ?>Delete selected</button></form>
<ul class="library"><?php foreach ($list as $i): ?><li><label class="picker"><input type="checkbox" form="many" name="ids[]" value="<?= (int)$i['id'] ?>" aria-label="Select <?= e($i['name']) ?>"></label><img src="<?= url('image.php?thumb=1&amp;id=' . (int)$i['id']) ?>" alt="" loading="lazy"><span class="clip"><?= e($i['name']) ?></span>
<form method="post" data-confirm="Delete <?= e($i['name']) ?>?"><?= csrf_field() ?><input type="hidden" name="id" value="<?= (int)$i['id'] ?>"><button aria-label="Delete <?= e($i['name']) ?>">Delete</button></form></li><?php endforeach ?></ul>
<?php endif; page_bottom();
