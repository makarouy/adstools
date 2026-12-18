<?php
require __DIR__ . '/../app/bootstrap.php';
if (on_post(function () { $_SESSION = []; session_regenerate_id(true); })) redirect('dashboard.php');
redirect('login.php');
