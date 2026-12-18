<?php
// Run every minute: * * * * * php /path/to/adstools/cron/publish.php
if (PHP_SAPI !== 'cli') exit;
require __DIR__ . '/../app/bootstrap.php';
set_time_limit(0);
try { refresh_page_pics(); } catch (Throwable $e) { error_log('Page pictures: ' . $e->getMessage()); }
run_worker(240);
