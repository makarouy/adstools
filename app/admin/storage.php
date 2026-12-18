<?php
/** Admin, Storage: the disk, what adstools keeps on it and for whom, every file, the automatic cleanup and its history. */
require_once __DIR__ . '/../storage_view.php';
$view = in_array(query('view'), ['files', 'history'], true) ? query('view') : 'overview';
$c = storage_conf();
$d = storage_disk();
$pct = storage_pct($d);
$scan = storage_scan();
$gb = fn($b) => nice_bytes((float)$b);
?>
<h1>Storage</h1><p class="muted">The server's disk, the files adstools keeps on it, and the automatic cleanup.</p>
<?php notice($error);
$level = storage_level($pct);
if ($level >= 70) notice(STORAGE_LEVELS[$level] . " ($pct% of the disk used)." . ($level >= 95 ? ' New uploads and imports are paused until space is free. The website keeps working.' : ''), $level >= 90 ? 'bad' : 'wait');
if (setting('storage_stuck') > now(-86400) && $pct > $c['target']) notice('Cleanup couldn’t reach the target: nothing more can be deleted safely. Protected files (drafts, waiting, publishing and failed posts, Live videos, pictures in use) were kept. Allow more file types below, delete files by hand, or add disk space.', 'bad');
?>
<nav class="tabs" aria-label="Storage"><?php foreach (['overview' => 'Overview', 'files' => 'Files', 'history' => 'Cleanup history'] as $k => $l): ?><a href="<?= url('admin.php?s=storage' . ($k === 'overview' ? '' : "&view=$k")) ?>"<?= $view === $k ? ' aria-current="page"' : '' ?>><?= $l ?></a><?php endforeach ?></nav>
<?php if ($view === 'files'): storage_files_view(null, 'admin.php?s=storage', ['view' => 'files']);
elseif ($view === 'history'): ?><section class="panel"><h2>Cleanup history</h2><p class="muted">Every stored file deleted, by whom and why, and the cleanup's own notes.</p><?php storage_history_view(null, 'admin.php?s=storage&view=history') ?></section>
<?php else:
    $by = $scan['by'] ?? []; $count = $scan['count'] ?? []; ?>
<div class="tiles srvtiles">
<?= storage_card('VPS disk', $gb($d['used']) . ' / ' . $gb($d['total']), $pct, "$pct% used · " . $gb($d['total'] - $d['used']) . ' free · cleanup at ' . $c['trigger'] . '%, stops at ' . $c['target'] . '%') ?>
<?= storage_card('adstools files', $scan ? $gb($scan['bytes']) : '–', $scan && $d['total'] ? round(100 * $scan['bytes'] / $d['total'], 1) : null, $scan ? plural((int)$scan['files'], 'file') . ' · ' . round(100 * $scan['bytes'] / max(1, $d['total']), 1) . '% of the disk' : 'Not measured yet') ?>
<?= storage_card('Videos', $scan ? $gb($by['videos'] ?? 0) : '–', null, $scan ? plural((int)($count['videos'] ?? 0), 'file') : '') ?>
<?= storage_card('Photos and Pictures', $scan ? $gb($by['images'] ?? 0) : '–', null, $scan ? plural((int)($count['images'] ?? 0), 'file') : '') ?>
<?= storage_card('Thumbnails', $scan ? $gb($by['thumbs'] ?? 0) : '–', null, $scan ? plural((int)($count['thumbs'] ?? 0), 'file') : '') ?>
<?= storage_card('Temporary files', $scan ? $gb($by['temp'] ?? 0) : '–', null, $scan ? plural((int)($count['temp'] ?? 0), 'file') . ' · cleared after ' . STORAGE_TEMP_HOURS . ' hours' : '') ?>
</div>
<p class="muted small">The VPS disk is the whole server, shared with the system and the database. adstools files are measured on disk by the timer job every 15 minutes (a file with two names counts once). <?= $scan ? 'Measured ' . when($scan['at']) . '.' : '' ?></p>
<div class="acts"><form method="post"><?= csrf_field() ?><button name="do" value="measure">Measure now</button></form><form method="post" data-confirm="Start cleanup now? Eligible files are deleted, oldest or largest first, until the disk is under the target. Protected files are always kept."><?= csrf_field() ?><button name="do" value="run" class="danger">Run cleanup now</button></form></div>
<section class="panel"><h2>Automatic cleanup</h2><p class="muted">Runs in the background with the timer job, 20 files at a time, and checks the disk after each batch. Drafts, scheduled, waiting, publishing and failed posts, Live videos and pictures used by comments are never deleted.</p>
<form method="post" class="form"><?= csrf_field() ?>
<label class="check"><input type="checkbox" name="auto"<?= $c['on'] ? ' checked' : '' ?>><span>Auto Cleanup on</span></label>
<div class="grid2"><label>Start when the disk is over (%)<input type="number" name="trigger" min="2" max="99" required value="<?= $c['trigger'] ?>"><small>For a 60 GB disk, <?= $c['trigger'] ?>% is <?= round(60 * $c['trigger'] / 100) ?> GB.</small></label>
<label>Stop when it is under (%)<input type="number" name="target" min="1" max="98" required value="<?= $c['target'] ?>"><small>Must be lower than the start.</small></label></div>
<fieldset><legend>Files it may delete</legend><?php foreach (STORAGE_TYPES as $k => $l): ?><label class="check"><input type="checkbox" name="types[]" value="<?= $k ?>"<?= in_array($k, $c['types'], true) ? ' checked' : '' ?>><span><?= $l ?></span></label><?php endforeach ?></fieldset>
<label>Which first<select name="order"><option value="oldest">Oldest files first</option><option value="largest"<?= $c['order'] === 'largest' ? ' selected' : '' ?>>Largest files first</option></select></label>
<button class="primary" name="do" value="save">Save</button></form>
<p class="muted small">Warnings: 70% warning, 80% cleanup, 90% critical, 95% new uploads and imports pause (the website keeps working).</p></section>
<section class="panel"><h2>By person</h2><?php $users = $scan['users'] ?? []; if (!$users): ?><p class="muted">Not measured yet.</p><?php else:
    $who = array_column(rows('SELECT id, email, name, avatar FROM users WHERE id IN (' . implode(',', array_map('intval', array_keys($users))) . ')'), null, 'id'); ?>
<ul class="list"><?php foreach (array_slice($users, 0, 30, true) as $id => $x): if (!isset($who[$id])) continue; ?><li class="who"><?= avatar($who[$id]) ?><a class="grow" href="<?= url('admin.php?s=storage&view=files&user=' . rawurlencode($who[$id]['email'])) ?>"><?= e($who[$id]['email']) ?></a><small><?= $gb($x['b']) ?> · <?= plural((int)$x['n'], 'file') ?></small></li><?php endforeach ?></ul><?php endif ?></section>
<?php endif;
