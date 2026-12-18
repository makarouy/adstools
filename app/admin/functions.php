<h1>Functions</h1><p class="muted">Turn each function on or off for everyone. When a function isn’t on, nobody can use it or its options. Scheduled posts of that type wait until it’s on again.</p>
<?php notice($error) ?>
<section class="panel"><form method="post" class="switches"><?= csrf_field() ?>
<?php foreach (FEATURES as $k => $l): $s = feature_state($k); ?><div class="sw"><strong><?= icon(isset(ICONS[$k]) ? $k : ['schedule' => 'calendar', 'delete' => 'trash', 'autoreply' => 'reply', 'library' => 'images', 'studio' => 'pen', 'links' => 'link', 'recent' => 'clock', 'presets' => 'tag', 'stickers' => 'story', 'multi' => 'plus'][$k]) ?><?= e($l) ?></strong>
<select name="state_<?= $k ?>" aria-label="<?= e($l) ?>"><?php foreach (FEATURE_STATES as $v => $t): ?><option value="<?= $v ?>"<?= $v === $s ? ' selected' : '' ?>><?= $t ?></option><?php endforeach ?></select>
<input name="note_<?= $k ?>" maxlength="200" aria-label="Message for <?= e($l) ?>" placeholder="Your own message, if you want one" value="<?= e(setting("note.$k")) ?>"></div><?php endforeach ?>
<label class="check"><input type="checkbox" name="admin_try"<?= setting('admin_try') === '1' ? ' checked' : '' ?>><span>Let admins use functions that aren’t on, to test them</span></label><p><button class="primary" name="do" value="functions">Save functions</button></p></form></section>
