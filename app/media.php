<?php
/* Video editing, the image library, and playing a video to Facebook Live. */

function can_exec(): bool { return function_exists('exec') && !in_array('exec', array_map('trim', explode(',', (string)ini_get('disable_functions'))), true); }
function ffmpeg_ok(): bool { return can_exec() && (string)cfg('ffmpeg') !== ''; }
function find_ffmpeg(): string
{
    if (!can_exec()) return '';
    foreach (['ffmpeg', '/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg'] as $f) {
        $out = [];
        exec(escapeshellarg($f) . ' -version 2>/dev/null', $out, $code);
        if ($code === 0 && str_starts_with($out[0] ?? '', 'ffmpeg version')) return $f;
    }
    return '';
}
/** Starts a command that keeps going after the page has loaded, and returns its process id. */
function run_background(string $cmd): int
{
    return (int)exec('nohup sh -c ' . escapeshellarg($cmd) . ' >/dev/null 2>&1 & echo $!');
}
function has_audio(string $path): bool
{
    $out = [];
    exec(escapeshellarg(cfg('ffmpeg')) . ' -hide_banner -i ' . escapeshellarg($path) . ' 2>&1', $out);
    return (bool)preg_grep('/Stream .*Audio:/', $out);
}

/** Cuts, crops and adds the text layer the Studio drew. The original upload stays as it is. */
function start_video_edit(array $u, array $in): int
{
    if (!ffmpeg_ok()) throw new UserError('Video editing isn’t available on this hosting.');
    $find = fn($id, $kind) => row('SELECT * FROM media WHERE id=? AND user_id=? AND kind=? AND ready=1 AND post_id IS NULL', [(int)$id, $u['id'], $kind]);
    $num = fn($k, $min, $max) => max($min, min($max, (float)(is_scalar($in[$k] ?? null) ? $in[$k] : 0)));
    $m = $find($in['id'] ?? 0, 'video');
    if (!$m) throw new UserError('Add the video again.');
    $layer = !empty($in['overlay']) ? $find($in['overlay'], 'photo') : null;
    if ((int)val("SELECT COUNT(*) FROM media WHERE user_id=? AND mime='editing' AND created_at>?", [$u['id'], now(-1800)]) >= 2) throw new UserError('Two videos are being edited already. Wait for one to finish.');

    $start = $num('start', 0, 86400);
    $len = $num('end', 0, 86400) - $start;
    if ($len < 0.5) throw new UserError('The end must come after the start.');
    [$cx, $cy] = [$num('cx', 0, 0.99), $num('cy', 0, 0.99)];
    [$cw, $ch] = [$num('cw', 0.01, 1 - $cx), $num('ch', 0.01, 1 - $cy)];
    [$w, $h] = [2 * (int)($num('w', 64, 1920) / 2), 2 * (int)($num('h', 64, 1920) / 2)];
    $path = bin2hex(random_bytes(20));
    $full = storage_dir() . '/' . $path;
    $f = fn($n) => number_format($n, 5, '.', '');
    $filter = "[0:v]crop=iw*{$f($cw)}:ih*{$f($ch)}:iw*{$f($cx)}:ih*{$f($cy)},scale=$w:$h,setsar=1[v0]" . ($layer ? ";[1:v]scale={$w}:{$h}[o];[v0][o]overlay=0:0[v]" : ';[v0]null[v]');
    $cmd = escapeshellarg(cfg('ffmpeg')) . " -y -v error -ss {$f($start)} -i " . escapeshellarg(media_path($m)) . ($layer ? ' -i ' . escapeshellarg(media_path($layer)) : '')
        . ' -t ' . $f($len) . ' -filter_complex ' . escapeshellarg($filter) . ' -map "[v]" ' . (empty($in['mute']) ? '-map "0:a?" -c:a aac -b:a 128k -ar 48000 ' : '-an ')
        . '-c:v libx264 -preset veryfast -crf 21 -pix_fmt yuv420p -movflags +faststart -f mp4 ' . escapeshellarg($full);
    q("INSERT INTO media (user_id,kind,original_name,path,mime,size,created_at) VALUES (?,'video',?,?,'editing',0,?)", [$u['id'], $m['original_name'], $path, now()]);
    $id = (int)db()->lastInsertId();
    run_background("$cmd && touch " . escapeshellarg("$full.ok") . ' || touch ' . escapeshellarg("$full.bad"));
    return $id;
}
function video_edit_status(array $u, int $id): array
{
    $m = row("SELECT * FROM media WHERE id=? AND user_id=? AND kind='video'", [$id, $u['id']]);
    if (!$m) throw new UserError('That edit no longer exists.');
    if ($m['ready']) return ['ready' => true, 'url' => url("media.php?id=$id")];
    $p = media_path($m);
    if (is_file("$p.ok")) {
        unlink("$p.ok");
        q("UPDATE media SET ready=1, mime='video/mp4', size=?, received=? WHERE id=?", [filesize($p), filesize($p), $id]);
        return ['ready' => true, 'url' => url("media.php?id=$id")];
    }
    if (is_file("$p.bad")) {
        delete_files([$m, ['path' => $m['path'] . '.bad']]);
        q('DELETE FROM media WHERE id=?', [$id]);
        throw new UserError('The video couldn’t be edited. Try a different cut, or another file.');
    }
    return ['ready' => false];
}

function library_add(array $u, int $id): array
{
    if ((int)val('SELECT COUNT(*) FROM library WHERE user_id=?', [$u['id']]) >= 500) throw new UserError('Your library is full (500 images). Delete some first.');
    $m = row("SELECT * FROM media WHERE id=? AND user_id=? AND kind='photo' AND ready=1 AND post_id IS NULL", [$id, $u['id']]);
    if (!$m) throw new UserError('The image didn’t finish uploading. Add it again.');
    db()->beginTransaction();
    q('INSERT INTO library (user_id,name,path,mime,created_at) VALUES (?,?,?,?,?)', [$u['id'], $m['original_name'], $m['path'], $m['mime'], now()]);
    $new = (int)db()->lastInsertId();
    q('DELETE FROM media WHERE id=?', [$id]);
    db()->commit();
    make_thumb(media_path($m));
    return ['id' => $new];
}
/** Saves a small copy next to the image, when the server can. */
function make_thumb(string $path): void
{
    $size = @getimagesize($path);
    if (!function_exists('imagecreatefromstring') || !$size || $size[0] * $size[1] > 40e6) return;
    $im = @imagecreatefromstring(file_get_contents($path));
    if (!$im) return;
    $w = min(400, $size[0]);
    $h = max(1, (int)round($size[1] * $w / $size[0]));
    $t = imagecreatetruecolor($w, $h);
    imagefill($t, 0, 0, imagecolorallocate($t, 255, 255, 255));
    imagecopyresampled($t, $im, 0, 0, 0, 0, $w, $h, $size[0], $size[1]);
    imagejpeg($t, "$path.t", 82);
}

/** Sends a file to the browser, including the part requests video players make. */
function send_file(string $path, string $mime): never
{
    $size = is_file($path) ? filesize($path) : 0;
    if (!$size) { http_response_code(404); exit('Not found.'); }
    [$from, $to] = [0, $size - 1];
    if (preg_match('/^bytes=(\d*)-(\d*)$/', $_SERVER['HTTP_RANGE'] ?? '', $r) && $r[1] . $r[2] !== '') {
        if ($r[1] === '') $from = max(0, $size - (int)$r[2]);
        else { $from = (int)$r[1]; if ($r[2] !== '') $to = min($to, (int)$r[2]); }
        if ($from > $to) { http_response_code(416); header("Content-Range: bytes */$size"); exit; }
        // A player that pauses keeps the connection open and would hold a web worker for minutes.
        // Send at most 2 MB per request; the player asks for the next part when it needs it.
        $to = min($to, $from + 2097151);
        http_response_code(206);
        header("Content-Range: bytes $from-$to/$size");
    }
    header("Content-Type: $mime");
    header('Accept-Ranges: bytes');
    header('Cache-Control: private, max-age=86400');
    header('Content-Length: ' . ($to - $from + 1));
    if (!isset($r) || !$r) set_time_limit(0); else set_time_limit(60);
    $f = fopen($path, 'rb');
    fseek($f, $from);
    for ($left = $to - $from + 1; $left > 0 && !feof($f) && !connection_aborted();) { $b = fread($f, min(1 << 20, $left)); echo $b; flush(); $left -= strlen($b); }
    exit;
}

/** Plays an uploaded video to Facebook Live from this server, on repeat until the time is up. */
function start_player(string $path, string $target, int $minutes): int
{
    $silent = has_audio($path) ? '' : ' -f lavfi -i anullsrc=r=44100:cl=stereo';
    return run_background('exec ' . escapeshellarg(cfg('ffmpeg')) . ' -v error -re -stream_loop -1 -i ' . escapeshellarg($path) . $silent . ' -t ' . $minutes * 60
        . ' -map 0:v:0 -map ' . ($silent ? '1' : '0') . ':a:0 -vf ' . escapeshellarg("scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,fps=30")
        . ' -c:v libx264 -preset veryfast -b:v 3000k -maxrate 3000k -bufsize 6000k -pix_fmt yuv420p -g 60 -c:a aac -b:a 128k -ar 44100 -f flv ' . escapeshellarg($target));
}
function player_running(array $l): bool
{
    if (!$l['pid'] || !can_exec()) return false;
    $out = [];
    exec('ps -p ' . (int)$l['pid'] . ' -o args= 2>/dev/null', $out);
    return str_contains($out[0] ?? '', $l['file']);   // process ids get reused, so check it is really ours
}
function stop_player(array $l): void { if (player_running($l)) exec('kill ' . (int)$l['pid']); }
function end_live(array $l): void
{
    stop_player($l);
    $token = val('SELECT token FROM fb_pages WHERE id=?', [$l['page_id']]);
    if ($token) fb_call('POST', $l['fb_live_id'], decrypt($token), ['end_live_video' => 'true']);
    if ($l['file']) delete_files([['path' => $l['file']]]);
    q("UPDATE lives SET status='ended', file=NULL, pid=NULL WHERE id=?", [$l['id']]);
}

/** Files the person added lately that are still on the server, newest first, each shown once. */
function recent_list(array $u): array
{
    $out = [];
    foreach (rows("SELECT * FROM media WHERE user_id=? AND ready=1 AND original_name NOT IN ('thumbnail.jpg','card-2.jpg','text.png') ORDER BY id DESC LIMIT 400", [$u['id']]) as $m) {
        $same = $m['kind'] . $m['size'] . $m['original_name'];
        if (isset($out[$same]) || !is_file(media_path($m))) continue;
        $out[$same] = ['id' => (int)$m['id'], 'kind' => $m['kind'], 'name' => $m['original_name'], 'url' => url("media.php?id={$m['id']}")];
        if (count($out) >= 60) break;
    }
    return array_values($out);
}
/** Makes a fresh copy of a recent file for a new post. The old post keeps its own. */
function recent_use(array $u, int $id): array
{
    $m = row('SELECT * FROM media WHERE id=? AND user_id=? AND ready=1', [$id, $u['id']]);
    if (!$m || !is_file(media_path($m))) throw new UserError('That file is no longer on the server. Upload it again.');
    if ((int)val('SELECT COUNT(*) FROM media WHERE user_id=? AND post_id IS NULL', [$u['id']]) >= 100) throw new UserError('Too many unused uploads. Wait a day for them to clear, or finish a post first.');
    $path = bin2hex(random_bytes(20));
    $to = storage_dir() . '/' . $path;
    // A hard link takes no extra disk space; copy where the server doesn't allow links.
    if (!@link(media_path($m), $to) && !@copy(media_path($m), $to)) throw new UserError('The server can’t save files right now.');
    q('INSERT INTO media (user_id,kind,original_name,path,mime,size,received,ready,created_at) VALUES (?,?,?,?,?,?,?,1,?)', [$u['id'], $m['kind'], $m['original_name'], $path, $m['mime'], $m['size'], $m['size'], now()]);
    $new = (int)db()->lastInsertId();
    return ['id' => $new, 'kind' => $m['kind'], 'name' => $m['original_name'], 'ready' => true, 'url' => url("media.php?id=$new")];
}

/** Removes a person with their streams, files and data. */
function delete_user(array $u): void
{
    foreach (rows("SELECT * FROM lives WHERE user_id=? AND status='open'", [$u['id']]) as $l) stop_player($l);
    $files = rows('SELECT path FROM media WHERE user_id=? UNION SELECT path FROM library WHERE user_id=? UNION SELECT CONCAT(path,\'.t\') FROM library WHERE user_id=? UNION SELECT file FROM lives WHERE user_id=? AND file IS NOT NULL', array_fill(0, 4, $u['id']));
    q('DELETE FROM users WHERE id=?', [$u['id']]);
    delete_files($files);
}


/** Remakes a video as plain H.264 + AAC MP4, the kind Facebook always takes. Used when Facebook keeps refusing the original.
    Returns the media row with its new size, or null when the server has no ffmpeg or the remake failed. */
function video_make_standard(array $m): ?array
{
    if (!ffmpeg_ok() || $m['kind'] !== 'video') return null;
    $src = media_path($m); $tmp = "$src.std.mp4";
    exec(escapeshellarg(cfg('ffmpeg')) . ' -y -v error -i ' . escapeshellarg($src) . ' -map 0:v:0 -map "0:a:0?" -c:v libx264 -preset veryfast -crf 22 -pix_fmt yuv420p'
        . ' -vf "scale=trunc(min(iw\\,1920)/2)*2:-2" -c:a aac -b:a 128k -ar 48000 -movflags +faststart ' . escapeshellarg($tmp) . ' 2>&1', $out, $code);
    if ($code !== 0 || !is_file($tmp) || filesize($tmp) < 1000) { @unlink($tmp); error_log('Video remake: ' . implode(' ', array_slice($out, -3))); return null; }
    rename($tmp, $src);
    clearstatcache(true, $src);
    q('UPDATE media SET size=?, received=?, fb_ref=NULL WHERE id=?', [filesize($src), filesize($src), $m['id']]);
    return ['size' => filesize($src), 'fb_ref' => null] + $m;
}
