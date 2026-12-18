<?php
// The colors an admin chose, as a small stylesheet, and the site icon.
$c = preg_match('/^[0-9a-f]{6}$/i', $_GET['c'] ?? '') ? $_GET['c'] : '6dc0b3';
$rgb = array_map('hexdec', str_split($c, 2));
$lum = function (array $x) { $l = array_map(fn($v) => ($v /= 255) <= 0.04045 ? $v / 12.92 : (($v + 0.055) / 1.055) ** 2.4, $x); return 0.2126 * $l[0] + 0.7152 * $l[1] + 0.0722 * $l[2]; };
$ratio = fn($a, $b) => (max($lum($a), $lum($b)) + 0.05) / (min($lum($a), $lum($b)) + 0.05);
$mix = fn($a, $b, $t) => array_map(fn($x, $y) => (int)round($x + ($y - $x) * $t), $a, $b);
$hex = fn($x) => sprintf('#%02x%02x%02x', ...$x);
$on = fn($x) => $ratio($x, [255, 255, 255]) >= 4.5 ? '#ffffff' : '#1d2024';
header('Cache-Control: public, max-age=604800');
header('X-Content-Type-Options: nosniff');
if (isset($_GET['icon'])) {
    $n = htmlspecialchars(mb_strtoupper(mb_substr((string)($_GET['n'] ?? 'A'), 0, 1)), ENT_QUOTES);
    header('Content-Type: image/svg+xml');
    header("Content-Security-Policy: default-src 'none'");
    exit('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="11" fill="#' . $c . '"/><text x="16" y="23" font-family="system-ui,sans-serif" font-size="20" font-weight="700" text-anchor="middle" fill="' . $on($rgb) . "\">$n</text></svg>");
}
// Links and icons need enough contrast on the page, so the shade is moved until it has it.
$light = $rgb; for ($i = 0; $i < 20 && $ratio($light, [255, 255, 255]) < 4.6; $i++) $light = $mix($light, [0, 0, 0], 0.08);
$dark = $rgb; for ($i = 0; $i < 25 && $ratio($dark, [43, 46, 53]) < 5.2; $i++) $dark = $mix($dark, [255, 255, 255], 0.08);
$set = fn($text, $tint) => "--accent:{$GLOBALS['hex']($GLOBALS['rgb'])};--on:{$GLOBALS['on']($GLOBALS['rgb'])};--accent2:{$GLOBALS['hex']($GLOBALS['mix']($GLOBALS['rgb'], [0, 0, 0], 0.15))};--link:$text;--tint:$tint";
header('Content-Type: text/css');
$l = $set($hex($light), $hex($mix($rgb, [255, 255, 255], 0.9)));
$d = $set($hex($dark), $hex($mix($rgb, [43, 46, 53], 0.8)));
echo ":root{{$l}}[data-theme=dark]{{$d}}@media(prefers-color-scheme:dark){[data-theme=auto]{{$d}}}";
