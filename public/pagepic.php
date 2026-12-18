<?php
require __DIR__ . '/../app/bootstrap.php';
$u = require_user();
$page = row('SELECT * FROM fb_pages WHERE id=? AND user_id=?', [(int)query('id'), $u['id']]);
session_write_close();
header('Cache-Control: private, max-age=21600');
header('X-Content-Type-Options: nosniff');
$file = $page ? page_pic_file($page, false) : null;
if ($file) {
    header('Content-Type: ' . (new finfo(FILEINFO_MIME_TYPE))->file($file));
    header('Content-Length: ' . filesize($file));
    readfile($file);
    exit;
}
// No picture: the first letter on a color, like the rest of the site.
$name = $page['name'] ?? '?';
$bg = ['#6dc0b3', '#c3607f', '#c168d8', '#4f7fc6', '#e0a458'][($page['id'] ?? 0) % 5];
header('Content-Type: image/svg+xml');
header("Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'");
echo '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="', $bg, '"/><text x="40" y="53" font-family="system-ui,sans-serif" font-size="36" font-weight="700" text-anchor="middle" fill="#1d2024">', e(mb_strtoupper(mb_substr($name, 0, 1))), '</text></svg>';
