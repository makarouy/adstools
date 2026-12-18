<?php
require __DIR__ . '/../app/bootstrap.php';
$u = require_user();
$state = $_SESSION['fb_state'] ?? '';
unset($_SESSION['fb_state']);
try {
    if ($state === '' || !hash_equals($state, query('state'))) throw new UserError('The Facebook login expired. Try connecting again.');
    if (query('code') === '') throw new UserError('Facebook wasn’t connected because the request was cancelled.');
    $r = fb_connect($u, query('code'));
    flash("{$r['name']} is connected with " . plural($r['pages'], 'Page') . '.');
} catch (UserError $ex) {
    flash($ex->getMessage(), 'bad');
}
redirect('accounts.php');
