<?php
/** Everything that happens on a timer. Called every minute by cron/publish.php or public/cron.php. */
function run_worker(int $seconds): void
{
    // A lock file made by another user (say a run by hand as root) can still be locked through a read-only handle.
    $lock = function (string $n) {
        $f = sys_get_temp_dir() . '/adstools-' . substr(hash('sha256', __DIR__), 0, 12) . "-$n.lock";
        $h = @fopen($f, 'c') ?: @fopen($f, 'r');
        if ($h) @chmod($f, 0666);
        return $h ?: fopen(storage_dir() . "/.lock-$n", 'c');
    };
    // Quick jobs run every minute in their own lane, so a big video going up never holds back
    // Auto Reply, first comments, payments or the Server page's numbers.
    $quick = $lock('quick');
    if (flock($quick, LOCK_EX | LOCK_NB)) {
        try { quick_jobs(); } finally { flock($quick, LOCK_UN); }
    }
    // Publishing: two lanes, so one long upload doesn't make every other post wait. Each post is
    // claimed before it is sent, so two lanes never send the same one.
    $lane = null;
    foreach (['send1', 'send2'] as $n) { $f = $lock($n); if (flock($f, LOCK_EX | LOCK_NB)) { $lane = $f; break; } }
    if (!$lane) return;   // both lanes are still working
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
/** The jobs that take seconds, not minutes. One failing never stops the others. */
function quick_jobs(): void
{
    $job = function (string $name, callable $f) { try { $f(); } catch (Throwable $e) { error_log("$name: " . $e->getMessage()); } };
    set_setting('cron_last', now());
    $job('Server stats', 'record_server_stats');
    $job('Housekeeping', 'housekeeping');
    $job('Live', function () {
        foreach (rows("SELECT * FROM lives WHERE status='open' AND pid IS NOT NULL") as $l) {
            if (player_running($l)) continue;
            try { end_live($l); } catch (Throwable $ex) {
                error_log('Ending live: ' . $ex->getMessage());
                q("UPDATE lives SET status='ended' WHERE id=?", [$l['id']]);
            }
        }
    });
    $job('First comments', function () { foreach (rows("SELECT id FROM targets WHERE comment_status='pending' AND comment_after<=? LIMIT 40", [now()]) as $t) send_first_comment((int)$t['id']); });
    $job('Payments', 'check_open_payments');
    $job('Storage', 'storage_tick');
    // Reading from Facebook can wait while Facebook asks apps to slow down (see fb_slow_down).
    if (!fb_resting()) {
        $job('Auto Reply', 'run_auto_replies');
        $job('Results', 'refresh_stats');
        $job('Page pictures', 'refresh_page_pics');
    }
}
function cron_key(): string { return substr(hash_hmac('sha256', 'cron', cfg('app_key')), 0, 40); }
