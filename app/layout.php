<?php
function flash(string $text, string $kind = 'ok'): void { $_SESSION['flash'][] = [$kind, $text]; }
function asset(string $f): string { return url("assets/$f") . '?v=' . filemtime(__DIR__ . "/../public/assets/$f"); }

/** Runs a form handler. Problems the person can fix come back as a message. */
function on_post(callable $fn): ?string
{
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') return null;
    try { check_csrf(); $fn(); } catch (UserError $ex) { return $ex->getMessage(); }
    return null;
}

const ICONS = [
    'plus' => '<path d="M12 5v14M5 12h14"/>',
    'calendar' => '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8.5 3v4M15.5 3v4"/>',
    'moon' => '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>',
    'menu' => '<path d="M4 7h16M4 12h16M4 17h16"/>',
    'shield' => '<path d="M12 3l7.5 3v5.5c0 4.5-3 8-7.5 9.5-4.5-1.5-7.5-5-7.5-9.5V6z"/><path d="M9 12l2.2 2.2L15.2 10"/>',
    'bell' => '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5h4"/>',
    'check' => '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    'home' => '<path d="M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-5v-6h-4v6H5a1 1 0 0 1-1-1z"/>',
    'pen' => '<path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="M14 7l3 3"/>',
    'clock' => '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>',
    'link' => '<path d="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1"/><path d="M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1"/>',
    'tag' => '<path d="M4 12V4h8l8 8-8 8z"/><circle cx="8.5" cy="8.5" r="1"/>',
    'user' => '<circle cx="12" cy="8" r="4"/><path d="M4 20c1-4 4-6 8-6s7 2 8 6"/>',
    'gear' => '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
    'text' => '<path d="M5 6h14M5 12h14M5 18h8"/>',
    'photo' => '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 16l4-4 4 4 3-3 5 5"/><circle cx="15.5" cy="9" r="1.2"/>',
    'video' => '<rect x="3" y="6" width="12" height="12" rx="2"/><path d="M15 11l6-3v8l-6-3z"/>',
    'story' => '<circle cx="12" cy="12" r="8" stroke-dasharray="4 2.3"/><path d="M12 9v6M9 12h6"/>',
    'carousel' => '<rect x="3" y="6" width="11" height="12" rx="2"/><path d="M17 7v10M20.5 8.5v7"/>',
    'vcarousel' => '<rect x="3" y="6" width="11" height="12" rx="2"/><path d="M7 9.5l4 2.5-4 2.5zM17 7v10M20.5 8.5v7"/>',
    'cta' => '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 16h8M8 8h8"/>',
    'vcta' => '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M10.5 7l3.5 2.5-3.5 2.5zM8 16h8"/>',
    'ie' => '<rect x="6" y="3" width="12" height="18" rx="2"/><path d="M6 11h12M9 14.5h6M9 17.5h4"/>',
    'storage' => '<ellipse cx="12" cy="6" rx="7" ry="2.6"/><path d="M5 6v12c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6V6M5 12c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6"/>',
    'images' => '<rect x="7" y="4" width="14" height="12" rx="2"/><path d="M3 8v10a2 2 0 0 0 2 2h12M7 13l4-3 3 3 3-2 4 3"/>',
    'trash' => '<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10.5 11v5M13.5 11v5"/>',
    'live' => '<circle cx="12" cy="12" r="2.5"/><path d="M7.5 7.5a6.4 6.4 0 0 0 0 9M16.5 7.5a6.4 6.4 0 0 1 0 9M4.7 4.7a10.3 10.3 0 0 0 0 14.6M19.3 4.7a10.3 10.3 0 0 1 0 14.6"/>',
    'star' => '<path d="M12 4l2.4 5 5.4.6-4 3.7 1.1 5.4L12 16l-4.9 2.7 1.1-5.4-4-3.7 5.4-.6z"/>',
    'minus' => '<path d="M7 12h10"/>',
    'bulb' => '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.7.5 1 1.2 1 2.1h5c0-.9.3-1.6 1-2.1A6 6 0 0 0 12 3z"/>',
    'x' => '<path d="M6 6l12 12M18 6L6 18"/>',
    'search' => '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/>',
    'heart' => '<path d="M12 19.5C6 15.5 3.5 12.3 3.5 9a4.3 4.3 0 0 1 8.5-1.2A4.3 4.3 0 0 1 20.5 9c0 3.3-2.5 6.5-8.5 10.5z"/>',
    'share' => '<path d="M13 5l7 6-7 6v-4c-5 0-7.500 1.500-9 5 0-6 3-9.500 9-10z"/>',
    'send' => '<path d="M4 11.500L20 4l-5 16-3.500-6.500zM11.500 13.500L20 4"/>',
    'bank' => '<path d="M4 10l8-6 8 6zM5 20h14M7 10v7M12 10v7M17 10v7"/>',
    'reply' => '<path d="M4 5h16v11H11l-5 4v-4H4z"/><path d="M8 10.5h8"/>',
    'reel' => '<rect x="6" y="3" width="12" height="18" rx="2"/><path d="M10.5 9l4 3-4 3z"/>',
];
function icon(string $n): string { return '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">' . ICONS[$n] . '</svg>'; }

/** Shared head. The theme file carries the colors an admin chose. */
function head_html(string $title, string $class = ''): void
{
    $theme = in_array($_COOKIE['theme'] ?? '', ['light', 'dark'], true) ? $_COOKIE['theme'] : cfg('theme');
    static $started = false;
    if (lang() === 'km' && !$started) { $started = true; ob_start('translate_html'); }
    echo '<!DOCTYPE html><html lang="', lang(), '" data-theme="', e($theme), '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="theme-color" content="#25272e"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">',
        '<title>', e(implode(' - ', array_map('tr', explode(' - ', $title)))), '</title><link rel="manifest" crossorigin="use-credentials" href="', url('manifest.php'), '"><meta name="csrf" content="', csrf(), '"><meta name="base" content="', e(url()), '">',
        '<link rel="icon" href="', url('theme.php?icon=1&amp;c=' . substr(cfg('accent'), 1) . '&amp;n=' . rawurlencode(mb_substr(cfg('site_name'), 0, 1))), '"><link rel="stylesheet" href="', asset('app.css'), '"><link rel="stylesheet" href="', url('theme.php?c=' . substr(cfg('accent'), 1)), '">',
        (lang() === 'km' ? '<script src="' . url('lang.php?v=' . filemtime(__DIR__ . '/lang/km.txt')) . '" defer></script>' : ''), '<script src="', asset('i18n.js'), '" defer></script><script src="', asset('qrcode.js'), '" defer></script><script src="', asset('app.js'), '" defer></script><script src="', asset('studio.js'), '" defer></script><script src="', asset('ui.js'), '" defer></script><script src="', asset('charts.js'), '" defer></script></head><body class="', $class, '">';
}
function brand(string $to): string { return '<a class="brand" href="' . url($to) . '"><span class="mark" aria-hidden="true">' . e(mb_strtoupper(mb_substr(cfg('site_name'), 0, 1))) . '</span><span>' . e(cfg('site_name')) . '</span></a>'; }
function theme_button(): string { return '<button type="button" class="iconbtn" id="theme" aria-label="Switch between light and dark">' . icon('moon') . '</button>'; }

/* A sidebar on wide screens. On phones it is a bar at the bottom with New in the middle, and the rest is under More. */
const NAV = [
    ['dashboard.php', 'home', 'Dashboard', null, 1], ['scheduled.php', 'calendar', 'Calendar', null, 1], ['posts.php', 'clock', 'Post History', null, 1], ['post.php', 'plus', 'Create Post', null, 1],
    ['replies.php', 'reply', 'Replies', 'autoreply', 2], ['live.php', 'live', 'Live', 'live', 2], ['images.php', 'images', 'Pictures', 'library', 2], ['storage.php', 'storage', 'My Storage', null, 2], ['accounts.php', 'link', 'Pages', null, 3], ['delete.php', 'trash', 'Delete Post', 'delete', 3], ['billing.php', 'tag', 'Billing', null, 3],
];
function art(): string
{
    $cap = fn($img, $t, $sm, $c = '') => '<figure class="' . $c . '"><img src="' . asset("home/$img.svg") . '" alt=""><figcaption>' . $t . '<small>' . $sm . '</small></figcaption></figure>';
    return '<div class="art artposts" aria-hidden="true"><figure class="wide"><div class="strip">' . implode('', array_map(fn($i) => '<img src="' . asset("home/$i.svg") . '" alt="">', ['rain', 'song', 'sunset'])) . '</div><figcaption>Video carousel<small>Sad Story Khmer · Sent to 5 Pages</small></figcaption></figure>'
        . $cap('comedy', 'Comedy Reel', 'Sent to 3 Pages') . $cap('song', 'Sad song', 'Scheduled for 8:00 pm') . '</div>';
}
function page_top(string $title, ?array $u = null, string $current = ''): void
{
    head_html($title . ' - ' . cfg('site_name'), ($u ? 'app' : 'plain') . (tips_on() ? '' : ' notips'));
    if (!$u) {
        echo '<aside class="poster">', brand('index.php'), art(), '<p>', e(cfg('home_title')), '</p></aside><div class="door"><div class="doorbar">', lang_switch(), theme_button(), '</div>', '<main class="narrow">';
    } else {
        $links = '';
        foreach (NAV as [$href, $ic, $label, $feature, $rank]) {
            if ($feature && feature_state($feature) === 'off' && !admin_tries($u)) continue;
            $dot = $feature && feature_state($feature) !== 'on' ? '<span class="dotmark" title="' . FEATURE_STATES[feature_state($feature)] . '"></span>' : '';
            $links .= '<a class="r' . $rank . " d-$ic" . ($href === 'post.php' ? ' go' : '') . '" href="' . url($href) . '"' . ($current === $href ? ' aria-current="page"' : '') . '>' . icon($ic) . "<span>$label</span>$dot</a>";
        }
        if ($u['is_admin']) $links .= '<a class="r3" href="' . url('admin.php') . '"' . ($current === 'admin.php' ? ' aria-current="page"' : '') . '>' . icon('shield') . '<span>Admin</span></a>';
        $plan = plan_of($u);
        $used = posts_today((int)$u['id']);
        $alert = val("SELECT 1 FROM targets t JOIN posts p ON p.id=t.post_id WHERE t.user_id=? AND t.status='failed' AND t.finished_at>? LIMIT 1", [$u['id'], now(-2 * 86400)]);
        echo '<a class="skip" href="#main">Skip to content</a><header class="top">', brand('dashboard.php'), '<span class="apptitle">', e(tr(explode(' - ', $title)[0])), '</span><button type="button" class="round findbtn" aria-label="Search your posts" aria-expanded="false">', icon('search'), '</button><form class="find" action="', url('posts.php'), '" role="search">', icon('search'), '<input type="search" name="q" maxlength="100" placeholder="Search your posts" aria-label="Search your posts" value="', $current === 'posts.php' ? e(query('q')) : '', '"></form>', '<a class="planchip" href="', url('pricing.php'), '"><span class="pc-top"><span>Posts left today</span>', plan_badge($u), '</span><strong>', number_format(max(0, (int)$plan['daily_posts'] - $used)), ' <small>/ ', number_format((int)$plan['daily_posts']), '</small></strong><progress max="', max(1, (int)$plan['daily_posts']), '" value="', max(0, (int)$plan['daily_posts'] - $used), '" aria-hidden="true"></progress></a>', lang_switch(), '<button type="button" class="round tipsbtn" aria-pressed="', tips_on() ? 'true' : 'false', '" aria-label="Show tips">', icon('bulb'), '</button>', theme_button(), '<a class="round" data-bell href="', url('posts.php?show=failed'), '" aria-haspopup="dialog" aria-expanded="false" aria-label="', $alert ? 'Some posts failed' : 'Failed posts', '">', icon('bell'), $alert ? '<i></i>' : '', '</a>',
            '<details class="me"><summary aria-label="Your account">', avatar($u), '</summary><div class="drop-menu"><div class="menuhead">', avatar($u), '<div><strong>', e($u['name']), '</strong>', plan_badge($u), '</div></div><small>', e($u['email']), '</small>',
            '<a href="', url('account.php'), '">My account</a><a href="', url('billing.php'), '">Billing and invoices</a>', $u['is_admin'] ? '<a href="' . url('admin.php') . '">Admin</a>' : '',
            '<a href="' . url('contact.php') . '">Contact us</a>',
            '<form method="post" action="', url('logout.php'), '">', csrf_field(), '<button class="linklike">Log out</button></form></div></details></header>',
            '<div class="scrim" hidden></div><nav class="dock" id="dock" aria-label="Main">', $links, '<a class="whoami" href="', url('account.php'), '">', avatar($u), '<span>', e($u['name']), '</span>', plan_badge($u), '</a><button type="button" class="menu" aria-expanded="false" aria-controls="dock">', icon('menu'), '<span>More</span></button></nav><main id="main">';
        if (cfg('closed')) notice('The site is closed for everyone except admins.');
        echo page_tip($current);
        if (!empty($_SESSION['back'])) echo '<form class="viewas" method="post" action="', url('back.php'), '">', csrf_field(), icon('user'), '<p><span>You’re seeing the site as this person:</span> <strong>', e($u['email']), '</strong><small>What you do here happens on their account.</small></p><button class="primary">Back to admin</button></form>';
        if ($u['gift'] ?? '') echo '<form class="giftnote" method="post" action="', url('gift.php'), '">', csrf_field(), icon('star'), '<p><strong>You got a gift!</strong> ', e($u['gift']), '</p><button class="round" aria-label="Close">', icon('x'), '</button></form>';
        if (cfg('announcement') !== '') echo '<div class="announce">', icon('bell'), '<p>', nl2br(e(cfg('announcement'))), '</p></div>';
    }
    foreach ($_SESSION['flash'] ?? [] as [$kind, $text]) notice($text, $kind);
    unset($_SESSION['flash']);
}
function notice(?string $text, string $kind = 'bad'): void
{
    if ($text) echo '<p class="notice ', e($kind), '" role="', $kind === 'bad' ? 'alert' : 'status', '">', e($text), '</p>';
}
function page_bottom(): void
{
    echo user() ? site_footer(false) . '</main>' : '</main>' . site_footer() . '</div>', '</body></html>';
}
function money($n): string { return '$' . number_format((float)$n, round((float)$n, 2) == (int)$n ? 0 : 2); }
function plural(int $n, string $one): string { return number_format($n) . ' ' . ($n === 1 ? $one : (preg_match('/[^aeiou]y$/', $one) ? substr($one, 0, -1) . 'ies' : $one . 's')); }
const STATUS = ['pending' => 'Waiting', 'publishing' => 'Publishing', 'published' => 'Published', 'failed' => 'Failed', 'cancelled' => 'Cancelled', 'deleted' => 'Deleted'];
const ORDER_STATUS = ['review' => 'To check', 'waiting' => 'Not paid yet', 'approved' => 'Paid', 'rejected' => 'Closed'];
function plan_lines(array $p): array
{
    return array_filter([
        plural((int)$p['max_accounts'], 'Facebook account'), 'Unlimited Pages', plural((int)$p['daily_posts'], 'post') . ' a day', 'Text and link posts',
        $p['max_photos'] ? 'Photo posts, up to ' . plural((int)$p['max_photos'], 'photo') : null,
        $p['can_video'] ? 'Video posts' : null, $p['can_reel'] ? 'Reels' : null, $p['can_carousel'] ? 'Cards, button posts and full-screen pages' : null, $p['can_story'] ? 'Stories' : null,
        $p['max_rules'] ? plural((int)$p['max_rules'], 'auto-reply rule') : null, $p['can_live'] ? 'Live streaming' : null, $p['can_schedule'] ? 'Scheduling and timed gaps' : null,
    ]);
}
/** Posts for the calendar: the past month and everything that is waiting. */
function calendar_items(int $userId): array
{
    return array_map(fn($t) => ['at' => str_replace(' ', 'T', $t['at']) . 'Z', 'page' => $t['page_name'], 'text' => mb_substr($t['text'] ?: POST_TYPES[$t['type']], 0, 80), 'status' => $t['status']],
        rows("SELECT IF(t.status='published',t.finished_at,t.run_at) AS at, t.page_name, t.status, COALESCE(t.message,p.message) AS text, p.type FROM targets t JOIN posts p ON p.id=t.post_id
            WHERE t.user_id=? AND t.status IN ('pending','published','failed') AND t.run_at>? ORDER BY at LIMIT 1500", [$userId, now(-40 * 86400)]));
}
