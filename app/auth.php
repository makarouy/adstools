<?php
function user(): ?array
{
    static $u = false;
    if ($u !== false) return $u;
    $u = null;
    if (!empty($_SESSION['uid'])) {
        $found = row('SELECT * FROM users WHERE id=?', [$_SESSION['uid']]);
        // Changing the password raises session_version, which signs out every other device.
        if ($found && !$found['blocked'] && (int)$found['session_version'] === (int)($_SESSION['ver'] ?? 0)) $u = $found;
        if ($u && (!$u['last_seen'] || $u['last_seen'] < now(-300))) q('UPDATE users SET last_seen=? WHERE id=?', [now(), $u['id']]);
    }
    return $u;
}
function require_user(): array
{
    $u = user() ?? redirect('login.php');
    if (cfg('closed') && !$u['is_admin']) closed_page();
    return $u;
}
function closed_page(): never
{
    http_response_code(503);
    header('Retry-After: 3600');
    page_top('Maintenance');
    echo '<h1>Back soon</h1><p>', nl2br(e(cfg('closed_message'))), '</p>';
    if (cfg('support_email')) echo '<p class="muted">', e(cfg('support_email')), '</p>';
    page_bottom();
    exit;
}
function require_admin(): array
{
    $u = require_user();
    if (!$u['is_admin']) { http_response_code(404); exit('Page not found.'); }
    return $u;
}
function sign_in(array $u): void
{
    session_regenerate_id(true);
    $_SESSION = ['uid' => (int)$u['id'], 'ver' => (int)$u['session_version']];
}

function csrf(): string { return $_SESSION['csrf'] ??= bin2hex(random_bytes(16)); }
function csrf_field(): string { return '<input type="hidden" name="csrf" value="' . csrf() . '">'; }
function check_csrf(): void
{
    $given = $_SERVER['HTTP_X_CSRF'] ?? ($_POST['csrf'] ?? '');
    if (!is_string($given) || !hash_equals(csrf(), $given)) throw new UserError('This page was open too long. Reload it and try again.');
}

/** Slows down guessing: at most $perEmail tries per email and $perIp per address in 15 minutes. */
function throttle(string $action, string $email, int $perEmail, int $perIp): void
{
    $ip = $_SERVER['REMOTE_ADDR'] ?? '';
    $since = now(-900);
    $byEmail = val('SELECT COUNT(*) FROM login_attempts WHERE action=? AND email=? AND created_at>?', [$action, $email, $since]);
    $byIp = val('SELECT COUNT(*) FROM login_attempts WHERE action=? AND ip=? AND created_at>?', [$action, $ip, $since]);
    if ($byEmail >= $perEmail || $byIp >= $perIp) throw new UserError('Too many tries. Wait 15 minutes, then try again.');
    q('INSERT INTO login_attempts (action,email,ip,created_at) VALUES (?,?,?,?)', [$action, $email, $ip, now()]);
}

function check_password_rules(string $pw): void
{
    if (mb_strlen($pw) < 8) throw new UserError('Use a password with at least 8 characters.');
    if (strlen($pw) > 72) throw new UserError('Use a shorter password (72 characters at most).');
}

/** The plan that applies right now, with this person's own limits. A plan that has run out falls back to Basic. */
function plan_of(array $u): array
{
    $id = ($u['plan_until'] && $u['plan_until'] > now()) ? $u['plan_id'] : 1;
    $p = row('SELECT * FROM plans WHERE id=?', [$id]);
    foreach (['max_accounts', 'daily_posts'] as $k) if ($u[$k] !== null) $p[$k] = $u[$k];
    if (!feature_on('schedule', $u)) $p['can_schedule'] = 0;
    return $p;
}
function posts_today(int $userId): int
{
    return (int)val("SELECT COUNT(*) FROM targets t JOIN posts p ON p.id=t.post_id WHERE p.user_id=? AND p.created_at>? AND t.status<>'cancelled'", [$userId, now(-86400)]);
}
