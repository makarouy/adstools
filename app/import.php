<?php
/* Adds a photo or video from a web link. The server fetches it, so only public web addresses are allowed. */

const SOCIAL_HOSTS = '/(^|\.)(youtube\.com|youtu\.be|tiktok\.com|facebook\.com|fb\.watch|fb\.com|instagram\.com|threads\.net|threads\.com|capcut\.com|x\.com|twitter\.com|douyin\.com)$/i';

/** Turns Dropbox and Google Drive sharing links into links to the file itself. */
function direct_link(string $url): string
{
    $host = strtolower((string)parse_url($url, PHP_URL_HOST));
    if (preg_match('/(^|\.)dropbox\.com$/', $host)) return preg_replace('/([?&])dl=0/', '$1dl=1', $url) . (str_contains($url, 'dl=') ? '' : (str_contains($url, '?') ? '&' : '?') . 'dl=1');
    if ($host === 'drive.google.com' && preg_match('~(?:/file/d/|[?&]id=)([\w-]{10,})~', $url, $m)) return "https://drive.usercontent.google.com/download?id={$m[1]}&export=download&confirm=t";
    return $url;
}
/** Refuses anything that isn't a public address, so a link can't reach into the server's own network. */
function public_ip(string $host): string
{
    $ips = gethostbynamel($host) ?: [];
    foreach ($ips as $ip) {
        $n = ip2long($ip);
        $shared = ($n & 0xFFC00000) === ip2long('100.64.0.0');
        if (!filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4 | FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) || $shared || ($n >> 28) === 14) throw new UserError('That link doesn’t lead to a public website.');
    }
    return $ips[0] ?? throw new UserError('That website can’t be found. Check the link.');
}
const FACEBOOK_HOSTS = '/(^|\.)(facebook\.com|fb\.watch|fb\.com)$/i';

/** The video's number in a Facebook link, or '' when the link must be opened first (fb.watch, share links). */
function facebook_video_id(string $url): string
{
    $path = (string)parse_url($url, PHP_URL_PATH);
    parse_str((string)parse_url($url, PHP_URL_QUERY), $qs);
    if (preg_match('~/(?:videos|reel|reels)/(?:[^/]+/)*?(\d{6,})~', $path, $m)) return $m[1];
    if (preg_match('~^/(?:watch/?|video\.php|story\.php)$~', $path) && preg_match('/^\d{6,}$/', (string)($qs['v'] ?? $qs['story_fbid'] ?? ''))) return (string)($qs['v'] ?? $qs['story_fbid']);
    return '';
}
/** Opens a short Facebook link (fb.watch, /share/v/...) just far enough to see where it leads. */
function facebook_follow(string $url): string
{
    for ($hop = 0; $hop < 4; $hop++) {
        $host = strtolower((string)parse_url($url, PHP_URL_HOST));
        if (!preg_match(FACEBOOK_HOSTS, $host) || strtolower((string)parse_url($url, PHP_URL_SCHEME)) !== 'https') break;
        if (facebook_video_id($url) !== '') return $url;
        $ip = public_ip($host);
        $ch = curl_init($url);
        curl_setopt_array($ch, [CURLOPT_NOBODY => true, CURLOPT_RETURNTRANSFER => true, CURLOPT_RESOLVE => ["$host:443:$ip"], CURLOPT_PROXY => '', CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
            CURLOPT_CONNECTTIMEOUT => 10, CURLOPT_TIMEOUT => 20, CURLOPT_IPRESOLVE => CURL_IPRESOLVE_V4, CURLOPT_USERAGENT => 'Mozilla/5.0 (compatible; adstools/1.0)']);
        curl_exec($ch);
        $to = (string)curl_getinfo($ch, CURLINFO_REDIRECT_URL);
        curl_close($ch);
        if ($to === '') break;
        $url = $to;
    }
    return $url;
}
/**
 * A Facebook video link becomes the MP4 file Facebook itself gives through the Graph API. Facebook's rule: a Page or
 * user access token can read any video whose privacy is public, whoever posted it. So adstools asks with the person's
 * own connected Pages and accounts, one after another, and takes the first answer with a file. Nothing else is tried:
 * no scraping of facebook.com, no other tokens. A private, deleted or restricted video gets Facebook's reason.
 */
function facebook_video_file(array $u, string $url): array
{
    $id = facebook_video_id($url) ?: facebook_video_id(facebook_follow($url));
    if ($id === '') throw new UserError('That Facebook link isn’t a video. Open the video on Facebook, copy its link (it has /videos/, /reel/ or watch?v= in it), and try again.');
    $tokens = [];
    foreach (rows('SELECT token FROM fb_pages WHERE user_id=? ORDER BY id', [$u['id']]) as $g) $tokens[] = decrypt($g['token']);
    foreach (rows('SELECT token FROM fb_accounts WHERE user_id=? ORDER BY id', [$u['id']]) as $a) $tokens[] = decrypt($a['token']);
    $tokens = array_slice(array_values(array_unique(array_filter($tokens))), 0, 12);
    if (!$tokens) throw new UserError('Connect a Facebook account first. adstools asks Facebook for the video with it.');
    $seen = false; $why = '';
    foreach ($tokens as $token) {
        try {
            $v = fb_call('GET', $id, $token, ['fields' => 'source,title,description,length']);
        } catch (FacebookError $ex) {
            if (str_contains($ex->getMessage(), 'limiting how often')) throw $ex;   // every token would get the same answer
            $why = $why ?: $ex->getMessage();
            continue;
        }
        $seen = true;
        if (empty($v['source'])) continue;   // another of their tokens may still get the file
        $name = trim((string)($v['title'] ?? '')) ?: trim(mb_substr((string)($v['description'] ?? ''), 0, 60)) ?: "Facebook video $id";
        // The caption is Facebook's own text for the video, kept exactly (Khmer, emojis, hashtags, line breaks); '' when it has none.
        $caption = mb_substr(rtrim((string)($v['description'] ?? '')), 0, 20000);
        return ['url' => (string)$v['source'], 'caption' => mb_check_encoding($caption, 'UTF-8') ? $caption : '', 'name' => str_replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|', "\r", "\n"], ' ', $name) . '.mp4'];
    }
    error_log("Facebook video $id: " . ($seen ? 'no file given' : $why));
    if ($seen) throw new UserError('Facebook found this video but didn’t give a file for it. It may still be processing, be a Live video, or its owner doesn’t allow downloads. Try again later, or upload the original.');
    throw new UserError('Facebook didn’t let adstools open this video. It may be private, only for some people, deleted, or the Meta app may not have access to other Pages’ videos yet.' . ($why !== '' ? ' (' . $why . ')' : ''));
}

function import_link(array $u, string $url): array
{
    if (!good_link($url)) throw new UserError('Links must start with https://');
    $fb = preg_match(FACEBOOK_HOSTS, (string)parse_url($url, PHP_URL_HOST)) ? facebook_video_file($u, $url) : null;
    if (!$fb && preg_match(SOCIAL_HOSTS, (string)parse_url($url, PHP_URL_HOST))) throw new UserError('This is a page on a social site, not a video file. Download your original video from that site and upload it here.');
    if (!array_filter(NEEDS, fn($col) => plan_of($u)[$col])) throw new UserError('Your plan doesn’t include photo or video posts. Upgrade to use them.');
    storage_guard();
    if ((int)val('SELECT COUNT(*) FROM media WHERE user_id=? AND post_id IS NULL', [$u['id']]) >= 100) throw new UserError('Too many unused uploads. Wait a day for them to clear, or finish a post first.');

    $path = bin2hex(random_bytes(20));
    $full = storage_dir() . '/' . $path;
    $max = (int)cfg('max_video_mb') * 1048576;
    try {
        $next = $fb ? $fb['url'] : direct_link($url);
        for ($hop = 0; ; $hop++) {
            $p = parse_url($next);
            $scheme = strtolower($p['scheme'] ?? '');
            $port = $p['port'] ?? ($scheme === 'https' ? 443 : 80);
            $test = in_array(($p['host'] ?? '') . ":$port", (array)cfg('import_test_hosts'), true);
            if (!in_array($scheme, ['http', 'https'], true) || empty($p['host']) || isset($p['user']) || (!$test && !in_array($port, [80, 443], true))) throw new UserError('That link can’t be used.');
            $ip = $test ? '127.0.0.1' : public_ip($p['host']);
            $out = fopen($full, 'wb');
            $got = 0;
            $ch = curl_init($next);
            curl_setopt_array($ch, [
                CURLOPT_RESOLVE => ["{$p['host']}:$port:$ip"],   // connect to the address that was just checked
                CURLOPT_PROXY => '', CURLOPT_PROTOCOLS => CURLPROTO_HTTP | CURLPROTO_HTTPS, CURLOPT_CONNECTTIMEOUT => 15, CURLOPT_IPRESOLVE => CURL_IPRESOLVE_V4, CURLOPT_TIMEOUT => 1800,
                CURLOPT_LOW_SPEED_LIMIT => 2000, CURLOPT_LOW_SPEED_TIME => 60, CURLOPT_USERAGENT => 'adstools/1.0',
                CURLOPT_WRITEFUNCTION => function ($c, $b) use ($out, &$got, $max) { $got += strlen($b); return $got > $max ? 0 : fwrite($out, $b); },
            ]);
            $ok = curl_exec($ch);
            [$code, $to] = [curl_getinfo($ch, CURLINFO_RESPONSE_CODE), curl_getinfo($ch, CURLINFO_REDIRECT_URL)];
            curl_close($ch);
            fclose($out);
            if ($got > $max) throw new UserError('That file is larger than ' . (int)cfg('max_video_mb') . ' MB.');
            if ($to && $code >= 300 && $code < 400) { if ($hop >= 5) throw new UserError('That link redirects too many times.'); $next = $to; continue; }
            if (!$ok) throw new UserError('The download stopped before it finished. Try again.');
            if ($code !== 200 || !$got) throw new UserError('That website didn’t give us the file' . ($code ? " (error $code)" : '') . '. Check that the link is public.');
            break;
        }
        $mime = (new finfo(FILEINFO_MIME_TYPE))->file($full);
        $kind = ['video/mp4' => 'video', 'video/quicktime' => 'video', 'video/webm' => 'video', 'image/jpeg' => 'photo', 'image/png' => 'photo'][$mime] ?? throw new UserError('That link opens a web page, not a video or photo file. Use a link that ends in .mp4, .mov, .jpg or .png, or a public Dropbox or Google Drive link.');
        if ($kind === 'photo' && $got > (int)cfg('max_photo_mb') * 1048576) throw new UserError('Photos can be up to ' . (int)cfg('max_photo_mb') . ' MB.');
        $convert = $mime === 'video/quicktime' || $mime === 'video/webm';
        if ($convert && !ffmpeg_ok()) throw new UserError('This hosting can only use MP4 videos.');
    } catch (Throwable $ex) {
        @unlink($full);
        throw $ex;
    }
    $name = mb_substr($fb ? $fb['name'] : (basename(rawurldecode((string)parse_url($url, PHP_URL_PATH))) ?: $p['host']), 0, 190);
    if (!mb_check_encoding($name, 'UTF-8')) $name = $p['host'];
    if ($convert) {
        rename($full, "$full.src");
        $cmd = ffmpeg_cmd(true) . ' -y -v error -i ' . escapeshellarg("$full.src") . ' -vf ' . escapeshellarg("scale=w='min(1920,iw)':h='min(1920,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2")
            . ' -map 0:v:0 -map "0:a:0?" -c:v libx264 -preset veryfast -crf 21 -pix_fmt yuv420p -c:a aac -b:a 128k -ar 48000 -movflags +faststart -f mp4 ' . escapeshellarg($full);
        run_background("$cmd; r=\$?; rm -f " . escapeshellarg("$full.src") . '; [ $r = 0 ] && touch ' . escapeshellarg("$full.ok") . ' || touch ' . escapeshellarg("$full.bad"));
    }
    q('INSERT INTO media (user_id,kind,original_name,path,mime,size,received,ready,created_at) VALUES (?,?,?,?,?,?,?,?,?)', [$u['id'], $kind, $name, $path, $convert ? 'editing' : $mime, $got, $got, $convert ? 0 : 1, now()]);
    $id = (int)db()->lastInsertId();
    return ['id' => $id, 'kind' => $kind, 'name' => $name, 'ready' => !$convert, 'url' => url("media.php?id=$id")] + ($fb ? ['caption' => $fb['caption']] : []);
}
