<?php
/** Handles every form on the Admin page. Each change is written to the activity list. */
function admin_action(string $room, array $admin): void
{
    $do = input('do');
    $id = (int)input('id');
    $back = "admin.php?s=$room";
    need($admin, ROOM_PERM[$room] ?? 'roles');
    if ($room === 'users') need($admin, match ($do) {
        'gift', 'days', 'plan', 'discount', 'limits', 'bulk' => 'users_plans',
        'delete' => 'users_delete',
        'role' => 'roles',
        default => 'users_manage',
    });
    if ($room === 'roles') { admin_role_action($admin); redirect($back); }

    if ($do === 'save' && isset(setting_fields()[$room])) {
        $new = [];
        foreach (setting_fields()[$room] as $k => $f) { $v = clean_setting($k, $f); if ($v !== null && ($v !== (string)cfg($k) || !isset(saved_settings()["cfg.$k"]))) $new[$k] = $v; }
        if (($new['ffmpeg'] ?? '') !== '' && !preg_match('~^[\w./-]+$~', $new['ffmpeg'])) throw new UserError('The ffmpeg path can only have letters, numbers, dots, dashes and slashes.');
        foreach ($new as $k => $v) set_setting("cfg.$k", $v);
        if ($new) admin_log(ROOMS[$room] . ' changed: ' . implode(', ', array_map(fn($k) => setting_fields()[$room][$k][0], array_keys($new))));
        flash('Saved.');
    } elseif ($room === 'functions') {
        foreach (FEATURES as $k => $l) {
            $s = input("state_$k");
            if (!isset(FEATURE_STATES[$s])) continue;
            if ($s !== feature_state($k)) { set_setting("feature.$k", $s); admin_log("$l: " . FEATURE_STATES[$s]); }
            $n = mb_substr(input("note_$k"), 0, 200);
            if ($n !== setting("note.$k")) set_setting("note.$k", $n);
        }
        if (isset($_POST['admin_try']) !== (setting('admin_try') === '1')) { set_setting('admin_try', isset($_POST['admin_try']) ? '1' : ''); admin_log('Admins testing functions that are off: ' . (isset($_POST['admin_try']) ? 'yes' : 'no')); }
        flash('Functions saved.');
    } elseif ($room === 'storage') {
        need($admin, 'storage');
        if (preg_match('/^admin\.php\?s=storage(&[\w%=+.\-@]*)?$/', (string)input('back'))) $back = (string)input('back');
        if ($do === 'save') {
            $t = (int)input('trigger'); $g = (int)input('target');
            if ($t < 1 || $t > 99 || $g < 1 || $g > 99) throw new UserError('Use percentages from 1 to 99.');
            if ($g >= $t) throw new UserError('The target must be lower than the trigger, so cleanup has room to stop.');
            $types = array_values(array_intersect(array_keys(STORAGE_TYPES), (array)($_POST['types'] ?? [])));
            set_setting('storage_auto', input('auto') ? '1' : '0');
            set_setting('storage_trigger', (string)$t); set_setting('storage_target', (string)$g);
            set_setting('storage_types', $types ? implode(',', $types) : 'none');
            set_setting('storage_order', input('order') === 'largest' ? 'largest' : 'oldest');
            admin_log("Storage cleanup: " . (input('auto') ? 'on' : 'off') . ", $t% to $g%, " . ($types ? implode(', ', $types) : 'nothing') . ', ' . (input('order') === 'largest' ? 'largest' : 'oldest') . ' first');
            flash('Cleanup settings saved.');
        } elseif ($do === 'measure') {
            set_setting('storage_scan_now', '1');
            flash('The timer job measures the storage within a minute.');
        } elseif ($do === 'run') {
            set_setting('storage_run_now', '1');
            flash('Cleanup starts with the timer job within a minute. It runs in the background and stops at the target.');
        } elseif ($do === 'delete') {
            $ok = 0; $kept = [];
            foreach (array_slice((array)($_POST['ids'] ?? []), 0, 200) as $key) {
                if (!is_string($key) || !preg_match('/^(media|library):(\d+)$/', $key, $m)) continue;
                try { storage_delete($m[1], (int)$m[2], null, 'admin', trim((string)input('reason')) ?: 'Deleted by an admin in Storage.', (int)$admin['id']); $ok++; }
                catch (UserError $ex) { $kept[] = ($i = storage_item($m[1], (int)$m[2], null)) ? $i['name'] . ': ' . $ex->getMessage() : $ex->getMessage(); }
            }
            if ($ok) admin_log('Deleted ' . plural($ok, 'stored file'));
            if ($kept && !$ok) throw new UserError(implode("\n", array_slice($kept, 0, 5)));
            flash(plural($ok, 'file') . ' deleted.' . ($kept ? ' Kept: ' . implode(' ', array_slice($kept, 0, 5)) : ''));
        }
    } elseif ($room === 'server' && $do === 'ffmpeg') {
        $f = find_ffmpeg();
        set_setting('cfg.ffmpeg', $f);
        $f ? flash('ffmpeg found. Video editing and video streaming are on.') : flash('ffmpeg isn’t available here. Ask your hosting company, or use a VPS.', 'bad');
    } elseif ($room === 'email' && $do === 'test') {
        send_mail($admin['email'], 'Test from ' . cfg('site_name'), 'Email works.') ? flash("Test sent to {$admin['email']}. Check that it arrives.") : flash('The email couldn’t be sent. Check the settings, and the server’s error log for the reason.', 'bad');
    } elseif ($room === 'payment' && $do === 'renew') {
        renew_bakong(true) ? flash('Bakong gave a new token.') : flash('Bakong didn’t give a new token. Check the email, and that a token is saved.', 'bad');
    } elseif ($room === 'orders' && $do === 'invoice') {
        $c = row('SELECT * FROM users WHERE email=?', [mb_strtolower(input('email'))]);
        $pl = row('SELECT * FROM plans WHERE id=? AND id<>1', [(int)input('plan')]);
        $m = (int)input('months');
        if (!$c) throw new UserError('No client has that email.');
        if (!$pl || !in_array($m, [1, 3, 6, 12], true)) throw new UserError('Choose a plan and a number of months.');
        $price = price_for($c, $pl, $m);
        $own = input('amount');
        if ($own !== '' && (!is_numeric($own) || (float)$own < 0.01 || (float)$own > 999999)) throw new UserError('The amount must be a number above 0.');
        $pay = $own === '' ? $price['pay'] : round((float)$own, 2);
        if ($pay <= 0) throw new UserError('This comes to $0. Give the plan for free on the client’s page instead.');
        q('INSERT INTO orders (user_id,plan_id,months,full_amount,amount,why,by_admin,note,created_at) VALUES (?,?,?,?,?,?,1,?,?)', [$c['id'], $pl['id'], $m, $own === '' ? $price['full'] : max($pay, $price['full']), $pay, $own === '' ? $price['why'] : ($pay < $price['full'] ? 'Special price' : ''), mb_substr(input('note'), 0, 300), now()]);
        $new = (int)db()->lastInsertId();
        $inv = invoice_no(invoice_for(row('SELECT * FROM orders WHERE id=?', [$new])));
        admin_log("Invoice $inv made for {$c['email']}, " . money($pay));
        $sent = isset($_POST['mail']) && send_mail($c['email'], "Invoice $inv from " . cfg('site_name'), "Hello {$c['name']},\n\nYour invoice $inv for {$pl['name']}, " . plural($m, 'month') . ', is ready: ' . money($pay) . ".\n\nSee it and pay here:\n" . url("pay.php?order=$new") . "\n");
        flash("Invoice $inv is ready. The client sees it under Billing." . ($sent ? ' An email was sent too.' : (isset($_POST['mail']) ? ' The email couldn’t be sent.' : '')));
        $back = "invoice.php?order=$new";
    } elseif ($room === 'orders') {
        $o = row('SELECT o.*, u.email FROM orders o JOIN users u ON u.id=o.user_id WHERE o.id=?', [$id]);
        if ($o && $do === 'approve') { fulfil_order($id, $o['method'] ?: 'manual') ? flash('Payment approved and plan started.') : flash('That payment was already handled.', 'bad'); admin_log("Order $id approved for {$o['email']}"); }
        if ($o && $do === 'reject') { q("UPDATE orders SET status='rejected', decided_at=? WHERE id=? AND status IN ('waiting','review')", [now(), $id]); admin_log("Order $id rejected for {$o['email']}"); flash('Payment rejected.'); }
        if ($do === 'recheck' && ($y = row("SELECT * FROM payments WHERE order_id=? ORDER BY id DESC LIMIT 1", [$id]))) check_payment($y) ? flash('The payment went through. The plan is active.') : flash('No payment found yet.', 'bad');
    } elseif ($room === 'plans') {
        $name = mb_substr(input('name'), 0, 60);
        if ($do === 'remove') {
            if ($id === 1) throw new UserError('The free plan has to stay. People go back to it when a paid plan ends.');
            q('UPDATE plans SET active=1-active WHERE id=?', [$id]);
            flash('Plan ' . (val('SELECT active FROM plans WHERE id=?', [$id]) ? 'shown' : 'hidden') . '. People who already have it keep it.');
        } else {
            if ($name === '' || !is_numeric(input('price')) || (float)input('price') < 0) throw new UserError('Each plan needs a name and a price of 0 or more.');
            $v = [$name, $id === 1 ? 0 : round((float)input('price'), 2), (int)input('sort')];
            foreach (['max_accounts' => 100000, 'daily_posts' => 1000000, 'max_photos' => 10, 'max_rules' => 1000] as $k => $top) $v[] = max(0, min($top, (int)input($k)));
            foreach (['can_video', 'can_reel', 'can_story', 'can_carousel', 'can_schedule', 'can_live'] as $k) $v[] = isset($_POST[$k]) ? 1 : 0;
            if ($id) q('UPDATE plans SET name=?,price=?,sort=?,max_accounts=?,daily_posts=?,max_photos=?,max_rules=?,can_video=?,can_reel=?,can_story=?,can_carousel=?,can_schedule=?,can_live=? WHERE id=?', [...$v, $id]);
            else q('INSERT INTO plans (name,price,sort,max_accounts,daily_posts,max_photos,max_rules,can_video,can_reel,can_story,can_carousel,can_schedule,can_live) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', $v);
            flash('Plan saved.');
        }
        admin_log("Plan changed: " . ($name ?: $id));
    } elseif ($room === 'coupons') {
        if ($do === 'add') {
            $code = strtoupper(input('code'));
            $pct = (int)input('percent');
            if (!preg_match('/^[A-Z0-9_-]{3,40}$/', $code)) throw new UserError('Use 3 to 40 letters, numbers, dashes or underscores for the code.');
            if ($pct < 1 || $pct > 100) throw new UserError('The discount must be 1 to 100 percent.');
            if (val('SELECT id FROM coupons WHERE code=?', [$code])) throw new UserError('That code already exists.');
            q('INSERT INTO coupons (code,percent,plan_id,max_uses,expires_at,created_at) VALUES (?,?,?,?,?,?)', [$code, $pct, (int)input('plan') ?: null, max(0, (int)input('max_uses')), clean_date(input('until')), now()]);
            admin_log("Code $code added, $pct%");
            flash("Code $code is ready.");
        } elseif ($do === 'toggle') q('UPDATE coupons SET active=1-active WHERE id=?', [$id]);
        elseif ($do === 'delete') { q('DELETE FROM coupons WHERE id=?', [$id]); flash('Code deleted.'); }
    } elseif ($room === 'users') {
        $back = admin_user_action($do, $id, $admin);
    }
    redirect($back);
}
/** A day from a date field means until the end of that day. */
function clean_date(string $d): ?string
{
    if ($d === '') return null;
    $t = DateTime::createFromFormat('!Y-m-d', $d);
    if (!$t || $t->format('Y-m-d') !== $d) throw new UserError('Choose a valid date.');
    return $d . ' 23:59:59';
}
/** Gives a plan for free. The same plan adds to the time left; another plan starts today. */
function give_gift(array $p, int $planId, int $days, string $message): string
{
    $plan = row('SELECT * FROM plans WHERE id=? AND id<>1', [$planId]) ?? throw new UserError('Choose a paid plan for the gift.');
    if ($days < 1 || $days > 3650) throw new UserError('Choose how many days to give.');
    $same = (int)$p['plan_id'] === $planId && $p['plan_until'] && $p['plan_until'] > now();
    if ($same && $p['plan_until'] >= FOREVER) return "{$p['email']} already has {$plan['name']} with no end date.";
    $until = gmdate('Y-m-d H:i:s', strtotime($same ? $p['plan_until'] : now()) + $days * 86400);
    $text = "{$plan['name']}, " . plural($days, 'day');
    q('UPDATE users SET plan_id=?, plan_until=?, gift=? WHERE id=?', [$planId, $until, mb_substr(trim("Gift: $text. " . $message), 0, 400), $p['id']]);
    q("INSERT INTO orders (user_id,plan_id,months,full_amount,amount,why,method,status,by_admin,note,created_at,decided_at) VALUES (?,?,?,0,0,'Gift','free','approved',1,?,?,?)", [$p['id'], $planId, intdiv($days, 30), mb_substr("Gift, $days days. $message", 0, 300), now(), now()]);
    admin_log("{$p['email']}: gift of $text");
    return "Gift sent to {$p['email']}: $text" . ($same ? ', added to their time.' : ', starting today.');
}
function gift_days(): int { return input('days') === 'other' ? (int)input('other_days') : (int)input('days'); }

function admin_user_action(string $do, int $id, array $admin): string
{
    if ($do === 'bulk') {
        $ids = array_slice(array_unique(array_map('intval', (array)($_POST['ids'] ?? []))), 0, 200);
        if (!$ids) throw new UserError('Tick at least one person first.');
        $what = input('bulk');
        $done = 0; $skip = 0;
        foreach ($ids as $i) {
            $p = row('SELECT * FROM users WHERE id=?', [$i]);
            if (!$p) continue;
            if ($what === 'gift') { give_gift($p, (int)input('plan'), gift_days(), input('message')); $done++; }
            elseif ($what === 'days') {
                $d = (int)input('add');
                if (!$d || abs($d) > 3650) throw new UserError('Enter a number of days.');
                if ((int)$p['plan_id'] === 1 || !$p['plan_until'] || $p['plan_until'] >= FOREVER || $p['plan_until'] <= now() && $d < 0) { $skip++; continue; }
                q('UPDATE users SET plan_until=? WHERE id=?', [gmdate('Y-m-d H:i:s', strtotime(max($p['plan_until'], now())) + $d * 86400), $i]); $done++;
            } elseif ($what === 'discount') {
                $pct = (int)input('pct');
                if ($pct < 0 || $pct > 100) throw new UserError('The discount must be 0 to 100 percent.');
                q('UPDATE users SET discount=?, discount_until=NULL WHERE id=?', [$pct, $i]); $done++;
            } else throw new UserError('Choose what to do.');
        }
        admin_log("Changed $done users at once ($what)");
        flash(plural($done, 'person') . ' changed.' . ($skip ? ' ' . plural($skip, 'person') . ' skipped: they have no paid plan with an end date.' : ''));
        return 'admin.php?s=users';
    }
    if ($do === 'add') {
        $email = mb_strtolower(input('email'));
        if (input('name') === '' || !filter_var($email, FILTER_VALIDATE_EMAIL)) throw new UserError('Enter a name and a valid email address.');
        check_password_rules((string)($_POST['password'] ?? ''));
        if (val('SELECT id FROM users WHERE email=?', [$email])) throw new UserError('An account with that email already exists.');
        q('INSERT INTO users (name,email,password_hash) VALUES (?,?,?)', [mb_substr(input('name'), 0, 100), $email, password_hash($_POST['password'], PASSWORD_BCRYPT)]);
        $id = (int)db()->lastInsertId();
        admin_log("User added: $email");
        flash('User added. Set their plan below.');
        return "admin.php?s=users&id=$id";
    }
    $p = row('SELECT * FROM users WHERE id=?', [$id]);
    if (!$p) throw new UserError('That user no longer exists.');
    $self = $id === (int)$admin['id'];
    $done = 'Saved.';
    switch ($do) {
        case 'plan':
            $plan = row('SELECT * FROM plans WHERE id=?', [(int)input('plan')]) ?? throw new UserError('Choose a plan.');
            $until = isset($_POST['forever']) ? FOREVER : clean_date(input('until'));
            if ((int)$plan['id'] !== 1 && !$until) throw new UserError('Choose an end date, or tick No end date.');
            q('UPDATE users SET plan_id=?, plan_until=? WHERE id=?', [$plan['id'], (int)$plan['id'] === 1 ? null : $until, $id]);
            $done = "{$plan['name']} set" . ((int)$plan['id'] === 1 ? '' : ($until === FOREVER ? ', no end date' : ' until ' . substr($until, 0, 10))) . '.';
            break;
        case 'days':
            $days = (int)input('days');
            if (!$days || abs($days) > 3650) throw new UserError('Enter a number of days.');
            if ((int)$p['plan_id'] === 1) throw new UserError('Choose a paid plan for this person first.');
            if ($p['plan_until'] >= FOREVER) throw new UserError('This plan has no end date.');
            $from = max($p['plan_until'] ?? now(), now());
            q('UPDATE users SET plan_until=? WHERE id=?', [gmdate('Y-m-d H:i:s', strtotime($from) + $days * 86400), $id]);
            $done = ($days > 0 ? "$days days added" : abs($days) . ' days taken off') . '.';
            break;
        case 'discount':
            $pct = (int)input('discount');
            if ($pct < 0 || $pct > 100) throw new UserError('The discount must be 0 to 100 percent.');
            q('UPDATE users SET discount=?, discount_until=? WHERE id=?', [$pct, $pct ? clean_date(input('discount_until')) : null, $id]);
            $done = $pct ? "Discount of $pct% saved." : 'Discount removed.';
            break;
        case 'limits':
            $n = fn($k) => input($k) === '' ? null : max(0, min(1000000, (int)input($k)));
            q('UPDATE users SET max_accounts=?, daily_posts=?, note=? WHERE id=?', [$n('max_accounts'), $n('daily_posts'), mb_substr(input('note'), 0, 1000), $id]);
            break;
        case 'profile':
            $email = mb_strtolower(input('email'));
            if (input('name') === '' || !filter_var($email, FILTER_VALIDATE_EMAIL)) throw new UserError('Enter a name and a valid email address.');
            if (val('SELECT id FROM users WHERE email=? AND id<>?', [$email, $id])) throw new UserError('Another account uses that email.');
            $pw = (string)($_POST['password'] ?? '');
            if ($pw !== '') { check_password_rules($pw); q('UPDATE users SET password_hash=?, session_version=session_version+1 WHERE id=?', [password_hash($pw, PASSWORD_BCRYPT), $id]); if ($self) sign_in(row('SELECT * FROM users WHERE id=?', [$id])); }
            q('UPDATE users SET name=?, email=?, billing=? WHERE id=?', [mb_substr(input('name'), 0, 100), $email, mb_substr(input('billing'), 0, 300), $id]);
            $done = $pw !== '' ? 'Saved. Their other devices were logged out.' : 'Saved.';
            break;
        case 'gift':
            flash(give_gift($p, (int)input('plan'), gift_days(), input('message')));
            return "admin.php?s=users&id=$id";
        case 'resetlink':
            $token = bin2hex(random_bytes(32));
            q('DELETE FROM password_resets WHERE user_id=?', [$id]);
            q('INSERT INTO password_resets VALUES (?,?,?)', [hash('sha256', $token), $id, now(86400)]);
            $link = url("reset.php?token=$token");
            if (input('mail')) {
                $ok = send_mail($p['email'], 'Choose a new ' . cfg('site_name') . ' password', "Hello {$p['name']},\n\nOpen this link within 24 hours to choose a new password:\n\n$link\n");
                $done = $ok ? 'A reset link was emailed. It works for 24 hours.' : 'The email couldn’t be sent. Copy this link and send it yourself: ' . $link;
            } else {
                admin_log("{$p['email']}: reset link made");
                flash('Send this link to them. It works once, for 24 hours: ' . $link);
                return "admin.php?s=users&id=$id";
            }
            break;
        case 'viewas':
            if ($self) throw new UserError('This is your own account.');
            if (role_of($p)) throw new UserError('You can’t open a staff member’s account.');
            if ($p['blocked']) throw new UserError('Unblock this person first.');
            admin_log("Opened the site as {$p['email']}");
            session_regenerate_id(true);
            $_SESSION = ['uid' => (int)$p['id'], 'ver' => (int)$p['session_version'], 'back' => ['uid' => (int)$admin['id'], 'ver' => (int)$admin['session_version'], 'to' => (int)$p['id']]];
            return 'dashboard.php';
        case 'block':
            if ($self) throw new UserError('You can’t block your own account.');
            if (role_of($p) && !can($admin, 'roles')) throw new UserError('Only the owner can block a staff member.');
            $on = $p['blocked'] ? 0 : 1;
            q('UPDATE users SET blocked=?, blocked_why=? WHERE id=?', [$on, $on ? mb_substr(input('why'), 0, 300) : '', $id]);
            $done = $on ? 'Blocked. They’re logged out, and their posts and replies are on hold.' : 'Unblocked.';
            break;
        case 'role':
            $done = set_role($p, input('role'), $admin);
            break;
        case 'logout':
            q('UPDATE users SET session_version=session_version+1 WHERE id=?', [$id]);
            if ($self) sign_in(row('SELECT * FROM users WHERE id=?', [$id]));
            $done = 'Logged out on every device.';
            break;
        case 'delete':
            if ($self) throw new UserError('You can’t delete your own account here.');
            if (role_of($p) && !can($admin, 'roles')) throw new UserError('Only the owner can delete a staff member.');
            delete_user($p);
            admin_log("User deleted: {$p['email']}");
            flash("{$p['email']} was deleted.");
            return 'admin.php?s=users';
        default: return "admin.php?s=users&id=$id";
    }
    admin_log("{$p['email']}: $done");
    flash($done);
    return "admin.php?s=users&id=$id";
}

/** Gives or removes a staff role. Only the owner may, never on their own account, and one owner always stays. */
function set_role(array $p, string $role, array $admin): string
{
    if ((int)$p['id'] === (int)$admin['id']) throw new UserError('You can’t change your own role.');
    if ($role !== '' && !isset(ROLES[$role])) throw new UserError('Choose a role.');
    if ($role !== 'owner' && role_of($p) === 'owner' && (int)val("SELECT COUNT(*) FROM users WHERE is_admin=1 AND (role='owner' OR role='') AND blocked=0") <= 1) throw new UserError('The site needs at least one owner.');
    if ($role !== '' && $p['blocked']) throw new UserError('Unblock this person first.');
    q('UPDATE users SET is_admin=?, role=? WHERE id=?', [$role === '' ? 0 : 1, $role, $p['id']]);
    $done = $role === '' ? "{$p['email']} is now a customer, with no staff role." : "{$p['email']} is now " . ROLES[$role] . '.';
    admin_log($done);
    return $done;
}
function admin_role_action(array $admin): void
{
    need($admin, 'roles');
    $email = mb_strtolower(input('email'));
    $p = row('SELECT * FROM users WHERE email=?', [$email]) ?? throw new UserError('No account uses that email. Ask them to sign up first.');
    flash(set_role($p, input('role'), $admin));
}
