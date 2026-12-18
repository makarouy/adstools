<?php
// Gives Facebook the pictures of a carousel: the photo itself, or a still from a video card. The address can't be guessed.
require __DIR__ . '/../app/bootstrap.php';
session_write_close();
$m = row("SELECT m.* FROM media m JOIN posts p ON p.id=m.post_id WHERE m.path=? AND p.type IN ('carousel','vcarousel')", [query('f')]);
$file = $m ? media_path($m) . ($m['kind'] === 'video' ? '.jpg' : '') : '';
if (!$m || !is_file($file)) { http_response_code(404); exit('Not found.'); }
header('Content-Type: ' . ($m['kind'] === 'video' ? 'image/jpeg' : $m['mime']));
header('Content-Length: ' . filesize($file));
readfile($file);
