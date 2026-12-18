<?php
/** Everything that happens on a timer. Called every minute by cron/publish.php or public/cron.php. */
function run_worker(int $seconds): void
{
    $lock = fopen(sys_get_temp_dir() . '/adstools-' . substr(hash('sha256', __DIR__), 0, 12) . '.lock', 'c');
    if (!flock($lock, LOCK_EX | LOCK_NB)) return;   // the last run is still working
    set_setting('cron_last', now());
    try { record_server_stats(); } catch (Throwable $e) { error_log('Server stats: ' . $e->getMessage()); }
    housekeeping();
    foreach (rows("SELECT * FROM lives WHERE status='open' AND pid IS NOT NULL") as $l) {
        if (player_running($l)) continue;
        try { end_live($l); } catch (Throwable $ex) {
            error_log('Ending live: ' . $ex->getMessage());
            q("UPDATE lives SET status='ended' WHERE id=?", [$l['id']]);
        }
    }
    foreach (rows("SELECT id FROM targets WHERE comment_status='pending' AND comment_after<=? LIMIT 40", [now()]) as $t) send_first_comment((int)$t['id']);
    run_auto_replies();
    check_open_payments();
    refresh_stats();
    // Posts wait, rather than fail, while their function is switched off or their owner is blocked.
    $shut = array_filter(array_keys(POST_TYPES), fn($t) => feature_state($t) !== 'on');
    $skip = $shut ? ' AND (' . (setting('admin_try') === '1' ? 'u.is_admin=1' : '0') . ' OR p.type NOT IN (' . implode(',', array_fill(0, count($shut), '?')) . '))' : '';
    for ($end = time() + $seconds; time() < $end;) {
        $t = row("SELECT t.id FROM targets t JOIN posts p ON p.id=t.post_id JOIN users u ON u.id=p.user_id WHERE t.status='pending' AND t.run_at<=? AND u.blocked=0$skip ORDER BY t.run_at, t.id LIMIT 1", [now(), ...array_values($shut)]);
        if (!$t) break;
        $r = publish_target((int)$t['id']);
        if (PHP_SAPI === 'cli') echo gmdate('c') . " target {$t['id']}: {$r['status']}" . ($r['error'] ? " ({$r['error']})" : '') . "\n";
    }
}
function cron_key(): string { return substr(hash_hmac('sha256', 'cron', cfg('app_key')), 0, 40); }
