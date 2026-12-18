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
function import_link(array $u, string $url): array
{
    if (!good_link($url)) throw new UserError('Links must start with https://');
    if (preg_match(SOCIAL_HOSTS, (string)parse_url($url, PHP_URL_HOST))) throw new UserError('This is a page on a social site, not a video file. Download your original video from that site and upload it here.');
    if (!array_filter(NEEDS, fn($col) => plan_of($u)[$col])) throw new UserError('Your plan doesn’t include photo or video posts. Upgrade to use them.');
    if ((int)val('SELECT COUNT(*) FROM media WHERE user_id=? AND post_id IS NULL', [$u['id']]) >= 100) throw new UserError('Too many unused uploads. Wait a day for them to clear, or finish a post first.');

    $path = bin2hex(random_bytes(20));
    $full = storage_dir() . '/' . $path;
    $max = (int)cfg('max_video_mb') * 1048576;
    try {
        $next = direct_link($url);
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
    $name = mb_substr(basename(rawurldecode((string)parse_url($url, PHP_URL_PATH))) ?: $p['host'], 0, 190);
    if (!mb_check_encoding($name, 'UTF-8')) $name = $p['host'];
    if ($convert) {
        rename($full, "$full.src");
        $cmd = escapeshellarg(cfg('ffmpeg')) . ' -y -v error -i ' . escapeshellarg("$full.src") . ' -vf ' . escapeshellarg("scale=w='min(1920,iw)':h='min(1920,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2")
            . ' -map 0:v:0 -map "0:a:0?" -c:v libx264 -preset veryfast -crf 21 -pix_fmt yuv420p -c:a aac -b:a 128k -ar 48000 -movflags +faststart -f mp4 ' . escapeshellarg($full);
        run_background("$cmd; r=\$?; rm -f " . escapeshellarg("$full.src") . '; [ $r = 0 ] && touch ' . escapeshellarg("$full.ok") . ' || touch ' . escapeshellarg("$full.bad"));
    }
    q('INSERT INTO media (user_id,kind,original_name,path,mime,size,received,ready,created_at) VALUES (?,?,?,?,?,?,?,?,?)', [$u['id'], $kind, $name, $path, $convert ? 'editing' : $mime, $got, $got, $convert ? 0 : 1, now()]);
    $id = (int)db()->lastInsertId();
    return ['id' => $id, 'kind' => $kind, 'name' => $name, 'ready' => !$convert, 'url' => url("media.php?id=$id")];
}
