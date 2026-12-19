<?php
const POST_TYPES = ['text' => 'Status or link', 'photo' => 'Photos', 'video' => 'Video', 'reel' => 'Reel', 'story' => 'Story', 'carousel' => 'Photo carousel', 'vcarousel' => 'Video carousel', 'cta' => 'Photo with button', 'vcta' => 'Video with button', 'ie' => 'Full-screen page'];
/*
 * Buttons (Facebook "call to action"). Facebook shows them only on Page posts made through an ad account (an ad
 * creative published on the Page; no ad runs). An ordinary Page post (/feed, Page video) gets no button, so there
 * only "No button" is offered and nothing is sent. Follow (LIKE_PAGE) is sent only in the ad-made post, where
 * Facebook shows it as Follow and it opens the Page; it is never sent to /feed.
 */
const BUTTONS = ['NO_BUTTON' => 'No button', 'LEARN_MORE' => 'Learn more', 'SHOP_NOW' => 'Shop now', 'SIGN_UP' => 'Sign up', 'BOOK_TRAVEL' => 'Book now', 'DOWNLOAD' => 'Download',
    'SUBSCRIBE' => 'Subscribe', 'WATCH_MORE' => 'Watch more', 'GET_QUOTE' => 'Get quote', 'CONTACT_US' => 'Contact us', 'APPLY_NOW' => 'Apply now', 'CALL_NOW' => 'Call now', 'LIKE_PAGE' => 'Follow'];
const VCAROUSEL_NEEDS_ADS = 'A video carousel needs the Meta app to be Live with your ad account: Facebook makes video cards only that way. Until then, post a Photo carousel with a website link, or a Video post.';
const CARD_LINK_WHY = 'while the Meta app is in Development mode, carousel cards must open your own website, not a facebook.com page. Add a website link (https://...).';
function is_facebook_link(string $l): bool { return (bool)preg_match('/(^|\.)(facebook\.com|fb\.com|fb\.watch|fb\.me)$/i', (string)parse_url($l, PHP_URL_HOST)); }
/** The formats that go through the ad account and can carry a button. */
const BUTTON_TYPES = ['carousel', 'vcarousel', 'cta', 'vcta', 'ie'];
const LIKE_PAGE_WHY = 'Follow works only on posts made through your ad account (carousels and button posts). Facebook doesn’t put it on ordinary Page posts.';
/** Can this person's posts go through an ad account now? Not while Facebook refused that lately (app in Development mode). */
function ads_ready(array $u): bool
{
    return (bool)cfg('fb_ads') && setting('fb_ads_refused') < now(-86400) && (bool)val("SELECT 1 FROM fb_accounts WHERE user_id=? AND ad_account IS NOT NULL AND ad_account<>'' LIMIT 1", [$u['id']]);
}
/** Why this button can't be used here, or '' when it can. Checked when the post is made and again when it is sent. */
function button_refusal(string $button, string $type, bool $ads, string $phone = ''): string
{
    if ($button === 'NO_BUTTON') return '';
    if (!isset(BUTTONS[$button]) && $button !== 'FOLLOW_PAGE') return 'Choose a button from the list.';
    if (($button === 'LIKE_PAGE' || $button === 'FOLLOW_PAGE') && (!in_array($type, BUTTON_TYPES, true) || !$ads)) return LIKE_PAGE_WHY;
    if (!in_array($type, BUTTON_TYPES, true)) return 'Facebook doesn’t put buttons on ordinary Page posts. Choose the Button post format for a link with a button, or No button.';
    if (!$ads) return 'Facebook adds buttons only to posts made through your ad account, and that isn’t possible yet (no ad account chosen, or the Meta app is still in Development mode). Choose No button for now.';
    if ($button === 'CALL_NOW' && $type !== 'cta') return 'Call now works only on a Button post with one link.';
    if ($button === 'CALL_NOW' && !preg_match('/^\+\d{8,15}$/', $phone)) return 'Write the phone number with its country code, like +855 12 345 678.';
    return '';
}
/** Which plan column unlocks each post type. */
const NEEDS = ['photo' => 'max_photos', 'video' => 'can_video', 'reel' => 'can_reel', 'story' => 'can_story', 'carousel' => 'can_carousel', 'vcarousel' => 'can_carousel', 'cta' => 'can_carousel', 'vcta' => 'can_carousel', 'ie' => 'can_carousel'];
function plan_can(array $plan, string $type): bool { return !isset(NEEDS[$type]) || $plan[NEEDS[$type]]; }
function good_link(string $l): bool { return strlen($l) <= 2000 && preg_match('~^https?://~i', $l) && filter_var($l, FILTER_VALIDATE_URL); }
const CHUNK = 2 * 1024 * 1024;   // small pieces get through a weak or busy connection

function storage_dir(): string { return cfg('storage_dir') ?: __DIR__ . '/../storage/uploads'; }
function media_path(array $m): string { return storage_dir() . '/' . $m['path']; }
/** Keeps an answer that is slow to work out for a little while, in a file. $key must change when the answer should. */
function cached(string $key, int $seconds, callable $make): string
{
    $dir = storage_dir() . '/cache';
    $f = $dir . '/' . hash('sha256', cfg('app_key') . $key);
    if (is_file($f) && filemtime($f) > time() - $seconds && ($s = @file_get_contents($f)) !== false) return $s;
    $s = $make();
    if (!is_dir($dir)) @mkdir($dir, 0755, true);
    if (@file_put_contents("$f.tmp" . getmypid(), $s) !== false) @rename("$f.tmp" . getmypid(), $f);
    return $s;
}

/**
 * Starts an upload and returns its id. $key is made by the browser once per file: when the answer to the first try was
 * lost on the way back and the browser asks again, the same upload is given back instead of a second, empty one.
 */
function start_upload(array $u, string $kind, string $name, int $size, string $key = ''): int
{
    if (!in_array($kind, ['photo', 'video'], true)) throw new UserError('Unknown file type.');
    $key = preg_match('/^[A-Za-z0-9_-]{16,40}$/', $key) ? $key : '';
    if ($key !== '' && ($was = row('SELECT id, kind, size, post_id FROM media WHERE user_id=? AND upload_key=?', [$u['id'], $key]))) {
        if ($was['kind'] !== $kind || (int)$was['size'] !== $size || $was['post_id']) throw new UserError('This upload was already used. Add the file again.');
        return (int)$was['id'];
    }
    $max = (int)cfg($kind === 'photo' ? 'max_photo_mb' : 'max_video_mb');
    if ($size < 1 || $size > $max * 1048576) throw new UserError(ucfirst($kind) . "s can be up to $max MB.");
    $p = plan_of($u);
    if (!array_filter(NEEDS, fn($col) => $p[$col])) throw new UserError('Your plan doesn’t include photo or video posts. Upgrade to use them.');
    storage_guard();
    $open = (int)val('SELECT COUNT(*) FROM media WHERE user_id=? AND post_id IS NULL', [$u['id']]);
    if ($open >= 100) throw new UserError('Too many unused uploads. Wait a day for them to clear, or finish a post first.');
    $path = bin2hex(random_bytes(20));
    if (file_put_contents(storage_dir() . '/' . $path, '') === false) throw new UserError('The server can’t save files. The storage/uploads folder must be writable.');
    try {
        q('INSERT INTO media (user_id,kind,original_name,path,size,upload_key,created_at) VALUES (?,?,?,?,?,?,?)', [$u['id'], $kind, mb_substr($name, 0, 190), $path, $size, $key !== '' ? $key : null, now()]);
    } catch (PDOException $ex) {
        // Two tries arrived at the same moment: the other one made it, so use that one.
        @unlink(storage_dir() . '/' . $path);
        if ($key !== '' && ($id = val('SELECT id FROM media WHERE user_id=? AND upload_key=?', [$u['id'], $key]))) return (int)$id;
        throw $ex;
    }
    return (int)db()->lastInsertId();
}
function add_chunk(array $u, int $id, int $offset, string $tmp): array
{
    db()->beginTransaction();
    $m = row('SELECT * FROM media WHERE id=? AND user_id=? AND post_id IS NULL FOR UPDATE', [$id, $u['id']]);
    $len = filesize($tmp);
    // A piece sent again after a lost answer: it is already here, so say how far the file is.
    if ($m && $offset < (int)$m['received'] && $offset + $len <= (int)$m['received']) {
        db()->rollBack();
        return ['received' => (int)$m['received'], 'ready' => (bool)$m['ready']];
    }
    if ($m && $m['ready']) $m = null;
    if (!$m || $offset !== (int)$m['received'] || $offset + $len > (int)$m['size']) {
        db()->rollBack();
        throw new UserError('The upload was interrupted. Add the file again.');
    }
    // Written at its place, not appended, so a piece that broke off halfway last time is simply overwritten.
    $fh = fopen(media_path($m), 'c');
    $wrote = $fh && fseek($fh, $offset) === 0 ? fwrite($fh, file_get_contents($tmp)) : false;
    if ($fh) { ftruncate($fh, $offset + max(0, (int)$wrote)); fclose($fh); }
    if ($wrote !== $len) {
        db()->rollBack();
        throw new UserError('The server ran out of space for this file.');
    }
    $got = $offset + $len;
    q('UPDATE media SET received=? WHERE id=?', [$got, $id]);
    if ($got === (int)$m['size']) {
        // Trust what the file contains, not its name.
        $mime = (new finfo(FILEINFO_MIME_TYPE))->file(media_path($m));
        $ok = $m['kind'] === 'photo' ? ['image/jpeg', 'image/png'] : ['video/mp4'];
        if (!in_array($mime, $ok, true)) {
            q('DELETE FROM media WHERE id=?', [$id]);
            db()->commit();
            @unlink(media_path($m));
            throw new UserError($m['kind'] === 'photo' ? 'Use a JPG or PNG photo.' : 'Use an MP4 video.');
        }
        q('UPDATE media SET ready=1, mime=? WHERE id=?', [$mime, $id]);
    }
    db()->commit();
    return ['received' => $got, 'ready' => $got === (int)$m['size']];
}

/** Checks everything, then saves the post with one target per Page. With $onlyCheck nothing is kept. */
function create_post(array $u, array $in, bool $onlyCheck = false): array
{
    foreach (['type', 'message', 'link', 'run_at', 'title', 'button', 'phone', 'comment', 'body', 'sticker'] as $k) if (is_array($in[$k] ?? null)) throw new UserError('Reload the page and try again.');
    $text = fn($k, $max) => mb_substr(trim((string)($in[$k] ?? '')), 0, $max);
    $type = $text('type', 20);
    $message = $text('message', 20000);
    $link = $text('link', 2001);
    $comment = $text('comment', 2000);
    $sticker = clean_sticker($u, $text('sticker', 60));
    if ($sticker !== '') need_feature('stickers', $u);
    $ids = fn($k) => array_values(array_unique(array_map(fn($v) => (int)(is_scalar($v) ? $v : 0), (array)($in[$k] ?? []))));
    $pageIds = $ids('pages');
    $mediaIds = $ids('media');
    $gap = max(0, min(86400, (int)($in['gap'] ?? 0)));   // seconds between Pages
    $plan = plan_of($u);

    if (!isset(POST_TYPES[$type])) throw new UserError('Choose a post type.');
    need_feature($type, $u);
    if (!plan_can($plan, $type)) throw new UserError('Your plan doesn’t include this post type (' . POST_TYPES[$type] . '). Upgrade to use it.');
    // Files each type takes, in order: p = photo, v = video. The last photo of a video card is its thumbnail.
    $want = ['text' => '', 'photo' => 'p{1,' . (int)$plan['max_photos'] . '}', 'carousel' => 'p{2,5}', 'vcarousel' => 'vpp', 'cta' => 'p?', 'vcta' => 'vp', 'video' => 'v', 'reel' => 'v', 'story' => '[pv]', 'ie' => '[pv]{1,5}'][$type];
    $kinds = '';
    foreach ($mediaIds as $mid) {
        $k = val('SELECT kind FROM media WHERE id=? AND user_id=? AND post_id IS NULL AND ready=1', [$mid, $u['id']]);
        if (!$k) throw new UserError('A file didn’t finish uploading. Add it again.');
        $kinds .= $k[0];
    }
    if (!preg_match("/^$want$/", $kinds)) throw new UserError([
        'text' => 'Text posts can’t have files.', 'photo' => 'Add 1 to ' . (int)$plan['max_photos'] . ' photos.', 'carousel' => 'Add 2 to 5 photos.', 'vcarousel' => 'Add a video for card 1. A photo for card 2 is optional.',
        'cta' => 'Add only one photo.', 'vcta' => 'Add one video.', 'video' => 'Add one video.', 'reel' => 'Add one video.', 'story' => 'Add one photo or video.', 'ie' => 'Add 1 to 5 photos or videos.'][$type]);

    $options = [];
    if ($type === 'text') {
        if ($message === '' && $link === '') throw new UserError('Write some text or add a link.');
        if ($why = button_refusal($text('button', 30) ?: 'NO_BUTTON', 'text', false)) throw new UserError($why);   // a plain link post never sends a button
    } elseif (NEEDS[$type] === 'can_carousel') {
        // An empty link means each Page's own address, worked out when the post is sent. Cards offer only Follow or no button.
        $cards = $type === 'carousel' || $type === 'vcarousel';
        $button = $text('button', 30) ?: 'NO_BUTTON';
        if ($button === 'FOLLOW_PAGE') $button = 'LIKE_PAGE';   // its older name
        $phone = '+' . preg_replace('/\D/', '', $text('phone', 30));
        if ($why = button_refusal($button, $type, ads_ready($u), $phone)) throw new UserError($why);
        $options = ['title' => $text('title', 100), 'button' => $button] + ($button === 'CALL_NOW' ? ['phone' => $phone] : []);
        if ($button === 'LIKE_PAGE') $link = '';   // Follow opens the Page the post is on
        if ($type === 'ie') $options['body'] = $text('body', 3000);
        if ($cards) {
            foreach (array_slice($mediaIds, 0, $type === 'vcarousel' ? 2 : 5) as $i => $x) {
                $c = (array)($in['cards'][$i] ?? []);
                $cl = $button === 'LIKE_PAGE' ? '' : (is_string($c['link'] ?? null) && trim($c['link']) !== '' ? trim($c['link']) : $link);
                if ($cl !== '' && !good_link($cl)) throw new UserError('Card ' . ($i + 1) . ': the link must be a full address that starts with https://');
                $options['cards'][] = ['title' => is_string($c['title'] ?? null) ? mb_substr(trim($c['title']), 0, 100) : '', 'link' => $cl];
            }
            // Without the ad account (Meta app in Development mode, or none chosen) a carousel goes as an ordinary Page post,
            // and there Facebook takes only website links on cards, not facebook.com ones, and can't play a video in a card.
            if (!ads_ready($u)) {
                if ($type === 'vcarousel') throw new UserError(VCAROUSEL_NEEDS_ADS);
                foreach ($options['cards'] as $i => $c) if ($c['link'] === '' || is_facebook_link($c['link'])) throw new UserError('Card ' . ($i + 1) . ': ' . CARD_LINK_WHY);
            }
        }
    } else {
        $link = '';
    }
    if ($link !== '' && !good_link($link)) throw new UserError('The link must be a full address that starts with https://');
    if ($type === 'story') { $message = $comment = $sticker = ''; }
    if ($comment !== '' || $sticker !== '') $options += ['comment' => $comment, 'sticker' => $sticker];
    if (!$pageIds) throw new UserError('Choose at least one Page.');

    $start = time();
    $scheduled = !empty($in['run_at']);
    if ($scheduled || $gap > 0) {
        need_feature('schedule', $u);
        if (!$plan['can_schedule']) throw new UserError('Your plan doesn’t include scheduling. Upgrade to use it.');
    }
    if ($scheduled) {
        $start = strtotime((string)$in['run_at']);
        if (!$start || $start < time() - 60) throw new UserError('Choose a time in the future.');
        if ($start > time() + 90 * 86400) throw new UserError('You can schedule up to 90 days ahead.');
    }

    db()->beginTransaction();
    try {
        // Locking the user row stops two tabs from passing the daily limit together.
        val('SELECT id FROM users WHERE id=? FOR UPDATE', [$u['id']]);
        $left = (int)$plan['daily_posts'] - posts_today((int)$u['id']);
        if (count($pageIds) > $left) throw new UserError('You have ' . max(0, $left) . ' posts left today, and this needs ' . count($pageIds) . '. Each Page counts as one.');
        $marks = implode(',', array_fill(0, count($pageIds), '?'));
        $pages = array_column(rows("SELECT id,name FROM fb_pages WHERE user_id=? AND id IN ($marks)", [$u['id'], ...$pageIds]), 'name', 'id');
        if (count($pages) !== count($pageIds)) throw new UserError('One of the Pages is no longer connected. Reload and choose again.');
        if ($type === 'vcarousel' || $type === 'vcta') {
            $no = cfg('fb_ads') ? val("SELECT p.name FROM fb_pages p JOIN fb_accounts a ON a.id=p.account_id WHERE p.id IN ($marks) AND COALESCE(a.ad_account,'')='' LIMIT 1", $pageIds) : reset($pages);
            if ($no) throw new UserError("$no needs an ad account for this post type. Choose one on the Facebook accounts page.");
        }

        q('INSERT INTO posts (user_id,type,message,link,options,created_at) VALUES (?,?,?,?,?,?)', [$u['id'], $type, $message, $link, json_encode($options, JSON_UNESCAPED_UNICODE), now()]);
        $postId = (int)db()->lastInsertId();
        foreach ($mediaIds as $i => $mid) {
            $n = q('UPDATE media SET post_id=?, position=? WHERE id=? AND user_id=? AND post_id IS NULL AND ready=1', [$postId, $i, $mid, $u['id']])->rowCount();
            if ($n !== 1) throw new UserError('A file didn’t finish uploading. Add it again.');
        }
        $targets = [];
        foreach ($pageIds as $i => $pid) {
            q('INSERT INTO targets (post_id,user_id,page_id,page_name,run_at) VALUES (?,?,?,?,?)', [$postId, $u['id'], $pid, $pages[$pid], gmdate('Y-m-d H:i:s', $start + $i * $gap)]);
            $targets[] = ['id' => (int)db()->lastInsertId(), 'page' => $pages[$pid], 'now' => !$scheduled && ($i === 0 || $gap <= 300), 'at' => $start + $i * $gap];   // short gaps are waited out in the open page
        }
        $onlyCheck ? db()->rollBack() : db()->commit();
    } catch (Throwable $ex) {
        if (db()->inTransaction()) db()->rollBack();
        throw $ex;
    }
    if ($onlyCheck) return ['ok' => true];
    return ['post' => $postId, 'targets' => $targets, 'scheduled' => $scheduled];
}

/**
 * Publishes one target. The status change works as a lock, so the browser
 * and the cron job can never both send the same post to the same Page.
 */
function publish_target(int $id): array
{
    $mine = q("UPDATE targets SET status='publishing', started_at=?, error=NULL WHERE id=? AND status='pending' AND run_at<=?", [now(), $id, now()])->rowCount();
    $t = row('SELECT * FROM targets WHERE id=?', [$id]);
    if (!$mine) return ['status' => $t['status'], 'error' => $t['error']];
    try {
        $post = row('SELECT * FROM posts WHERE id=?', [$t['post_id']]);
        $post['message'] = $t['message'] ?? $post['message'];
        $page = $t['page_id'] ? row('SELECT * FROM fb_pages WHERE id=?', [$t['page_id']]) : null;
        if (!$page) throw new UserError('The Page is no longer connected.');
        $account = row('SELECT * FROM fb_accounts WHERE id=?', [$page['account_id']]);
        $media = rows('SELECT * FROM media WHERE post_id=? ORDER BY position', [$post['id']]);
        // Uploads to Facebook report how far they got, at most once a second.
        $files = max(1, count(array_filter($media, fn($m) => $m['kind'] === 'video')) ?: count($media));
        $state = ['n' => 0, 'last' => -1, 'at' => 0.0, 'was' => 0.0];
        $GLOBALS['fb_progress'] = function (float $f) use ($id, $files, &$state) {
            if ($f < $state['was'] - 0.5) $state['n'] = min($files - 1, $state['n'] + 1);   // the next file started
            $state['was'] = $f;
            $p = (int)min(99, floor(100 * ($state['n'] + $f) / $files));
            if ($p === $state['last'] || microtime(true) - $state['at'] < 1) return;
            $state['last'] = $p; $state['at'] = microtime(true);
            q('UPDATE targets SET progress=? WHERE id=?', [$p, $id]);
        };
        try { $fbId = fb_publish($post, $media, $page, $account); } finally { unset($GLOBALS['fb_progress']); }
        $comment = isset((json_decode($post['options'] ?? '', true) ?: [])['comment']);
        q("UPDATE targets SET status='published', progress=100, fb_post_id=?, finished_at=?, comment_status=?, comment_after=?, error=? WHERE id=?", [$fbId, now(), $comment ? 'pending' : null, now(), $GLOBALS['fb_note'] ?? null, $id]);
        unset($GLOBALS['fb_note']);
        if ($comment) send_first_comment($id);
        return ['status' => 'published', 'error' => null];
    } catch (Throwable $ex) {
        $msg = $ex instanceof UserError ? $ex->getMessage() : 'Something went wrong on the server. Check the Page before you try again.';
        if (!$ex instanceof UserError) error_log((string)$ex);
        q("UPDATE targets SET status='failed', error=?, finished_at=? WHERE id=?", [mb_substr($msg, 0, 500), now(), $id]);
        return ['status' => 'failed', 'error' => $msg];
    }
}

/** Adds the first comment. A video may still be processing, so a refusal is tried again later by cron. */
function send_first_comment(int $id): void
{
    if (!q("UPDATE targets SET comment_status='sending', comment_tries=comment_tries+1 WHERE id=? AND status='published' AND comment_status='pending' AND comment_after<=?", [$id, now()])->rowCount()) return;
    $t = row('SELECT t.*, p.options, p.user_id, g.token FROM targets t JOIN posts p ON p.id=t.post_id LEFT JOIN fb_pages g ON g.id=t.page_id WHERE t.id=?', [$id]);
    $status = 'failed';
    try {
        if ($t['token']) {
            $o = json_decode($t['options'], true);
            fb_comment($t['fb_post_id'], decrypt($t['token']), (int)$t['user_id'], $o['comment'], $o['sticker'] ?? '');
            $status = 'sent';
        }
    } catch (Throwable $ex) {
        error_log('First comment: ' . $ex->getMessage());
        if ($ex instanceof FacebookError && $ex->refused && $t['comment_tries'] < 8) $status = 'pending';
    }
    q('UPDATE targets SET comment_status=?, comment_after=? WHERE id=?', [$status, now(60 * (int)$t['comment_tries']), $id]);
}

/** Changes the text or time of a waiting post, for one Page or for every Page still waiting for it. */
function edit_scheduled(array $u, int $id, string $message, string $runAt, bool $all): int
{
    $t = row("SELECT t.*, p.type, p.link FROM targets t JOIN posts p ON p.id=t.post_id WHERE t.id=? AND p.user_id=?", [$id, $u['id']]);
    if (!$t) throw new UserError('That post no longer exists.');
    $at = strtotime($runAt);
    if (!$at || $at < time() - 60) throw new UserError('Choose a time in the future.');
    if ($at > time() + 90 * 86400) throw new UserError('You can schedule up to 90 days ahead.');
    $message = mb_substr(trim($message), 0, 20000);
    if ($t['type'] === 'text' && $message === '' && $t['link'] === '') throw new UserError('Write some text. This post has nothing else in it.');
    if ($t['type'] === 'story') $message = '';
    // Pages that were spaced apart stay spaced apart.
    $shift = $at - strtotime($t['run_at']);
    $n = q("UPDATE targets SET message=?, run_at=GREATEST(?, DATE_ADD(run_at, INTERVAL ? SECOND)) WHERE status='pending' AND " . ($all ? 'post_id=?' : 'id=?'), [$message, now(), $shift, $all ? $t['post_id'] : $id])->rowCount();
    if (!$n) throw new UserError('Too late to change: it’s already publishing or finished.');
    return $n;
}

/** Reads reactions, comments and shares for recent posts: every hour in the first two days, then twice a day for a month. */
function refresh_stats(int $most = 25): void
{
    $list = rows("SELECT t.id, t.fb_post_id, g.token FROM targets t JOIN posts p ON p.id=t.post_id JOIN fb_pages g ON g.id=t.page_id WHERE t.status='published' AND t.fb_post_id IS NOT NULL AND p.type<>'story'
        AND t.finished_at BETWEEN ? AND ? AND COALESCE(t.stats_at,'2000-01-01')<IF(t.finished_at>?,?,?) ORDER BY t.stats_at LIMIT $most", [now(-30 * 86400), now(-300), now(-2 * 86400), now(-3600), now(-43200)]);
    foreach ($list as $t) {
        if (fb_resting()) return;
        q('UPDATE targets SET stats_at=? WHERE id=?', [now(), $t['id']]);   // first, so one that fails waits its turn
        $feed = str_contains($t['fb_post_id'], '_');
        try {
            $r = fb_call('GET', $t['fb_post_id'], decrypt($t['token']), ['fields' => ($feed ? 'reactions.summary(total_count).limit(0),shares' : 'likes.summary(true).limit(0)') . ',comments.summary(true).limit(0)']);
            q('UPDATE targets SET likes=?, comments=?, shares=? WHERE id=?', [(int)($r[$feed ? 'reactions' : 'likes']['summary']['total_count'] ?? 0), (int)($r['comments']['summary']['total_count'] ?? 0), (int)($r['shares']['count'] ?? 0), $t['id']]);
        } catch (Throwable $ex) { error_log('Reading results: ' . $ex->getMessage()); }
    }
}

/** Lists what is on a Page, whoever made it. $kind is posts, reels or scheduled. */
function browse_page(array $u, int $pageId, string $kind, string $after): array
{
    $g = row('SELECT * FROM fb_pages WHERE id=? AND user_id=?', [$pageId, $u['id']]);
    if (!$g) throw new UserError('Choose one of your Pages.');
    [$edge, $fields] = match ($kind) {
        'posts' => ['feed', 'id,message,created_time,full_picture,permalink_url,is_published'],
        'reels' => ['video_reels', 'id,description,created_time,picture,permalink_url'],
        'scheduled' => ['scheduled_posts', 'id,message,scheduled_publish_time,full_picture'],
        default => throw new UserError('Choose what to show.'),
    };
    $r = fb_call('GET', "{$g['fb_page_id']}/$edge", decrypt($g['token']), array_filter(['fields' => $fields, 'limit' => 25, 'after' => $after], 'strlen'));
    $items = [];
    foreach ($r['data'] ?? [] as $p) {
        if (($p['is_published'] ?? true) === false) continue;
        $link = (string)($p['permalink_url'] ?? '');
        if (str_starts_with($link, '/')) $link = "https://www.facebook.com$link";
        $time = $p['scheduled_publish_time'] ?? $p['created_time'] ?? '';
        $items[] = ['id' => (string)$p['id'], 'text' => mb_substr((string)($p['message'] ?? $p['description'] ?? ''), 0, 300), 'picture' => (string)($p['full_picture'] ?? $p['picture'] ?? ''),
            'link' => str_starts_with($link, 'https://') ? $link : '', 'time' => gmdate('c', is_numeric($time) ? (int)$time : (strtotime((string)$time) ?: time()))];
    }
    return ['items' => $items, 'after' => isset($r['paging']['next']) ? (string)($r['paging']['cursors']['after'] ?? '') : ''];
}
function delete_page_item(array $u, int $pageId, string $fbId): array
{
    $g = row('SELECT * FROM fb_pages WHERE id=? AND user_id=?', [$pageId, $u['id']]);
    if (!$g || !preg_match('/^(\d+_)?\d+$/', $fbId) || $fbId === $g['fb_page_id'] || (str_contains($fbId, '_') && !str_starts_with($fbId, $g['fb_page_id'] . '_'))) throw new UserError('That post isn’t on the chosen Page.');
    fb_delete($fbId, decrypt($g['token']));
    q("UPDATE targets SET status='deleted', comment_status=NULL WHERE page_id=? AND fb_post_id=?", [$pageId, $fbId]);
    return ['ok' => true];
}

/** Deletes a published post from its Page. */
function delete_from_facebook(array $t): void
{
    $page = $t['page_id'] ? row('SELECT * FROM fb_pages WHERE id=?', [$t['page_id']]) : null;
    if (!$page || !$t['fb_post_id']) throw new UserError('That Page is no longer connected, so delete the post on Facebook.');
    $type = (string)val('SELECT type FROM posts WHERE id=?', [$t['post_id']]);
    if ($type === 'story') throw new UserError('Facebook doesn’t let apps delete Stories. Delete it in the Facebook app. Stories also go away by themselves after 24 hours.');
    fb_delete($t['fb_post_id'], decrypt($page['token']));
    q("UPDATE targets SET status='deleted', comment_status=NULL WHERE id=?", [$t['id']]);
}
/** Deletes one thing on Facebook. Something that is already gone counts as deleted. */
function fb_delete(string $id, string $token): void
{
    try {
        $r = fb_call('DELETE', $id, $token);
        if (isset($r['success']) && !$r['success']) throw new UserError('Facebook didn’t delete it. Try again in a minute.');
    } catch (FacebookError $ex) {
        if (preg_match('/does not exist|was deleted|cannot be loaded|Unknown path components/i', $ex->getMessage())) return;
        if (preg_match('/permission|pages_manage_posts/i', $ex->getMessage())) throw new UserError('Facebook needs your permission to delete posts. Reconnect the account on the Facebook accounts page, keep every box ticked, then try again.');
        throw $ex;
    }
}

/** Looks for new comments on each Page's posts and Reels from the last 7 days, wherever they were made. */
function run_auto_replies(): void
{
    $due = rows("SELECT g.* FROM fb_pages g WHERE (g.checked_at IS NULL OR g.checked_at<?)
        AND (SELECT blocked FROM users u WHERE u.id=g.user_id)=0
        AND EXISTS (SELECT 1 FROM rules r WHERE r.user_id=g.user_id AND r.active=1 AND (r.page_id IS NULL OR r.page_id=g.id))
        ORDER BY g.checked_at LIMIT 40", [now(-110)]);
    foreach ($due as $g) {
        if (fb_resting()) return;   // Facebook asked to slow down during this run: the rest waits
        q('UPDATE fb_pages SET checked_at=? WHERE id=?', [now(), $g['id']]);
        $u = row('SELECT * FROM users WHERE id=?', [$g['user_id']]);
        if (!feature_on('autoreply', $u)) continue;
        $rules = rows('SELECT * FROM rules WHERE user_id=? ORDER BY id LIMIT ' . (int)plan_of($u)['max_rules'], [$u['id']]);
        $rules = array_filter($rules, fn($r) => $r['active'] && (!$r['page_id'] || $r['page_id'] === $g['id']));
        if (!$rules) continue;
        $ask = ['fields' => 'id,created_time,comments.order(reverse_chronological).filter(toplevel).limit(25){id,message,created_time,from}', 'limit' => 50, 'since' => time() - 7 * 86400];
        foreach (['feed', 'video_reels'] as $edge) {
            try {
                $token = decrypt($g['token']);
                foreach (fb_call('GET', "{$g['fb_page_id']}/$edge", $token, $ask)['data'] ?? [] as $post) {
                    if (strtotime($post['created_time'] ?? 'now') < time() - 7 * 86400) continue;
                    foreach ($post['comments']['data'] ?? [] as $c) answer_comment($c, $rules, $g, $u, $token);
                }
            } catch (Throwable $ex) { error_log("Auto-reply, Page {$g['id']} $edge: " . $ex->getMessage()); }
        }
    }
}
function answer_comment(array $c, array $rules, array $g, array $u, string $token): void
{
    if (($c['from']['id'] ?? '') === $g['fb_page_id']) return;
    $rule = pick_rule($rules, (string)($c['message'] ?? ''), strtotime($c['created_time'] ?? '') ?: 0);
    if (!$rule) return;
    // Several replies can be written with a line of --- between them; one is picked at random.
    $options = array_values(array_filter(array_map('trim', preg_split('/^\s*-{3,}\s*$/m', $rule['reply'])), 'strlen'));
    $text = $options ? $options[random_int(0, count($options) - 1)] : '';
    $name = trim((string)($c['from']['name'] ?? ''));
    $text = trim($name !== '' ? str_replace('{name}', $name, $text) : preg_replace('/\s?\{name\}/', '', $text));
    // Saved before sending, so no comment is ever answered twice. A Reel's comment can show up in both lists under
    // a different prefix, so only the last part of the id counts.
    $key = substr((string)strrchr('_' . $c['id'], '_'), 1);
    $new = q('INSERT IGNORE INTO replies (comment_id,user_id,page_name,comment,reply,created_at) VALUES (?,?,?,?,?,?)',
        [$key, $u['id'], $g['name'], mb_substr((string)($c['message'] ?? ''), 0, 500), $text !== '' ? $text : 'Sticker', now()])->rowCount();
    if (!$new) return;
    try {
        fb_comment($c['id'], $token, (int)$u['id'], $text, $rule['sticker']);
        q('UPDATE replies SET ok=1 WHERE comment_id=?', [$key]);
    } catch (Throwable $ex) { error_log("Auto-reply to {$c['id']}: " . $ex->getMessage()); }
}
/** Keyword rules win over rules that answer everything. Comments older than the rule are left alone. */
function pick_rule(array $rules, string $text, int $at): ?array
{
    $any = null;
    foreach ($rules as $r) {
        if ($at < strtotime($r['created_at'])) continue;
        $words = array_filter(array_map('trim', explode(',', $r['keywords'])), 'strlen');
        if (!$words) { $any ??= $r; continue; }
        foreach ($words as $w) if (mb_stripos($text, $w) !== false) return $r;
    }
    return $any;
}

function delete_files(array $media): void
{
    foreach ($media as $m) @unlink(media_path($m));
}

/** Runs from cron: clears stuck jobs and old login records. Files are handled in app/storage.php (storage_tick). */
function housekeeping(): void
{
    // Never resend by itself: the post may already be on the Page.
    q("UPDATE targets SET status='failed', finished_at=?, error='Publishing stopped halfway. Check the Page before you retry.' WHERE status='publishing' AND started_at<?", [now(), now(-3600)]);
    q("UPDATE targets SET comment_status='failed' WHERE comment_status='sending' AND finished_at<? AND comment_after<?", [now(-3600), now(-3600)]);
    q('DELETE FROM login_attempts WHERE created_at<?', [now(-86400)]);
    q('DELETE FROM password_resets WHERE expires_at<?', [now()]);
}


/** Removes failed or cancelled posts from someone's history. Published and waiting ones are never touched. Returns how many. */
function remove_from_history(array $u, array $ids): int
{
    $ids = array_slice(array_values(array_filter(array_map('intval', $ids))), 0, 500);
    if (!$ids) return 0;
    $in = implode(',', array_fill(0, count($ids), '?'));
    $n = q("DELETE t FROM targets t JOIN posts p ON p.id=t.post_id WHERE t.user_id=? AND t.status IN ('failed','cancelled') AND t.id IN ($in)", [$u['id'], ...$ids])->rowCount();
    if ($n) q('DELETE FROM posts WHERE user_id=? AND NOT EXISTS (SELECT 1 FROM targets t WHERE t.post_id=posts.id)', [$u['id']]);
    return $n;
}


