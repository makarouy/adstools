<?php
// Run every minute: * * * * * php /path/to/adstools/cron/publish.php
if (PHP_SAPI !== 'cli') exit;
require __DIR__ . '/../app/bootstrap.php';
set_time_limit(0);
run_worker(240);
