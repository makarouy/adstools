<?php
// Lets people add the site to their phone's home screen, where it opens like an app.
const NO_SESSION = true;
require __DIR__ . '/../app/bootstrap.php';
header('Content-Type: application/manifest+json');
header('Cache-Control: public, max-age=86400');
$icon = url('theme.php?icon=1&c=' . substr(cfg('accent'), 1) . '&n=' . rawurlencode(mb_substr(cfg('site_name'), 0, 1)));
echo json_encode(['name' => cfg('site_name'), 'short_name' => mb_substr(cfg('site_name'), 0, 12), 'start_url' => url('dashboard.php'), 'scope' => url(), 'display' => 'standalone',
    'background_color' => '#25272e', 'theme_color' => '#25272e', 'icons' => [['src' => $icon, 'sizes' => 'any', 'type' => 'image/svg+xml', 'purpose' => 'any']]], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
