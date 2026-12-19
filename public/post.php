<?php
require __DIR__ . '/../app/bootstrap.php';
$u = require_user();
$plan = plan_of($u);
$can = [];
foreach (POST_TYPES as $t => $l) $can[$t] = plan_can($plan, $t);
$type = query('type');
$asked = isset($can[$type]);
if (!$asked) foreach ($can as $t => $yes) if ($yes && feature_on($t, $u)) { $type = $t; break; }
if (feature_on($type, $u) && !$can[$type]) redirect('pricing.php');
$has = fn($k) => feature_on($k, $u);
$pages = rows('SELECT p.id, p.name, a.name AS account FROM fb_pages p JOIN fb_accounts a ON a.id=p.account_id WHERE p.user_id=? ORDER BY a.name, p.name', [$u['id']]);
$left = max(0, (int)$plan['daily_posts'] - posts_today((int)$u['id']));
$formats = [];
foreach (POST_TYPES as $t => $l) {
    if (feature_state($t) === 'off' && !admin_tries($u)) continue;
    $ready = $has($t);
    $formats[$t] = ['name' => $l, 'ok' => $ready && $can[$t], 'why' => $ready ? '' : feature_message($t), 'upgrade' => $ready && !$can[$t] ? url('pricing.php') : ''];
}
page_top('New post', $u, 'post.php');
?>
<div class="hi"><div><h1>New post</h1><p>Write once, send it to all your Pages.</p></div></div>
<?php if (!$has($type)): ?><section class="panel closed"><?= badge($type) ?><h2><?= e(feature_message($type)) ?></h2><a class="button" href="<?= url('post.php') ?>">Write another kind of post</a></section>
<?php page_bottom(); exit; endif;
if (!$pages): ?>
<section class="panel closed"><h2>First, connect a Facebook Page</h2><p>Then you can write posts for it here.</p><a class="button primary" href="<?= url('accounts.php') ?>">Connect Facebook</a></section>
<?php page_bottom(); exit; endif ?>
<form id="composer" class="easel" data-ads="<?= ads_ready($u) ? 1 : '' ?>" data-type="<?= e($type) ?>" data-picked="<?= $asked ? 1 : '' ?>" data-formats="<?= e(json_encode($formats, JSON_UNESCAPED_UNICODE)) ?>" data-photos="<?= max(1, (int)$plan['max_photos']) ?>" data-photomb="<?= (int)cfg('max_photo_mb') ?>" data-videomb="<?= (int)cfg('max_video_mb') ?>" data-left="<?= $left ?>" data-saved="<?= $has('presets') ? 1 : '' ?>" data-ffmpeg="<?= ffmpeg_ok() ? 1 : '' ?>" data-studio="<?= $has('studio') ? 1 : '' ?>">
  <div class="work">
    <section id="drafts" class="panel" hidden><div class="head"><h2>Ready to send</h2><button type="button" id="clearall" class="linklike">Remove all</button></div><ol class="list" id="draftlist"></ol></section>
    <section class="panel" id="write">
      <div class="step"><h2>Choose a format <?= hint('Each format looks different on Facebook. Formats that can’t hold your files are faded.') ?></h2><small id="morefits">Not sure? Add your files, and the best one is picked for you.</small></div>
      <div class="formats" role="group" aria-label="Format"><?php foreach ($formats as $t => $f): ?><button type="button" data-format="<?= $t ?>" aria-pressed="false" class="<?= $f['ok'] ? '' : 'locked' ?>"<?= feature_state($t) !== 'on' && !admin_tries($u) ? ' disabled title="' . e(FEATURE_STATES[feature_state($t)] ?? '') . '"' : '' ?>><?= icon($t) ?><span><?= e($f['name']) ?></span><?= badge($t) ?: ($f['upgrade'] ? '<span class="badge off">Upgrade</span>' : '') ?></button><?php endforeach ?></div>
    </section>
    <section class="panel"><div class="step"><h2>Write your post <?= hint('Write in any language. Add photos or a video, or pick them from Used before or My pictures.') ?></h2></div>
      <textarea id="message" rows="4" maxlength="20000" aria-label="Post text" placeholder="What do you want to say?" data-for="text photo video reel carousel vcarousel cta vcta ie"></textarea>
      <label class="drop" id="drop"><input type="file" id="files" accept="image/jpeg,image/png,video/mp4" multiple><?= icon('images') ?><strong id="dropname">Add photos or a video</strong><span>Tap to choose, or drop them here. JPG, PNG or MP4.</span></label>
      <p class="acts"><?php if ($has('recent')): ?><button type="button" id="fromrecent">Used before</button><?php endif; if ($has('library')): ?><button type="button" id="fromlib">My pictures</button><?php endif; if ($has('links')): ?><button type="button" id="fromlinks">Add by link</button><?php endif ?></p>
      <ul class="files" id="filelist"></ul>
      <?php if ($has('multi')): ?><label class="check" data-for="photo"><input type="checkbox" id="separate"><span>Make each photo its own post</span></label><?php endif ?>
    </section>
    <section class="panel" data-for="text photo video carousel vcarousel cta vcta ie"><div class="step"><h2>Link and button <?= hint('Leave the link empty to send people to the Page the post is on. Tap the bookmark to save a link or headline you use often.') ?></h2></div>
      <div class="pair"><label data-for="text carousel vcarousel cta vcta ie">Website link<input type="url" id="link" aria-label="Website link" placeholder="Each Page’s own link"></label><label>Button<select id="button" aria-label="Button"><?php foreach (BUTTONS as $k => $l): ?><option value="<?= $k ?>"<?= $k === 'NO_BUTTON' ? ' selected' : '' ?>><?= $l ?></option><?php endforeach ?></select><small id="buttonwhy" class="muted" hidden></small></label>
      <label class="full" id="phonewrap" hidden>Phone number for Call now<input type="tel" id="phone" maxlength="30" aria-label="Phone number" placeholder="+855 12 345 678" autocomplete="tel"></label>
      <label class="full" data-for="cta vcta ie">Headline<input id="title" maxlength="100" aria-label="Headline" placeholder="Short and clear"></label><label class="full" data-for="ie">Text inside the full-screen page<textarea id="body" rows="3" maxlength="3000"></textarea></label></div>
      
    </section>
    <section class="panel"><div class="step"><h2>Choose Pages <?= hint('Tick every Page that should get this post. Each Page counts as one post in your daily limit.') ?></h2><small id="count">0 chosen</small></div>
      <div class="pagebar"><input type="search" id="find" placeholder="Find a Page" aria-label="Find a Page"><button type="button" id="all">Select all</button></div>
      <div class="pages"><?php $last = null; $many = count(array_unique(array_column($pages, 'account'))) > 1; foreach ($pages as $p): if ($many && $p['account'] !== $last): $last = $p['account']; ?><h3><?= e($last) ?></h3><?php endif ?>
        <label class="pagepick"><input type="checkbox" name="page" value="<?= (int)$p['id'] ?>"><span><?= e($p['name']) ?></span><?= page_pic((int)$p['id'], $p['name']) ?></label><?php endforeach ?></div>
    </section>
    <section class="panel" data-for="text photo video reel carousel vcarousel cta vcta ie"><div class="step"><h2>First comment <?= hint('Added under your post right after it goes out. Good for a link, a song name or a sticker.') ?></h2><small>Optional</small></div><textarea id="comment" rows="2" maxlength="2000" aria-label="First comment" placeholder="Added under the post right after it goes out"></textarea><?php if ($has('stickers')): ?><div data-sticker></div><?php endif; if ($has('presets')): ?><div data-presets="comment"></div><?php endif ?></section>
  </div>
  <aside class="preview">
    <div class="panel launchpad">
    <?php if ($plan['can_schedule']): ?><div class="line"><h2>When <?= hint('Now sends straight away. Schedule lets you pick a date and time.') ?></h2><div class="switch"><label><input type="radio" name="when" value="now" checked><span>Now</span></label><label><input type="radio" name="when" value="later"><span>Schedule</span></label></div></div>
    <input type="datetime-local" id="runat" aria-label="Date and time, your local time" hidden>
    <div class="line"><label for="gappick">Between Pages <?= hint('Wait a few seconds between Pages so they don’t all post at the same moment.') ?></label><select id="gappick" data-mins="gap"><?php foreach ([0 => 'No wait', 10 => '10 seconds', 30 => '30 seconds', 60 => '1 minute', 120 => '2 minutes', 300 => '5 minutes', 600 => '10 minutes', 1800 => '30 minutes', 3600 => '1 hour', '' => 'Custom'] as $k => $l): ?><option value="<?= $k ?>"><?= $l ?></option><?php endforeach ?></select></div><label class="custom" hidden>Seconds<input type="number" id="gap" min="0" max="86400" value="0"></label>
    <div id="postgapwrap" hidden><div class="line"><label for="postgappick">Between posts</label><select id="postgappick" data-mins="postgap"><?php foreach ([0 => 'No wait', 10 => '10 minutes', 30 => '30 minutes', 60 => '1 hour', 180 => '3 hours', 720 => '12 hours', 1440 => '1 day', '' => 'Custom'] as $k => $l): ?><option value="<?= $k ?>"><?= $l ?></option><?php endforeach ?></select></div><label class="custom" hidden>Minutes<input type="number" id="postgap" min="0" max="10080" value="0"></label></div>
    <?php elseif (!$has('schedule')): ?><h2>When</h2><p><?= badge('schedule') ?> <?= e(feature_message('schedule')) ?> Posts go out right away.</p>
    <?php else: ?><h2>When</h2><p>This plan sends right away. <a href="<?= url('pricing.php') ?>">Upgrade to schedule</a></p><?php endif ?>
    <p class="notice bad" id="problem" role="alert" hidden></p>
    <button class="primary big" id="send">Send now</button>
    <p class="more"<?= $has('multi') ? '' : ' hidden' ?>><button type="button" id="another">Add another post</button></p>
    <p class="note"><?= icon('bell') ?><span><strong><?= plural($left, 'post') ?></strong> left today. Each Page counts as one.</span></p></div>
    <h2>Preview</h2>
    <div class="sheet"><div class="who"><span class="dot" aria-hidden="true"></span><div><strong id="pvpage">Choose your Pages</strong><small id="pvtime">Just now</small></div></div>
      <p id="pvtext"></p><div id="pvmedia"></div><div id="pvempty"><?= icon('photo') ?></div>
      <div class="pvlink" id="pvlink" hidden><div class="grow"><small></small><strong></strong></div><span class="pvbtn"></span></div>
      <div class="social" aria-hidden="true"><span><?= icon('heart') ?>Like</span><span><?= icon('reply') ?>Comment</span><span><?= icon('share') ?>Share</span></div></div>
  </aside>
</form>
<section class="panel" id="results" hidden><div class="head"><h2 id="resulthead" tabindex="-1">Publishing</h2><button type="button" class="danger" id="stop" hidden>Stop</button></div><ul class="list" id="resultlist" aria-live="polite"></ul><p id="done" hidden><a class="button" href="<?= url('post.php') ?>">Create another</a> <a href="<?= url('posts.php') ?>">See all posts</a></p></section>
<?php page_bottom();
