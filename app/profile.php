<?php
/* Avatars and plan badges. People choose from the drawn avatars below; there are no photo uploads. */

const AVATARS = 16;

/** One drawn avatar: background, skin, hair and clothes change with the number. */
function avatar_svg(int $n): string
{
    $bg = ['#6dc0b3', '#c3607f', '#c168d8', '#4f7fc6', '#e0a458', '#7a8794', '#5fa463', '#d9785b'][$n % 8];
    $skin = ['#f2c9a5', '#d8a27c', '#a8704d', '#7a4a30'][intdiv($n, 2) % 4];
    $hair = ['#2b2420', '#6b3e22', '#d7a64a', '#1d2024', '#a5492f'][$n % 5];
    $shirt = ['#2d3038', '#f3f4f6', '#3a4f7a', '#7a2f4a', '#24524b', '#5a3a78'][$n % 6];
    $style = intdiv($n, 4) % 4;
    $back = $style === 1 ? '<path d="M17 33c0-13 6-21 15-21s15 8 15 21v14H17z" fill="' . $hair . '"/>' : '';
    $top = match ($style) {
        0 => '<path d="M20 29c0-9 5-14 12-14s12 5 12 14c-3-4-8-6-12-6s-9 2-12 6z" fill="' . $hair . '"/>',
        1 => '<path d="M20 30c0-10 5-15 12-15s12 5 12 15c-2-5-6-8-12-8s-10 3-12 8z" fill="' . $hair . '"/>',
        2 => '<circle cx="32" cy="14" r="5.5" fill="' . $hair . '"/><path d="M20 29c0-9 5-14 12-14s12 5 12 14c-3-4-8-6-12-6s-9 2-12 6z" fill="' . $hair . '"/>',
        default => '<path d="M19 27c0-8 6-13 13-13s13 5 13 13z" fill="' . $shirt . '"/><rect x="31" y="24" width="18" height="4.5" rx="2.2" fill="' . $shirt . '"/>',
    };
    return '<svg class="av" viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" fill="' . $bg . '"/>' . $back
        . '<path d="M11 66c2-13 10-19 21-19s19 6 21 19z" fill="' . $shirt . '"/><rect x="28" y="38" width="8" height="11" rx="3" fill="' . $skin . '"/><circle cx="32" cy="30" r="12" fill="' . $skin . '"/>' . $top
        . '<circle cx="27.5" cy="31" r="1.6" fill="#1d2024"/><circle cx="36.5" cy="31" r="1.6" fill="#1d2024"/><path d="M28.5 36q3.5 2.6 7 0" fill="none" stroke="#1d2024" stroke-width="1.6" stroke-linecap="round"/></svg>';
}
/** The avatar a person chose, or one picked from their email when they haven't chosen. */
function avatar_no(array $u): int
{
    $a = (int)($u['avatar'] ?? 0);
    return $a >= 1 && $a <= AVATARS ? $a - 1 : crc32(mb_strtolower($u['email'] ?? '')) % AVATARS;
}
function avatar(array $u, string $class = 'avatar'): string { return '<span class="' . $class . '">' . avatar_svg(avatar_no($u)) . '</span>'; }

/** The plan someone is on now, as a small colored label. Free plans are gray. */
function plan_badge(array $u): string
{
    $on = $u['plan_until'] && $u['plan_until'] > now();
    $id = $on ? (int)$u['plan_id'] : 1;
    $name = (string)val('SELECT name FROM plans WHERE id=?', [$id]);
    return '<span class="planbadge ' . plan_tier($id) . '">' . ($id === 1 ? '' : icon('star')) . e($name) . '</span>';
}

/* ---- Page profile pictures ---- */
/** A Page's picture, served by this site so it keeps working after Facebook's own picture links expire. */
function page_pic(?int $id, string $name, string $class = 'pagepic'): string
{
    if (!$id) return '<span class="' . $class . ' none" aria-hidden="true">' . e(mb_strtoupper(mb_substr($name, 0, 1))) . '</span>';
    return '<img class="' . $class . '" src="' . e(url('pagepic.php?id=' . $id)) . '" alt="" loading="lazy" width="40" height="40">';
}
function page_pic_dir(): string { return storage_dir() . '/pagepics'; }
/** The timer job refreshes a few old or missing Page pictures each minute. */
function refresh_page_pics(int $max = 8): void
{
    foreach (rows('SELECT * FROM fb_pages ORDER BY id') as $p) {
        if ($max <= 0 || fb_resting()) return;
        $f = page_pic_dir() . "/{$p['id']}.img";
        if (is_file($f) && filemtime($f) > time() - 86400) continue;
        $t = page_pic_dir() . "/{$p['id']}.tried";
        if (is_file($t) && filemtime($t) > time() - 3600) continue;
        page_pic_file($p);
        $max--;
    }
}

/** Fetches the picture from Facebook at most once a day for each Page. Returns the saved file, or null. */
function page_pic_file(array $page, bool $fetch = true): ?string
{
    $dir = page_pic_dir();
    if (!is_dir($dir)) @mkdir($dir, 0755, true);
    $file = "$dir/{$page['id']}.img";
    $tried = "$dir/{$page['id']}.tried";
    if (is_file($file) && filemtime($file) > time() - 86400) return $file;
    if (!$fetch) return is_file($file) ? $file : null;   // web pages never wait for Facebook; the timer job refreshes
    if (is_file($tried) && filemtime($tried) > time() - 3600) return is_file($file) ? $file : null;   // a failed look waits an hour
    @touch($tried);
    try {
        $r = fb_call('GET', $page['fb_page_id'] . '/picture', decrypt($page['token']), ['redirect' => 0, 'type' => 'large']);
        $src = (string)($r['data']['url'] ?? '');
        if (!preg_match('~^https?://~i', $src) || !empty($r['data']['is_silhouette'])) return is_file($file) ? $file : null;
        $ch = curl_init($src);
        $data = '';
        curl_setopt_array($ch, [CURLOPT_PROTOCOLS => CURLPROTO_HTTP | CURLPROTO_HTTPS, CURLOPT_FOLLOWLOCATION => true, CURLOPT_MAXREDIRS => 3, CURLOPT_TIMEOUT => 15, CURLOPT_CONNECTTIMEOUT => 8, CURLOPT_IPRESOLVE => CURL_IPRESOLVE_V4,
            CURLOPT_WRITEFUNCTION => function ($c, $chunk) use (&$data) { $data .= $chunk; return strlen($data) > 3 * 1048576 ? 0 : strlen($chunk); }]);
        curl_exec($ch);
        curl_close($ch);
        $type = $data !== '' ? (new finfo(FILEINFO_MIME_TYPE))->buffer($data) : '';
        if (!in_array($type, ['image/jpeg', 'image/png', 'image/webp', 'image/gif'], true)) return is_file($file) ? $file : null;
        file_put_contents("$file.part", $data);
        rename("$file.part", $file);
        @unlink($tried);
        return $file;
    } catch (Throwable $ex) {
        error_log('Page picture: ' . $ex->getMessage());
        return is_file($file) ? $file : null;
    }
}
