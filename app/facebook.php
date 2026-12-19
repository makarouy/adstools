<?php
class FacebookError extends UserError
{
    /** True when Facebook clearly refused, so nothing was posted and trying again is safe. */
    public bool $refused = false;
    public static function refused(string $m): self { $e = new self($m); $e->refused = true; return $e; }
}

/** One HTTP request to Facebook. $file sends a file as the raw request body. */
function fb_http(string $method, string $url, array $params = [], array $headers = [], ?string $file = null): array
{
    $ch = curl_init();
    $opt = [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_CONNECTTIMEOUT => 15,
        CURLOPT_IPRESOLVE => CURL_IPRESOLVE_V4,   // a VPS with half-working IPv6 makes every call wait
        CURLOPT_TIMEOUT => $file ? 1800 : 120,
        CURLOPT_HTTPHEADER => $headers,
    ];
    $fh = null;
    if ($method === 'GET' || $method === 'DELETE') {
        $url .= ($params ? '?' . http_build_query($params) : '');
        if ($method === 'DELETE') $opt[CURLOPT_CUSTOMREQUEST] = 'DELETE';
    } elseif ($file !== null) {
        $fh = fopen($file, 'rb');
        $opt += [CURLOPT_UPLOAD => true, CURLOPT_INFILE => $fh, CURLOPT_INFILESIZE => filesize($file)];
        $opt[CURLOPT_CUSTOMREQUEST] = 'POST';
        $opt[CURLOPT_HTTPHEADER][] = 'Expect:';
    } else {
        $opt[CURLOPT_POST] = true;
        $hasFile = (bool)array_filter($params, fn($p) => $p instanceof CURLFile);
        $opt[CURLOPT_POSTFIELDS] = $hasFile ? $params : http_build_query($params);
    }
    $opt[CURLOPT_URL] = $url;
    // While a file goes up, tell whoever is watching how far it got (the post page shows it in %).
    if (isset($GLOBALS['fb_progress']) && ($file !== null || !empty($hasFile))) {
        $opt[CURLOPT_NOPROGRESS] = false;
        $opt[CURLOPT_XFERINFOFUNCTION] = function ($c, $dt, $dn, $ut, $un) { if ($ut > 0) ($GLOBALS['fb_progress'])($un / $ut); return 0; };
    }
    // Facebook says in these headers how much of the app's allowance is used (in %).
    $usage = [];
    $opt[CURLOPT_HEADERFUNCTION] = function ($c, $h) use (&$usage) {
        if (preg_match('/^x-(app|page|business-use-case|ad-account)-usage:\s*(.+)$/i', trim($h), $m)) $usage[] = $m[2];
        return strlen($h);
    };
    curl_setopt_array($ch, $opt);
    $body = curl_exec($ch);
    if ($usage) fb_watch_usage($usage);
    $err = curl_error($ch);
    curl_close($ch);
    if ($fh) fclose($fh);
    if ($body === false) {
        error_log('Facebook request failed: ' . $err);
        throw new FacebookError('Facebook didn’t answer. Check the Page before you try again, in case the post went through.');
    }
    $data = json_decode($body, true);
    if (!is_array($data)) throw new FacebookError('Facebook sent an answer adstools couldn’t read. Check the Page before you try again.');
    if (isset($data['error'])) {
        $x = is_array($data['error']) ? $data['error'] : ['message' => (string)$data['error']];
        if ((int)($x['code'] ?? 0) === 190) throw FacebookError::refused('The Facebook connection has ended. Reconnect the account, then retry.');
        if (in_array((int)($x['code'] ?? 0), [4, 17, 32, 613], true) || ((int)($x['code'] ?? 0) >= 80000 && (int)($x['code'] ?? 0) <= 80014)) {
            // Which call and which answer, never the token: only the address's path is written down.
            fb_slow_down(30, 'error ' . (int)$x['code'] . (isset($x['error_subcode']) ? '/' . (int)$x['error_subcode'] : '') . ' on ' . $method . ' ' . parse_url($url, PHP_URL_PATH));
            throw FacebookError::refused('Facebook is limiting how often this app can ask right now. Wait about 30 minutes, then try again.');
        }
        throw FacebookError::refused('Facebook: ' . mb_substr((string)($x['error_user_msg'] ?? $x['message'] ?? 'unknown error'), 0, 400));
    }
    return $data;
}
/** Too many calls: reading from Facebook in the background (Auto Reply, results, Page pictures) waits, so what people send still goes. */
function fb_slow_down(int $minutes, string $why = 'usage over 85%'): void
{
    if (fb_resting() && $minutes <= 5) return;
    // Asked again soon after the last pause: wait twice as long each time (30, 60, 120, at most 240 minutes).
    $n = setting('fb_rest_at') > now(-2 * 3600) ? min(3, (int)setting('fb_rest_n') + 1) : 0;
    $minutes = min(240, $minutes * 2 ** $n);
    try { set_setting('fb_rest_until', now($minutes * 60)); set_setting('fb_rest_at', now()); set_setting('fb_rest_n', (string)$n); } catch (Throwable) {}
    error_log("Facebook asked to slow down ($why): background reading paused for $minutes minutes.");
}
function fb_resting(): bool { return setting('fb_rest_until') > now(); }
/** Over 85% of an allowance used: pause background reading for a while. */
function fb_watch_usage(array $headers): void
{
    $top = 0; $wait = 0;
    foreach ($headers as $h) {
        $d = json_decode($h, true);
        if (!is_array($d)) continue;
        // x-business-use-case-usage nests lists of numbers under each id; the others are flat.
        array_walk_recursive($d, function ($v, $k) use (&$top, &$wait) {
            if (in_array($k, ['call_count', 'total_cputime', 'total_time', 'acc_id_util_pct'], true)) $top = max($top, (int)$v);
            if ($k === 'estimated_time_to_regain_access') $wait = max($wait, (int)$v);
        });
    }
    if ($wait > 0) fb_slow_down(min(60, max(5, $wait)), "Facebook says wait $wait minutes");
    elseif ($top >= 85) fb_slow_down($top >= 95 ? 30 : 10, "usage at $top%");
}
function fb_call(string $method, string $path, string $token, array $params = [], bool $video = false): array
{
    $params['access_token'] = $token;
    $params['appsecret_proof'] = hash_hmac('sha256', $token, cfg('fb_app_secret'));
    return fb_http($method, cfg($video ? 'fb_video_url' : 'fb_graph_url') . '/' . cfg('fb_version') . '/' . $path, $params);
}

function fb_login_url(string $state): string
{
    return cfg('fb_dialog_url') . '/' . cfg('fb_version') . '/dialog/oauth?' . http_build_query([
        'client_id' => cfg('fb_app_id'),
        'redirect_uri' => url('fb_callback.php'),
        'state' => $state,
        'scope' => 'pages_show_list,pages_read_engagement,pages_manage_posts,pages_read_user_content,pages_manage_engagement,publish_video' . (cfg('fb_ads') ? ',ads_management,pages_manage_ads' : ''),
    ]);
}

/** Turns the code Facebook sends back into a saved account with its Pages. */
function fb_connect(array $u, string $code): array
{
    $base = cfg('fb_graph_url') . '/' . cfg('fb_version') . '/oauth/access_token';
    $app = ['client_id' => cfg('fb_app_id'), 'client_secret' => cfg('fb_app_secret')];
    $short = fb_http('GET', $base, $app + ['redirect_uri' => url('fb_callback.php'), 'code' => $code]);
    $long = fb_http('GET', $base, $app + ['grant_type' => 'fb_exchange_token', 'fb_exchange_token' => $short['access_token']]);
    $token = $long['access_token'];
    $me = fb_call('GET', 'me', $token, ['fields' => 'id,name']);

    $exists = val('SELECT id FROM fb_accounts WHERE user_id=? AND fb_user_id=?', [$u['id'], $me['id']]);
    $count = (int)val('SELECT COUNT(*) FROM fb_accounts WHERE user_id=?', [$u['id']]);
    $max = (int)plan_of($u)['max_accounts'];
    if (!$exists && $count >= $max) throw new UserError("Your plan allows $max Facebook account" . ($max === 1 ? '' : 's') . '. Upgrade to connect more.');

    $pages = [];
    $after = null;
    do {
        $r = fb_call('GET', 'me/accounts', $token, array_filter(['fields' => 'id,name,access_token,tasks', 'limit' => 100, 'after' => $after]));
        foreach ($r['data'] ?? [] as $p) {
            if (empty($p['access_token'])) continue;
            if (isset($p['tasks']) && !in_array('CREATE_CONTENT', $p['tasks'], true)) continue;
            $pages[$p['id']] = $p;
        }
        $after = isset($r['paging']['next']) ? ($r['paging']['cursors']['after'] ?? null) : null;
    } while ($after && count($pages) < 5000);

    $ads = [];
    if (cfg('fb_ads')) {
        $r = fb_call('GET', 'me/adaccounts', $token, ['fields' => 'id,name,account_status', 'limit' => 100]);
        foreach ($r['data'] ?? [] as $a) if ((int)($a['account_status'] ?? 1) === 1) $ads[$a['id']] = $a['name'];
    }
    $expires = isset($long['expires_in']) ? now((int)$long['expires_in']) : null;
    db()->beginTransaction();
    q('INSERT INTO fb_accounts (user_id,fb_user_id,name,token,token_expires,updated_at) VALUES (?,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE name=VALUES(name),token=VALUES(token),token_expires=VALUES(token_expires),updated_at=VALUES(updated_at)',
        [$u['id'], $me['id'], mb_substr($me['name'], 0, 190), encrypt($token), $expires, now()]);
    $accountId = (int)val('SELECT id FROM fb_accounts WHERE user_id=? AND fb_user_id=?', [$u['id'], $me['id']]);
    $chosen = val('SELECT ad_account FROM fb_accounts WHERE id=?', [$accountId]);
    if (!isset($ads[$chosen])) $chosen = array_key_first($ads);
    q('UPDATE fb_accounts SET ad_accounts=?, ad_account=? WHERE id=?', [json_encode($ads, JSON_UNESCAPED_UNICODE), $chosen, $accountId]);
    foreach ($pages as $p) {
        q('INSERT INTO fb_pages (user_id,account_id,fb_page_id,name,token) VALUES (?,?,?,?,?)
           ON DUPLICATE KEY UPDATE account_id=VALUES(account_id),name=VALUES(name),token=VALUES(token)',
            [$u['id'], $accountId, $p['id'], mb_substr($p['name'], 0, 190), encrypt($p['access_token'])]);
    }
    foreach (rows('SELECT id,fb_page_id FROM fb_pages WHERE account_id=?', [$accountId]) as $old) {
        if (!isset($pages[$old['fb_page_id']])) remove_page((int)$old['id']);
    }
    db()->commit();
    return ['name' => $me['name'], 'pages' => count($pages)];
}
function remove_page(int $id): void
{
    q("UPDATE targets SET status='cancelled', error='The Page was disconnected.', finished_at=? WHERE page_id=? AND status='pending'", [now(), $id]);
    q('DELETE FROM fb_pages WHERE id=?', [$id]);
}

/** Facebook often refuses a video upload for a moment ("There was a problem uploading your video").
    Tries twice more, 15 and 45 seconds later, before giving up with a clear next step. Nothing is on the Page until it works. */
function fb_again(callable $send)
{
    // Only a clear refusal: when Facebook didn't answer, the video may already be on the Page.
    $busy = fn(FacebookError $e) => $e->refused && (bool)preg_match('/problem uploading|try again|temporarily|timed? ?out|unexpected error|\(#(1|2|6000|351|352|390)\)/i', $e->getMessage());
    foreach ([5, 0] as $wait) {
        try { return $send(); } catch (FacebookError $e) {
            if (!$busy($e) || !$wait) throw $e;
            sleep($wait);
        }
    }
}

/** Uploads a video to a Page in 8 MB pieces (start, transfer, finish) and publishes it. Returns the video id. */
function fb_page_video(string $pageId, string $token, array $m, array $finish): string
{
    $size = (int)$m['size'];
    $s = fb_call('POST', "$pageId/videos", $token, ['upload_phase' => 'start', 'file_size' => $size], true);
    $session = (string)$s['upload_session_id'];
    $from = (int)$s['start_offset']; $to = (int)$s['end_offset'];
    $fh = fopen(media_path($m), 'rb');
    $tmp = tempnam(sys_get_temp_dir(), 'fbv');
    $report = $GLOBALS['fb_progress'] ?? null;
    unset($GLOBALS['fb_progress']);   // pieces report here, as a share of the whole file
    try {
        while ($from < $to) {
            fseek($fh, $from);
            file_put_contents($tmp, fread($fh, $to - $from));
            for ($try = 0; ; $try++) {
                try {
                    $r = fb_call('POST', "$pageId/videos", $token, ['upload_phase' => 'transfer', 'upload_session_id' => $session, 'start_offset' => $from,
                        'video_file_chunk' => new CURLFile($tmp, 'application/octet-stream', 'chunk')], true);
                    break;
                } catch (FacebookError $e) { if ($try >= 2) throw $e; sleep(3); }   // a piece can be sent again safely
            }
            [$from, $to] = [(int)$r['start_offset'], (int)$r['end_offset']];
            if ($report) $report(min(1, $from / max(1, $size)));
        }
    } finally { fclose($fh); @unlink($tmp); if ($report) $GLOBALS['fb_progress'] = $report; }
    fb_call('POST', "$pageId/videos", $token, ['upload_phase' => 'finish', 'upload_session_id' => $session] + $finish, true);
    return (string)$s['video_id'];
}

/** Sends the file to Facebook in one go, for Reels and video Stories. */
function fb_send_video(string $edge, string $pageId, string $token, array $m, array $finish = []): array
{
    $s = fb_call('POST', "$pageId/$edge", $token, ['upload_phase' => 'start']);
    fb_http('POST', $s['upload_url'], [],
        ["Authorization: OAuth $token", 'offset: 0', 'file_size: ' . $m['size'], 'Content-Type: application/octet-stream'], media_path($m));
    return fb_call('POST', "$pageId/$edge", $token, ['upload_phase' => 'finish', 'video_id' => $s['video_id']] + $finish) + ['video_id' => $s['video_id']];
}
function fb_photo(array $m): CURLFile { return new CURLFile(media_path($m), $m['mime'], $m['mime'] === 'image/png' ? 'photo.png' : 'photo.jpg'); }

/** Uploads a file to the ad account once and remembers it for the other Pages. */
function ad_media(array $m, string $act, string $token): string
{
    $saved = (string)val('SELECT fb_ref FROM media WHERE id=?', [$m['id']]);
    if (str_starts_with($saved, "$act:")) return substr($saved, strlen($act) + 1);
    if ($m['kind'] === 'photo') {
        $r = fb_call('POST', "$act/adimages", $token, ['filename' => fb_photo($m)]);
        $ref = (string)(reset($r['images'])['hash'] ?? '');
        if ($ref === '') throw FacebookError::refused('Facebook didn’t accept the picture.');
    } else {
        $ref = (string)fb_call('POST', "$act/advideos", $token, ['source' => new CURLFile(media_path($m), 'video/mp4', 'video.mp4')], true)['id'];
        for ($i = 0; ; $i++) {
            $st = fb_call('GET', $ref, $token, ['fields' => 'status'])['status']['video_status'] ?? 'ready';
            if ($st === 'ready') break;
            if ($st === 'error') throw FacebookError::refused('Facebook couldn’t process the video.');
            if ($i >= 100) throw FacebookError::refused('Facebook is still processing the video. Retry in a few minutes.');
            sleep(3);
        }
    }
    q('UPDATE media SET fb_ref=? WHERE id=?', ["$act:$ref", $m['id']]);
    return $ref;
}

/** The button as Facebook wants it in an ad-made post: it opens the post's own link (or calls the number). "No button" sends nothing. */
function fb_button(string $button, string $link, array $o = []): ?array
{
    if ($button === 'NO_BUTTON' || $button === '') return null;
    if ($button === 'LIKE_PAGE' || $button === 'FOLLOW_PAGE') return ['type' => 'LIKE_PAGE', 'value' => ['page' => $o['page_id'] ?? ''] + ($link !== '' ? ['link' => $link] : [])];
    if ($button === 'CALL_NOW') return ['type' => 'CALL_NOW', 'value' => ['link' => 'tel:' . ($o['phone'] ?? '')]];
    return ['type' => $button, 'value' => ['link' => $link]];
}

/** Carousels and button posts made through the ad account, then published on the Page. No ad runs and nothing is charged. */
function fb_publish_story(array $post, array $o, array $media, array $page, string $act, string $userToken, string $pageToken): string
{
    $ref = fn($m) => ad_media($m, $act, $userToken);
    $cta = fn($link) => fb_button($o['button'] ?? 'NO_BUTTON', $link, $o + ['page_id' => $page['fb_page_id']]);
    $card = fn($i, $hash, $extra = []) => array_filter(['link' => $o['cards'][$i]['link'] ?: $post['link'], 'name' => $o['cards'][$i]['title'], 'image_hash' => $hash, 'call_to_action' => $cta($o['cards'][$i]['link'] ?: $post['link'])]) + $extra;
    $link = ['link' => $post['link'], 'message' => $post['message']];
    $spec = match ($post['type']) {
        'vcta' => ['video_data' => ['video_id' => $ref($media[0]), 'image_hash' => $ref($media[1]), 'message' => $post['message'], 'title' => $o['title']] + array_filter(['call_to_action' => $cta($post['link'])])],
        'cta' => ['link_data' => $link + ['name' => $o['title']] + array_filter(['call_to_action' => $cta($post['link'])]) + ($media ? ['image_hash' => $ref($media[0])] : [])],
        'vcarousel' => ['link_data' => $link + ['multi_share_end_card' => false, 'multi_share_optimized' => false, 'child_attachments' => [
            $card(0, $ref($media[2]), ['video_id' => $ref($media[0])]), $card(1, $ref($media[1]))]]],
        'carousel' => ['link_data' => $link + ['multi_share_end_card' => false, 'multi_share_optimized' => false,
            'child_attachments' => array_map(fn($m, $i) => $card($i, $ref($m)), $media, array_keys($media))]],
    };
    try {
        $c = fb_call('POST', "$act/adcreatives", $userToken, ['name' => 'adstools post ' . $post['id'], 'object_story_spec' => json_encode(['page_id' => $page['fb_page_id']] + $spec, JSON_UNESCAPED_UNICODE)]);
    } catch (RuntimeException $e) {
        if (!str_contains($e->getMessage(), 'call_to_action')) throw $e;
        throw FacebookError::refused($e->getMessage() . ' [adstools sent: ' . ($cta($post['link'])['type'] ?? 'no button') . ', v2]');
    }
    // Facebook makes the post a little after the creative, longer when a video is in it: look again for up to 90 seconds.
    $story = '';
    for ($try = 0, $end = time() + 90; $story === '' && time() < $end; $try++) {
        if ($try) sleep(min(10, 2 + $try * 2));
        $r = fb_call('GET', $c['id'], $userToken, ['fields' => 'effective_object_story_id,object_story_id,status']);
        $story = (string)($r['effective_object_story_id'] ?? $r['object_story_id'] ?? '');
    }
    if ($story === '') {
        error_log("Creative {$c['id']}: no post after 90 seconds");
        throw FacebookError::refused('Facebook made the card but hasn’t made the post from it yet. Check the Page in a few minutes before you retry, so it doesn’t go out twice.');
    }
    fb_call('POST', $story, $pageToken, ['is_published' => 'true']);
    return $story;
}

/** Builds a full-screen Instant Experience on the Page, then shares its link. */
function fb_instant_experience(array $post, array $o, array $media, string $id, string $token): array
{
    $el = fn($kind, $data) => fb_call('POST', "$id/canvas_elements", $token, [$kind => json_encode($data, JSON_UNESCAPED_UNICODE)])['id'];
    $text = fn($t, $size) => $el('canvas_text', ['rich_text' => ['plain_text' => $t], 'font_size' => $size, 'text_color' => 'FF222222', 'text_alignment' => 'LEFT', 'top_padding' => 16, 'bottom_padding' => 8]);
    $body = [];
    foreach ($media as $i => $m) {
        if ($m['kind'] === 'video') {
            // A video plays inside the full-screen page: it goes up to the Page unpublished, then into the page.
            $vid = fb_again(fn() => fb_page_video($id, $token, $m, ['published' => 'false']));
            $body[] = $el('canvas_video', ['video_id' => $vid]);
        } else {
            $photo = fb_call('POST', "$id/photos", $token, ['source' => fb_photo($m), 'published' => 'false'])['id'];
            $body[] = $el('canvas_photo', ['photo_id' => $photo, 'style' => 'FIT_TO_WIDTH', 'open_url_action' => ['url' => $post['link']]]);
        }
        if ($i === 0 && $o['title'] !== '') $body[] = $text($o['title'], 28);
        if ($i === 0 && $o['body'] !== '') $body[] = $text($o['body'], 17);
    }
    if ($o['button'] !== 'NO_BUTTON') {
    $button = $el('canvas_button', ['rich_text' => ['plain_text' => BUTTONS[$o['button']] ?? 'Learn more'], 'button_style' => 'BUTTON_FILLED', 'button_color' => 'FF1877F2', 'text_color' => 'FFFFFFFF', 'open_url_action' => ['url' => $post['link']]]);
    $body[] = $el('canvas_footer', ['child_elements' => [$button]]);
    }
    $c = fb_call('POST', "$id/canvases", $token, ['name' => 'adstools post ' . $post['id'], 'background_color' => 'FFFFFFFF', 'body_element_ids' => json_encode($body), 'is_published' => 'true']);
    $link = fb_call('GET', $c['id'], $token, ['fields' => 'canvas_link'])['canvas_link'] ?? '';
    if ($link === '') throw FacebookError::refused('Facebook didn’t finish the Instant Experience.');
    return ['link' => $link];
}

/** Sends one post to one Page and returns Facebook's id for it. */
function fb_publish(array $post, array $media, array $page, array $account): string
{
    $token = decrypt($page['token']);
    $id = $page['fb_page_id'];
    $o = json_decode($post['options'] ?? '', true) ?: [];
    foreach ($media as $m) {
        if (!is_file(media_path($m))) throw new UserError('The uploaded file is no longer on the server. Create the post again.');
    }
    if ((NEEDS[$post['type']] ?? '') === 'can_carousel') {
        // Without a link of its own, the post opens the Page it is on.
        if ($post['link'] === '') $post['link'] = "https://www.facebook.com/$id";
        foreach ($o['cards'] ?? [] as $i => $c) if ($c['link'] === '') $o['cards'][$i]['link'] = $post['link'];
    }
    if ($post['type'] === 'ie') {
        $post = fb_instant_experience($post, $o, $media, $id, $token) + $post;
        // The post in the feed shows one picture: the first photo, or a still from the first video.
        $pic = array_values(array_filter($media, fn($m) => $m['kind'] === 'photo'))[0] ?? null;
        if (!$pic) {
            video_still($media[0]);
            if (!is_file(media_path($media[0]) . '.jpg')) throw new UserError('This full-screen page has only videos, and the server can’t take a picture from them for the post. Add a photo too.');
            $pic = ['path' => $media[0]['path'] . '.jpg', 'kind' => 'photo', 'mime' => 'image/jpeg', 'size' => filesize(media_path($media[0]) . '.jpg')] + $media[0];
        }
        $media = [$pic];
        $post['type'] = 'cta';   // shared like a link with a picture and a button
    }
    $act = cfg('fb_ads') ? (string)$account['ad_account'] : '';
    $button = $o['button'] ?? 'NO_BUTTON';
    $noAds = 'Facebook adds buttons only to posts made through your ad account, and that isn’t possible now';
    if (in_array($post['type'], ['carousel', 'vcarousel', 'cta', 'vcta'], true) && $act !== '') {
        try {
            return fb_publish_story($post, $o, $media, $page, $act, decrypt($account['token']), $token);
        } catch (FacebookError $e) {
            // Facebook refuses ad-made posts while the app is in Development mode. Without a button, the same thing goes
            // as a normal Page post. With one, it stops and says why: the button is never dropped quietly.
            if (!preg_match('/development mode|must be in public|ad account.*(disabled|closed)/i', $e->getMessage())) throw $e;
            set_setting('fb_ads_refused', now());
            if ($button !== 'NO_BUTTON') throw FacebookError::refused("$noAds (" . $e->getMessage() . '). Choose No button, or send it again once the Meta app is Live.');
        }
    } elseif (in_array($post['type'], ['carousel', 'vcarousel', 'cta', 'vcta'], true) && $button !== 'NO_BUTTON') {
        throw FacebookError::refused("$noAds: no ad account is chosen for this Facebook account. Choose one on the Pages page, or choose No button.");
    }
    switch ($post['type']) {
        case 'text':
            return fb_call('POST', "$id/feed", $token, array_filter(['message' => $post['message'], 'link' => $post['link']], 'strlen'))['id'];

        case 'photo':
            if (count($media) === 1) {
                $r = fb_call('POST', "$id/photos", $token, ['source' => fb_photo($media[0]), 'caption' => $post['message']]);
                return $r['post_id'] ?? $r['id'];
            }
            $feed = ['message' => $post['message']];
            foreach ($media as $i => $m) {
                $r = fb_call('POST', "$id/photos", $token, ['source' => fb_photo($m), 'published' => 'false']);
                $feed["attached_media[$i]"] = json_encode(['media_fbid' => $r['id']]);
            }
            return fb_call('POST', "$id/feed", $token, $feed)['id'];

        case 'carousel':
            // An ordinary Page post: Facebook refuses facebook.com links on cards ("not eligible for Carousel"), so say it first.
            foreach ($o['cards'] ?? [] as $i => $c) if (is_facebook_link((string)$c['link'])) throw FacebookError::refused('Card ' . ($i + 1) . ': ' . CARD_LINK_WHY);
            // Facebook fetches each picture from card.php.
            $cards = array_map(fn($m, $i) => ['link' => $o['cards'][$i]['link'], 'name' => $o['cards'][$i]['title'], 'picture' => url('card.php?f=' . $m['path'])], $media, array_keys($media));
            return fb_call('POST', "$id/feed", $token, ['message' => $post['message'], 'link' => $post['link'],
                'child_attachments' => json_encode($cards, JSON_UNESCAPED_UNICODE), 'multi_share_end_card' => 'false', 'multi_share_optimized' => 'false'])['id'];

        case 'cta':
            $f = ['message' => $post['message'], 'link' => $post['link']];   // an ordinary Page post: no button is sent
            $own = $f;
            if ($o['title'] !== '') $own['name'] = $o['title'];
            if ($media) $own['thumbnail'] = fb_photo($media[0]);
            if ($own === $f) return fb_call('POST', "$id/feed", $token, $f)['id'];
            try { return fb_call('POST', "$id/feed", $token, $own)['id']; }
            catch (FacebookError $e) {
                // Facebook lets only the website's owner (a Page with that domain verified) set the picture and headline of a link.
                // Then the post goes with Facebook's own preview of the website, and the post history says so.
                if (!preg_match('/only owners of the url/i', $e->getMessage())) throw $e;
                $GLOBALS['fb_note'] = 'Posted with the website’s own picture and title: Facebook lets only the owner of a website (its domain verified for the Page) change them.';
                return fb_call('POST', "$id/feed", $token, $f)['id'];
            }

        case 'vcta':
            $v = array_values(array_filter($media, fn($m) => $m['kind'] === 'video'))[0] ?? null;
            if (!$v) throw new UserError('Add a video.');
            // An ordinary Page video, without a button (a button needs the ad account, above). The link goes in the text.
            $finish = ['description' => trim($post['message'] . ($post['link'] !== '' && !str_contains($post['message'], $post['link']) ? "\n\n" . $post['link'] : ''))] + ($o['title'] !== '' ? ['title' => $o['title']] : []);
            return fb_again(fn() => fb_page_video($id, $token, $v, $finish));

        case 'vcarousel':
            // Without the ad account Facebook can't put a playing video in a card, and refuses the facebook.com link a card
            // would need to open it. Stop before anything is uploaded, with the reason.
            throw FacebookError::refused(VCAROUSEL_NEEDS_ADS);
            // Files are [video, photo for card 2, still of the video]. Card 1 shows the still and opens the video on the Page.
            [$v, $photo, $still] = [$media[0], $media[1] ?? null, $media[2] ?? null];
            if (!$still) video_still($v);
            $c = fn($i) => $o['cards'][$i] ?? ['link' => $post['link'], 'title' => ''];
            $vid = fb_again(fn() => fb_page_video($id, $token, $v, ['published' => 'false', 'description' => $c(0)['title'] ?: $post['message']]));
            $cards = [array_filter(['link' => "https://www.facebook.com/$id/videos/$vid/", 'name' => $c(0)['title'], 'picture' => url('card.php?f=' . ($still ?? $v)['path'])], 'strlen')];
            if ($photo) $cards[] = array_filter(['link' => $c(1)['link'] ?: $post['link'], 'name' => $c(1)['title'], 'picture' => url('card.php?f=' . $photo['path'])], 'strlen');
            return fb_call('POST', "$id/feed", $token, ['message' => $post['message'], 'link' => $post['link'],
                'child_attachments' => json_encode($cards, JSON_UNESCAPED_UNICODE), 'multi_share_end_card' => 'false', 'multi_share_optimized' => 'false'])['id'];

        case 'video':
            // Straight to the Page, in pieces, with the Page's own token: the quickest and surest way Facebook offers.
            $m = $media[0];
            return fb_again(fn() => fb_page_video($id, $token, $m, ['description' => $post['message']]));

        case 'reel':
            $v = $media[0];
            return (string)fb_again(fn() => fb_send_video('video_reels', $id, $token, $v, ['video_state' => 'PUBLISHED', 'description' => $post['message']])['video_id']);

        case 'story':
            if ($media[0]['kind'] === 'video') return (string)(fb_send_video('video_stories', $id, $token, $media[0])['post_id'] ?? '');
            $r = fb_call('POST', "$id/photos", $token, ['source' => fb_photo($media[0]), 'published' => 'false']);
            return (string)(fb_call('POST', "$id/photo_stories", $token, ['photo_id' => $r['id']])['post_id'] ?? '');
    }
    throw new UserError('Unknown post type.');
}
