<?php
require __DIR__ . '/../app/bootstrap.php';
$u = require_user();
feature_page('live', $u, 'Live', 'live.php');
$plan = plan_of($u);
$error = on_post(function () use ($u, $plan) {
    if (input('do') === 'start') {
        if (!$plan['can_live']) throw new UserError('Your plan doesn’t include live streaming. Upgrade to use it.');
        $p = row('SELECT * FROM fb_pages WHERE id=? AND user_id=?', [(int)input('page'), $u['id']]);
        $title = mb_substr(input('title'), 0, 250);
        if (!$p || $title === '') throw new UserError('Choose a Page and write a title.');
        if (val("SELECT COUNT(*) FROM lives WHERE user_id=? AND status='open'", [$u['id']]) >= 3) throw new UserError('End one of your open streams first. You can have 3 at a time.');
        $file = null;
        $minutes = max(1, min(480, (int)input('minutes')));
        if (input('source') === 'file') {
            if (!ffmpeg_ok()) throw new UserError('This hosting can’t play videos to Facebook Live. Use OBS instead.');
            if ((int)val("SELECT COUNT(*) FROM lives WHERE status='open' AND pid IS NOT NULL") >= max_players()) throw new UserError('The server is busy playing other live videos. Try again when one ends, or use OBS.');
            $file = row("SELECT * FROM media WHERE id=? AND user_id=? AND kind='video' AND ready=1 AND post_id IS NULL", [(int)input('media'), $u['id']]);
            if (!$file) throw new UserError('Add the video first.');
        }
        $r = fb_call('POST', $p['fb_page_id'] . '/live_videos', decrypt($p['token']), ['status' => 'LIVE_NOW', 'title' => $title, 'description' => mb_substr(input('text'), 0, 5000)]);
        q('INSERT INTO lives (user_id,page_id,page_name,title,fb_live_id,stream_url,created_at) VALUES (?,?,?,?,?,?,?)', [$u['id'], $p['id'], $p['name'], $title, $r['id'], encrypt($r['secure_stream_url']), now()]);
        if ($file) {
            $live = (int)db()->lastInsertId();
            q('DELETE FROM media WHERE id=?', [$file['id']]);
            q('UPDATE lives SET file=?, pid=? WHERE id=?', [$file['path'], start_player(media_path($file), $r['secure_stream_url'], $minutes), $live]);
            flash('Your video is starting on Facebook Live. It can take up to a minute to appear.');
        } else {
            flash('Your stream is ready. Put the server and key into OBS, then start streaming.');
        }
    } elseif (input('do') === 'end') {
        $l = row("SELECT l.*, p.token FROM lives l LEFT JOIN fb_pages p ON p.id=l.page_id WHERE l.id=? AND l.user_id=? AND l.status='open'", [(int)input('id'), $u['id']]);
        if ($l) {
            end_live($l);
            flash('Stream ended.');
        }
    }
    redirect('live.php');
});
$pages = rows('SELECT id,name FROM fb_pages WHERE user_id=? ORDER BY name', [$u['id']]);
$lives = rows('SELECT * FROM lives WHERE user_id=? ORDER BY id DESC LIMIT 20', [$u['id']]);
$open = current(array_filter($lives, fn($l) => $l['status'] === 'open')) ?: null;
page_top('Live', $u, 'live.php');
?>
<h1>Live</h1>
<?php notice($error);
foreach ($lives as $l): if ($l['status'] !== 'open') continue;
    $full = decrypt($l['stream_url']);
    $cut = strpos($full, '/rtmp/');
    [$server, $key] = $cut === false ? [$full, ''] : [substr($full, 0, $cut + 6), substr($full, $cut + 6)]; ?>
<section class="panel"><div class="head"><div><h2><?= e($l['title']) ?></h2><p class="muted"><?= e($l['page_name']) ?></p></div>
  <form method="post" data-confirm="End this live stream?"><?= csrf_field() ?><input type="hidden" name="id" value="<?= (int)$l['id'] ?>"><button class="danger" name="do" value="end">End Live</button></form></div>
  <?php if ($l['pid']): $on = player_running($l); ?><p><span class="tag <?= $on ? 'published' : 'failed' ?>"><?= $on ? 'Your video is playing' : 'The video stopped' ?></span></p><p class="muted">You can close this page. The server keeps playing until the time is up.</p></section>
  <?php continue; endif ?>
  <p>In OBS, open Settings, then Stream. Choose Custom and paste these two. The post goes live when OBS starts sending video.</p>
  <label>Server<span class="pick"><input readonly value="<?= e($server) ?>"><button type="button" data-copy>Copy</button></span></label>
  <label>Stream key<span class="pick"><input readonly type="password" value="<?= e($key) ?>"><button type="button" data-copy>Copy</button></span><small>Keep it private. Anyone who has it can stream to your Page.</small></label></section>
<?php endforeach;
if (!$plan['can_live']): ?><section class="panel"><p>Live streaming isn’t part of your plan. <a href="<?= url('pricing.php') ?>">See plans</a></p></section>
<?php elseif (!$pages): ?><section class="panel"><p>Connect a Facebook Page first.</p><a class="button primary" href="<?= url('accounts.php') ?>">Connect Facebook</a></section>
<?php else: ?>
<div class="easel livebench"><section class="panel"><h2>Start a live stream</h2><p>Facebook asks for an account at least 60 days old and a Page with at least 100 followers.</p>
<form method="post" class="stack" id="liveform"><?= csrf_field() ?><div><h3>What to stream</h3>
<?php if (ffmpeg_ok()): ?><label class="check"><input type="radio" name="source" value="file" checked><span>A video file, played by the website</span></label><?php endif ?>
<label class="check"><input type="radio" name="source" value="obs"<?= ffmpeg_ok() ? '' : ' checked' ?>><span>My camera or screen, with OBS</span></label></div>
<?php if (ffmpeg_ok()): ?><div id="livefile"><label class="drop"><input type="file" id="livevideo" accept="video/mp4"><strong>Add a video</strong><span id="livename">MP4, up to <?= (int)cfg('max_video_mb') ?> MB. Use videos you own or may stream.</span></label><progress id="liveup" max="1" value="0" aria-label="Uploading" hidden></progress><input type="hidden" name="media" id="livemedia">
<label>Stream for<select name="minutes"><?php foreach ([30 => '30 minutes', 60 => '1 hour', 120 => '2 hours', 240 => '4 hours', 480 => '8 hours'] as $k => $l): ?><option value="<?= $k ?>"><?= $l ?></option><?php endforeach ?></select><small>A shorter video repeats until the time is up.</small></label></div><?php endif ?>
<label>Page<select name="page"><?php foreach ($pages as $p): ?><option value="<?= (int)$p['id'] ?>"<?= $open && (int)$open['page_id'] === (int)$p['id'] ? ' selected' : '' ?> data-pic="<?= e(url('pagepic.php?id=' . (int)$p['id'])) ?>"><?= e($p['name']) ?></option><?php endforeach ?></select></label>
<label>Title<input name="title" required maxlength="250" value="<?= $open ? e($open['title']) : '' ?>"></label><label>Text <small>Optional</small><textarea name="text" rows="3" maxlength="5000"></textarea></label><input type="hidden" name="do" value="start"><?php if ($open): ?><button class="danger" id="golive" data-live="on" form="endlive">End Live</button><?php else: ?><button class="primary" id="golive">Get stream key</button><?php endif ?></form>
<?php if ($open): ?><form method="post" id="endlive" data-confirm="End this live stream?"><?= csrf_field() ?><input type="hidden" name="id" value="<?= (int)$open['id'] ?>"><input type="hidden" name="do" value="end"></form><?php endif ?></section>
<aside class="preview" aria-label="Preview"><h2>What people will see</h2><div class="sheet livepv"><div class="who"><?= page_pic((int)$pages[0]['id'], $pages[0]['name']) ?><div class="grow"><strong id="lvpage"><?= e($pages[0]['name']) ?></strong><small><span class="livetag">LIVE</span> is live now</small></div></div><p id="lvtext" class="muted">Your title and text show here.</p><div class="lvscreen"><video id="lvvideo" muted loop playsinline hidden></video><span id="lvempty"><?= icon('live') ?><span>Add a video to see it here</span></span><span class="livetag on">LIVE</span><span class="lvcount">0 watching</span></div><div class="social"><span><?= icon('heart') ?>Like</span><span><?= icon('reply') ?>Comment</span><span><?= icon('share') ?>Share</span></div></div></aside></div>
<?php endif;
$old = array_filter($lives, fn($l) => $l['status'] === 'ended');
if ($old): ?><h2>Ended</h2><ul class="list"><?php foreach ($old as $l): ?><li><?= icon('live') ?><div class="grow"><strong><?= e($l['title']) ?></strong><small><?= e($l['page_name']) ?>, <?= when($l['created_at']) ?></small></div></li><?php endforeach ?></ul><?php endif;
page_bottom();
