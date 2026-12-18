<?php
require __DIR__ . '/../app/bootstrap.php';
$u = require_user();
session_write_close();
$i = row('SELECT * FROM library WHERE id=? AND user_id=?', [(int)query('id'), $u['id']]) ?? ['path' => 'none', 'mime' => 'text/plain'];
$p = media_path($i);
query('thumb') && is_file("$p.t") ? send_file("$p.t", 'image/jpeg') : send_file($p, $i['mime']);
