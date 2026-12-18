<?php
/* Closes the gift note. */
require __DIR__ . '/../app/bootstrap.php';
$u = require_user();
on_post(fn() => q("UPDATE users SET gift='' WHERE id=?", [$u['id']]));
$back = $_SERVER['HTTP_REFERER'] ?? '';
redirect(str_starts_with($back, cfg('base_url')) ? substr($back, strlen(rtrim(cfg('base_url'), '/')) + 1) : 'dashboard.php');
