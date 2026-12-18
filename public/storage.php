<?php
// My Storage: the person's own uploaded videos, photos and Pictures, how much space they take, and deleting them.
require __DIR__ . '/../app/bootstrap.php';
require __DIR__ . '/../app/storage_view.php';
$u = require_user();
$error = on_post(function () use ($u) {
    if (input('do') !== 'delete') redirect('storage.php');
    $ok = 0; $kept = [];
    foreach (array_slice((array)($_POST['ids'] ?? []), 0, 200) as $key) {
        if (!is_string($key) || !preg_match('/^(media|library):(\d+)$/', $key, $m)) continue;
        // storage_delete only finds files with this person's id: another person's number simply isn't found.
        try { storage_delete($m[1], (int)$m[2], (int)$u['id'], 'user', 'Deleted in My Storage.', (int)$u['id']); $ok++; }
        catch (UserError $ex) { $kept[] = $ex->getMessage(); }
    }
    if ($kept && !$ok) throw new UserError(implode(' ', array_unique(array_slice($kept, 0, 3))));
    flash(plural($ok, 'file') . ' deleted.' . ($kept ? ' ' . plural(count($kept), 'file') . ' kept: ' . implode(' ', array_unique(array_slice($kept, 0, 3))) : ''));
    redirect(preg_match('/^storage\.php(\?[\w%=+.\-@&]*)?$/', (string)input('back')) ? input('back') : 'storage.php');
});
$mine = storage_mine((int)$u['id']);
page_top('My Storage', $u, 'storage.php');
?>
<h1>My Storage</h1><p class="muted">Videos, photos and pictures you added that are kept on the server. Deleting a file here doesn’t touch posts already on Facebook.</p>
<?php notice($error) ?>
<div class="tiles srvtiles">
<?= storage_card('All my files', nice_bytes($mine['bytes']), null, plural($mine['files'], 'file')) ?>
<?= storage_card('Videos', nice_bytes($mine['videos']), null, plural($mine['video_n'], 'video')) ?>
<?= storage_card('Photos', nice_bytes($mine['photos']), null, plural($mine['photo_n'], 'photo')) ?>
<?= storage_card('Pictures', nice_bytes($mine['pictures']), null, plural($mine['picture_n'], 'picture')) ?>
</div>
<p class="muted small">Files a post still needs (drafts, scheduled, sending or failed posts, Live videos, comment stickers) are kept and can’t be deleted. Uploads never used in a post are cleared after 1 day. When the server runs short of space, the oldest published videos may be removed by the automatic cleanup.</p>
<?php storage_files_view((int)$u['id'], 'storage.php') ?>
<section class="panel"><h2>Deleted files</h2><?php storage_history_view((int)$u['id'], 'storage.php', 20) ?></section>
<?php page_bottom();
