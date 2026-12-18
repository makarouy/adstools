<?php
require __DIR__ . '/../app/bootstrap.php';
$u = require_user();
session_write_close();
$m = row('SELECT * FROM media WHERE id=? AND user_id=? AND ready=1', [(int)query('id'), $u['id']]) ?? ['path' => 'none', 'mime' => 'text/plain'];
send_file(media_path($m), $m['mime']);
