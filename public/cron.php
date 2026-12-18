<?php
// For hosting that can only open a web address on a timer. The Admin page shows the full address.
require __DIR__ . '/../app/bootstrap.php';
session_write_close();
if (!hash_equals(cron_key(), query('key'))) { http_response_code(404); exit('Not found.'); }
ignore_user_abort(true);
set_time_limit(0);
run_worker(50);
echo 'ok';
