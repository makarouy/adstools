<?php
/* Contact details, accepted payments and the footer that every page shares. */

/** Plain text where lines starting with # are headings and blank lines split paragraphs. */
function rich_text(string $text): string
{
    $out = '';
    foreach (preg_split('/\R/', trim($text)) as $line) {
        $line = trim($line);
        if ($line === '') continue;
        $out .= str_starts_with($line, '#') ? '<h2>' . e(ltrim($line, '# ')) . '</h2>' : '<p>' . e($line) . '</p>';
    }
    return $out;
}
/** Ways to reach the team: [icon, label, link or ''] */
function contact_list(): array
{
    $phone = preg_replace('/[^\d+]/', '', cfg('contact_phone'));
    return array_values(array_filter([
        cfg('telegram') ? ['send', 'Telegram', cfg('telegram')] : null,
        cfg('facebook_page') ? ['user', 'Facebook', cfg('facebook_page')] : null,
        $phone !== '' ? ['bell', cfg('contact_phone'), "tel:$phone"] : null,
        cfg('support_email') ? ['text', cfg('support_email'), 'mailto:' . cfg('support_email')] : null,
    ]));
}
/** The payment methods customers can use, with the banks for bank transfer. */
function pay_logos(): string
{
    $m = payment_methods();
    if (!$m) return '';
    $banks = array_filter(array_column(json_decode((string)cfg('banks'), true) ?: [], 'bank'));
    $h = '';
    foreach ($m as $k => $l) $h .= '<span class="paylogo p-' . $k . '">' . ($k === 'manual' ? icon('bank') : '') . e($k === 'manual' && $banks ? implode(' · ', array_unique($banks)) : $l) . '</span>';
    return $h;
}
function site_footer(bool $full = true): string
{
    $year = gmdate('Y');
    $links = '<a href="' . url('terms.php') . '">Terms of Service</a><span aria-hidden="true">•</span><a href="' . url('privacy.php') . '">Privacy Policy</a><span aria-hidden="true">•</span><a href="' . url('data-deletion.php') . '">Delete your data</a><span aria-hidden="true">•</span><a href="' . url('contact.php') . '">Contact us</a>';
    $pay = pay_logos();
    $reach = '';
    if ($full) foreach (contact_list() as [$ic, $l, $href]) $reach .= '<a class="reach" href="' . e($href) . '"' . (str_starts_with($href, 'http') ? ' target="_blank" rel="noopener"' : '') . '>' . icon($ic) . '<span>' . e($l) . '</span></a>';
    return '<footer class="sitefoot">' . ($pay ? '<div class="weaccept"><span>We accept</span>' . $pay . '</div>' : '') . ($reach ? '<div class="reachrow">' . $reach . '</div>' : '')
        . '<div class="legal">' . $links . '</div><small>© ' . $year . ' ' . e(cfg('home_footer') ?: cfg('site_name')) . '</small></footer>';
}

/** Terms or privacy text in the visitor's language, with {site} and {days} filled in. */
function legal_text(string $which): string
{
    $t = cfg($which . '_' . (lang() === 'km' ? 'km' : 'en')) ?: legal_default($which . '_' . (lang() === 'km' ? 'km' : 'en'));
    $days = ctype_digit((string)setting('keep_post_photos')) ? (int)setting('keep_post_photos') : 1;
    return strtr($t, ['{site}' => cfg('site_name'), '{days}' => lang() === 'km' ? "$days ថ្ងៃ" : ($days === 1 ? '1 day' : "$days days")]);
}
