<?php
// Gives Facebook the pictures of a photo carousel. The address can't be guessed, and works only for that post type.
require __DIR__ . '/../app/bootstrap.php';
session_write_close();
$m = row("SELECT m.* FROM media m JOIN posts p ON p.id=m.post_id WHERE m.path=? AND m.kind='photo' AND p.type='carousel'", [query('f')]);
if (!$m || !is_file(media_path($m))) { http_response_code(404); exit('Not found.'); }
header('Content-Type: ' . $m['mime']);
header('Content-Length: ' . filesize(media_path($m)));
readfile(media_path($m));
