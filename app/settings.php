<?php
/* Everything an admin can change without touching a file. Each field is shown on the Admin page and kept in the settings table. */

const FEATURES = [
    'text' => 'Status or link', 'photo' => 'Photos', 'video' => 'Video', 'reel' => 'Reel', 'story' => 'Story', 'carousel' => 'Photo carousel', 'vcarousel' => 'Video carousel', 'cta' => 'Photo with button', 'vcta' => 'Video with button', 'ie' => 'Full-screen page',
    'live' => 'Live', 'schedule' => 'Post later', 'delete' => 'Delete Post', 'autoreply' => 'Answer comments', 'library' => 'My pictures',
    'studio' => 'Photo and video editor', 'links' => 'Add by link', 'recent' => 'Used before', 'presets' => 'Saved words', 'stickers' => 'Stickers in comments', 'multi' => 'Many posts at once',
];
const FEATURE_STATES = ['on' => 'On', 'soon' => 'Coming soon', 'maintenance' => 'In maintenance', 'develop' => 'In development', 'off' => 'Hidden'];
const SECRET_KEYS = ['fb_app_secret', 'payway_key', 'bakong_token', 'smtp_pass'];

/** group => [key => [label, type, default, help]] */
function legal_default(string $f): string { return (string)@file_get_contents(__DIR__ . "/legal/$f.txt"); }
function setting_fields(): array
{
    static $f;
    if ($f) return $f;
    return $f = setting_fields_list();
}
function setting_fields_list(): array
{
    return [
        'general' => [
            'site_name' => ['Site name', 'text', 'adstools', ''],
            'accent' => ['Main color', 'color', '#6dc0b3', 'Used for buttons and large areas.'],
            'timezone' => ['Time zone', ['Asia/Phnom_Penh' => 'Cambodia (UTC+7)', 'Asia/Bangkok' => 'Thailand (UTC+7)', 'Asia/Ho_Chi_Minh' => 'Vietnam (UTC+7)', 'Asia/Singapore' => 'Singapore (UTC+8)', 'UTC' => 'UTC'], 'Asia/Phnom_Penh', 'Used for dates in the admin Overview.'],
            'language' => ['Website language', ['km' => 'ខ្មែរ', 'en' => 'English'], 'km', 'People can switch it at the top of every page.'],
            'theme' => ['Starting theme', ['auto' => 'Same as the visitor’s device', 'light' => 'Light', 'dark' => 'Dark'], 'dark', 'People can switch it themselves.'],
            'announcement' => ['Announcement', 'textarea', '', 'Shown at the top of every page after login. Leave empty for none.'],
            'signup_open' => ['Let new people sign up', 'check', '1', ''],
            'trial_plan' => ['Free trial plan', 'plan', '', 'New accounts start on this plan.'],
            'trial_days' => ['Free trial days', 'number', '0', '0 means no trial.'],
            'closed' => ['Close the site for maintenance', 'check', '', 'Only admins can get in. Posts already scheduled still go out.'],
            'closed_message' => ['Maintenance message', 'textarea', 'We’re improving the site. Please come back soon.', ''],
            'max_photo_mb' => ['Largest photo, in MB', 'number', '10', ''],
            'max_video_mb' => ['Largest video, in MB', 'number', '500', ''],
        ],
        'legal' => [
            'support_email' => ['Support email', 'email', '', 'Shown to customers.'],
            'contact_phone' => ['Phone', 'text', '', 'Optional. For example 012 345 678'],
            'telegram' => ['Telegram link', 'url', '', 'Optional. For example https://t.me/yourname'],
            'facebook_page' => ['Facebook Page link', 'url', '', 'Optional.'],
            'contact_hours' => ['Opening hours', 'text', '', 'Optional. For example Every day, 8:00 to 20:00'],
            'contact_note' => ['Note on the contact page', 'textarea', '', 'Optional.'],
            'terms_en' => ['Terms of Service, English', 'textarea', legal_default('terms_en'), 'Lines that start with # become headings. {site} becomes the site name.'],
            'terms_km' => ['Terms of Service, Khmer', 'textarea', legal_default('terms_km'), ''],
            'privacy_en' => ['Privacy Policy, English', 'textarea', legal_default('privacy_en'), '{days} becomes how long post files are kept.'],
            'privacy_km' => ['Privacy Policy, Khmer', 'textarea', legal_default('privacy_km'), ''],
        ],
        'home' => [
            'home_on' => ['Show the home page', 'check', '1', 'When off, visitors go straight to the login page.'],
            'home_title' => ['Headline', 'text', 'One click, post to every Page', ''],
            'home_text' => ['Text under the headline', 'textarea', 'Type straight onto your Facebook post, drop in a photo or video, and pick from the formats that fit. Then send it to all your Pages, now or later.', ''],
            'home_button' => ['Button', 'text', 'Create a free account', ''],
            'home_features' => ['Show the formats', 'check', '1', 'Functions marked Coming soon are shown with that label.'],
            'home_pricing' => ['Show prices', 'check', '1', ''],
            'home_faq' => ['Questions and answers', 'textarea', "Do you need my Facebook password?\nNo. You log in on Facebook and choose which Pages to allow.\n\nCan I post to many Pages at the same time?\nYes. Choose any number of your Pages for each post, and add minutes between them if you like.\n\nHow do I pay?\nChoose a plan and pay with the methods shown at checkout. Your plan starts when the payment is confirmed.\n\nCan I disconnect my Pages?\nYes, at any time. Their saved access is deleted.", 'First line is the question, the lines under it are the answer. Leave an empty line between questions.'],
            'home_footer' => ['Footer text', 'text', '', 'Optional.'],
        ],
        'facebook' => [
            'fb_app_id' => ['App ID', 'digits', '', 'From developers.facebook.com, App settings, Basic.'],
            'fb_app_secret' => ['App secret', 'secret', '', ''],
            'fb_version' => ['Graph API version', 'text', 'v26.0', 'Change this only when Meta retires the version.'],
            'fb_ads' => ['Use ad accounts for carousels and button posts', 'check', '', 'Needs Meta’s approval for ads_management and pages_manage_ads. No ad is started.'],
        ],
        'payment' => [
            'payway_on' => ['Accept ABA PayWay', 'check', '', 'Cards, ABA Pay and KHQR through PayWay. Plans start by themselves.'],
            'payway_merchant' => ['PayWay merchant ID', 'text', '', ''],
            'payway_key' => ['PayWay API key', 'secret', '', 'From your PayWay merchant email or portal.'],
            'payway_mode' => ['PayWay mode', ['sandbox' => 'Sandbox, for testing', 'live' => 'Live, real money'], 'sandbox', ''],
            'khqr_on' => ['Accept KHQR (Bakong)', 'check', '', 'Customers scan with any Cambodian bank app. Plans start by themselves.'],
            'khqr_account' => ['Bakong account ID', 'text', '', 'For example yourname@aclb'],
            'khqr_name' => ['Name shown to the payer', 'text', '', 'Latin letters, up to 25.'],
            'khqr_city' => ['City', 'text', 'Phnom Penh', ''],
            'khqr_merchant_id' => ['Merchant ID', 'text', '', 'Only for merchant accounts. Leave empty for a personal account.'],
            'khqr_bank' => ['Acquiring bank', 'text', '', 'Only for merchant accounts.'],
            'khqr_currency' => ['KHQR currency', ['USD' => 'US dollar', 'KHR' => 'Khmer riel'], 'USD', ''],
            'khr_rate' => ['Riel for 1 US dollar', 'number', '4100', 'Used when KHQR is in riel.'],
            'bakong_token' => ['Bakong API token', 'secret', '', 'From api-bakong.nbc.gov.kh. Needed to confirm payments by itself.'],
            'bakong_email' => ['Email registered with Bakong', 'email', '', 'Used to renew the token before it ends.'],
            'manual_on' => ['Accept bank transfers', 'check', '1', 'The customer sends a reference and you approve it.'],
            'banks' => ['Your bank accounts', 'banks', '', 'Customers tap a bank to see its details.'],
            'payment_instructions' => ['Extra instructions', 'textarea', '', 'Optional.'],
            'payment_qr_url' => ['QR picture address', 'url', '', 'Optional. Starts with https://'],
            'disc_3' => ['Discount for 3 months, %', 'percent', '0', ''],
            'disc_6' => ['Discount for 6 months, %', 'percent', '0', ''],
            'disc_12' => ['Discount for 12 months, %', 'percent', '0', ''],
            'invoice_name' => ['Business name on invoices', 'text', '', 'Empty uses the site name.'],
            'invoice_about' => ['Address, phone and tax number', 'textarea', '', 'Shown under your business name.'],
            'invoice_prefix' => ['Letters before the invoice number', 'text', 'INV-', ''],
            'invoice_note' => ['Line at the bottom', 'text', 'Thank you for your payment.', ''],
        ],
        'email' => [
            'mail_from' => ['Send from', 'email', '', 'For example no-reply@your-domain.com'],
            'smtp_host' => ['SMTP server', 'text', '', 'Leave empty to use the server’s own mail.'],
            'smtp_port' => ['Port', 'number', '587', '587 for STARTTLS, 465 for SSL.'],
            'smtp_user' => ['User name', 'text', '', ''],
            'smtp_pass' => ['Password', 'secret', '', ''],
        ],
        'server' => [
            'ffmpeg' => ['Path to ffmpeg', 'text', '', 'Needed for video editing, MOV files and playing videos to Live.'],
            'keep_videos_minutes' => ['Delete post videos after', ['5' => '5 minutes', '10' => '10 minutes', '15' => '15 minutes', '30' => '30 minutes', '60' => '1 hour', '120' => '2 hours', '180' => '3 hours', '360' => '6 hours', '720' => '12 hours', '1440' => '1 day', '2880' => '2 days', '4320' => '3 days', '10080' => '7 days', '20160' => '14 days', '43200' => '30 days'], '60', 'Videos uploaded for a post are deleted from this server this long after the post is done, so they don’t fill the disk. The post stays on Facebook.'],
            'keep_post_photos' => ['Photos from posts', ['library' => 'Keep them in the customer’s Pictures', 'h1' => 'Delete after 1 hour', 'h3' => 'Delete after 3 hours', 'h6' => 'Delete after 6 hours', 'h12' => 'Delete after 12 hours', '1' => 'Delete after 1 day', '3' => 'Delete after 3 days', '7' => 'Delete after 7 days', '14' => 'Delete after 14 days', '30' => 'Delete after 30 days'], 'library', 'Photos, cropped ones too, that were posted. In Pictures, customers can post them again or delete them.'],
            'keep_pictures_days' => ['Delete My pictures after', ['0' => 'Never', '30' => '30 days', '60' => '60 days', '90' => '90 days', '180' => '180 days', '365' => '1 year'], '0', 'Pictures customers keep in My pictures. Pictures used by a comment rule or a waiting post are kept.'],
        ],
    ];
}
function setting_defaults(): array
{
    static $d;
    return $d ??= array_map(fn($f) => $f[2], array_merge(...array_values(setting_fields())));
}
/** A saved value wins, then config.php, then the default above. */
function cfg(string $key)
{
    if (array_key_exists($key, setting_defaults())) {
        $saved = saved_settings();
        if (isset($saved["cfg.$key"])) return in_array($key, SECRET_KEYS, true) && $saved["cfg.$key"] !== '' ? decrypt($saved["cfg.$key"]) : $saved["cfg.$key"];
        $file = $GLOBALS['config'][$key] ?? null;
        return $file !== null && $file !== '' ? $file : setting_defaults()[$key];
    }
    return $GLOBALS['config'][$key] ?? null;
}
function saved_settings(bool $reload = false): array
{
    static $s;
    if ($s === null || $reload) $s = array_column(rows('SELECT name,value FROM settings'), 'value', 'name');
    return $s;
}
function setting(string $name): string { return (string)(saved_settings()[$name] ?? ''); }
function set_setting(string $name, string $value): void
{
    q('INSERT INTO settings (name,value) VALUES (?,?) ON DUPLICATE KEY UPDATE value=VALUES(value)', [$name, $value]);
    saved_settings(true);
}

/** Checks one field from an admin form and returns the value to save, or null to keep the old one. */
function clean_setting(string $key, array $field): ?string
{
    [$label, $type] = $field;
    $v = input($key);
    if ($type === 'banks') {
        $list = [];
        foreach (array_slice((array)($_POST[$key] ?? []), 0, 12) as $b) {
            $b = array_map(fn($f) => mb_substr(is_string($b[$f] ?? null) ? trim($b[$f]) : '', 0, $f === 'qr' ? 500 : 80), ['bank' => 'bank', 'holder' => 'holder', 'number' => 'number', 'qr' => 'qr']);
            if ($b['bank'] . $b['holder'] . $b['number'] . $b['qr'] === '') continue;
            if ($b['bank'] === '' || $b['number'] === '') throw new UserError('Each bank account needs a bank name and an account number.');
            if ($b['qr'] !== '' && (!good_link($b['qr']) || !str_starts_with($b['qr'], 'https://'))) throw new UserError($b['bank'] . ': the QR picture address must start with https://');
            $list[] = $b;
        }
        return $list ? json_encode($list, JSON_UNESCAPED_UNICODE) : '';
    }
    if ($type === 'check') return isset($_POST[$key]) ? '1' : '';
    if ($type === 'secret') return $v === '' ? null : encrypt($v);
    if (is_array($type)) return isset($type[$v]) ? $v : $field[2];
    $bad = match ($type) {
        'email' => $v !== '' && !filter_var($v, FILTER_VALIDATE_EMAIL),
        'url' => $v !== '' && (!good_link($v) || !str_starts_with($v, 'https://')),
        'color' => !preg_match('/^#[0-9a-f]{6}$/i', $v),
        'digits' => !preg_match('/^\d*$/', $v),
        'number' => !preg_match('/^\d{1,9}$/', $v),
        'percent' => !preg_match('/^\d{1,3}$/', $v) || (int)$v > 100,
        'plan' => $v !== '' && !val('SELECT id FROM plans WHERE id=?', [(int)$v]),
        default => false,
    };
    if ($bad) throw new UserError("$label: check this value" . ($type === 'url' ? '. It must start with https://' : '') . '.');
    return mb_substr($v, 0, 8000);
}

/* ---- Functions on and off ---- */
function feature_state(string $key): string { $s = setting("feature.$key"); return isset(FEATURE_STATES[$s]) ? $s : 'on'; }
/** Admins can always use a function, so they can try it before turning it on. */
/** A function that is not on can't be used, not even its options. Admins can try it only when the admin turned that on. */
function admin_tries(?array $u): bool { return !empty($u['is_admin']) && setting('admin_try') === '1'; }
function feature_on(string $key, ?array $u = null): bool { return feature_state($key) === 'on' || admin_tries($u); }
function feature_message(string $key): string
{
    $note = setting("note.$key");
    if ($note !== '') return $note;
    return ['soon' => FEATURES[$key] . ' is coming soon.', 'maintenance' => FEATURES[$key] . ' is in maintenance. Please try again later.',
        'develop' => FEATURES[$key] . ' is still in development.', 'off' => 'This function isn’t available.', 'on' => ''][feature_state($key)];
}
function need_feature(string $key, array $u): void { if (!feature_on($key, $u)) throw new UserError(feature_message($key)); }
/** Stops a whole page when its function is off, with the admin's message. */
function feature_page(string $key, array $u, string $title, string $current): void
{
    if (feature_on($key, $u)) return;
    page_top($title, $u, $current);
    echo '<h1>', e($title), '</h1><section class="panel closed">', badge($key), '<h2>', e(feature_message($key)), '</h2><p><a class="button" href="', url('dashboard.php'), '">Back to the dashboard</a></p></section>';
    page_bottom();
    exit;
}
function badge(string $key): string { $s = feature_state($key); return $s === 'on' ? '' : '<span class="badge ' . $s . '">' . FEATURE_STATES[$s] . '</span>'; }

function admin_log(string $what): void { q('INSERT INTO admin_log (admin_id,what,created_at) VALUES (?,?,?)', [user()['id'] ?? null, mb_substr($what, 0, 300), now()]); }

/* ---- Email ---- */
function send_mail(string $to, string $subject, string $text): bool
{
    $from = cfg('mail_from') ?: 'no-reply@' . parse_url(cfg('base_url'), PHP_URL_HOST);
    if (cfg('smtp_host') === '') return mail($to, mb_encode_mimeheader($subject, 'UTF-8'), $text, ['From' => $from, 'Content-Type' => 'text/plain; charset=utf-8']);
    $port = (int)cfg('smtp_port');
    $s = @stream_socket_client(($port === 465 ? 'ssl://' : '') . cfg('smtp_host') . ":$port", $no, $err, 15);
    if (!$s) { error_log("SMTP: $err"); return false; }
    stream_set_timeout($s, 15);
    $say = function (?string $line, int $want) use ($s) {
        if ($line !== null) fwrite($s, "$line\r\n");
        do { $r = (string)fgets($s, 1000); } while (isset($r[3]) && $r[3] === '-');
        if ((int)$r !== $want) throw new RuntimeException('SMTP answered: ' . trim($r));
    };
    try {
        $host = parse_url(cfg('base_url'), PHP_URL_HOST) ?: 'localhost';
        $say(null, 220);
        $say("EHLO $host", 250);
        if ($port !== 465) {
            $say('STARTTLS', 220);
            if (!stream_socket_enable_crypto($s, true, STREAM_CRYPTO_METHOD_TLS_CLIENT)) throw new RuntimeException('secure connection failed');
            $say("EHLO $host", 250);
        }
        if (cfg('smtp_user') !== '') { $say('AUTH LOGIN', 334); $say(base64_encode(cfg('smtp_user')), 334); $say(base64_encode(cfg('smtp_pass')), 235); }
        $say("MAIL FROM:<$from>", 250);
        $say("RCPT TO:<$to>", 250);
        $say('DATA', 354);
        $head = ['Date: ' . date('r'), "From: $from", "To: $to", 'Subject: ' . mb_encode_mimeheader($subject, 'UTF-8'), 'Message-ID: <' . bin2hex(random_bytes(12)) . "@$host>", 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64'];
        $say(implode("\r\n", $head) . "\r\n\r\n" . chunk_split(base64_encode($text)) . '.', 250);
        fwrite($s, "QUIT\r\n");
        return true;
    } catch (Throwable $ex) { error_log('SMTP: ' . $ex->getMessage()); return false; } finally { fclose($s); }
}
