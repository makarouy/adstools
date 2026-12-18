<?php
// The Khmer word list for scripts. Cached by the browser; the address changes when the list does.
const NO_SESSION = true;
require __DIR__ . '/../app/bootstrap.php';
header('Content-Type: text/javascript; charset=utf-8');
header('Cache-Control: public, max-age=31536000, immutable');
$l = lang_list();
$js = ['exact' => $l['exact'], 'pats' => array_map(fn($p) => [str_replace(['\\/'], ['/'], $p[0]), $p[1]], $l['pats'])];
echo 'window.LANG_KM=', json_encode($js, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), ';';
