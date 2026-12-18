<?php
/* Khmer and English. Pages are written in English and translated on the way out, using app/lang/km.txt.
   Text that scripts add later is translated in the browser with the same list (public/lang.php). */

const LANGS = ['km' => 'ខ្មែរ', 'en' => 'English'];

function lang(): string
{
    $c = $_COOKIE['lang'] ?? '';
    return isset(LANGS[$c]) ? $c : (isset(LANGS[cfg('language')]) ? cfg('language') : 'km');
}
/** The word list: exact sentences, and patterns where {n} is a number and {x} any text. */
function lang_list(): array
{
    static $list = null;
    if ($list !== null) return $list;
    $exact = []; $pats = [];
    foreach (file(__DIR__ . '/lang/km.txt', FILE_IGNORE_NEW_LINES) as $line) {
        if ($line === '' || $line[0] === '#' || !str_contains($line, "\t")) continue;
        [$en, $km] = explode("\t", $line, 2);
        if (!preg_match('/\{[nx]\}/', $en)) { $exact[$en] = $km; continue; }
        $i = 0;
        $re = preg_replace_callback('/\\\\\{([nx])\\\\\}/', fn($m) => $m[1] === 'n' ? '(\$?[0-9][0-9,.]*[KMk]?)' : '(.+?)', preg_quote($en, '/'));
        $km = preg_replace_callback('/\{[nx]\}/', function () use (&$i) { return '{' . ++$i . '}'; }, $km);
        $pats[] = [$re, $km, strlen(preg_replace('/\{[nx]\}/', '', $en))];
    }
    usort($pats, fn($a, $b) => $b[2] <=> $a[2]);   // the most specific pattern wins
    return $list = ['exact' => $exact, 'pats' => array_map(fn($p) => [$p[0], $p[1]], $pats)];
}
/** Translates one whole sentence. Anything not in the list stays as it is. */
function tr(string $s, int $depth = 0): string
{
    if (lang() !== 'km' || $s === '') return $s;
    $l = lang_list();
    if (isset($l['exact'][$s])) return $l['exact'][$s];
    if ($depth > 1 || !preg_match('/[A-Za-z]/', $s)) return $s;
    foreach ($l['pats'] as [$re, $km]) {
        if (!preg_match("/^$re$/su", $s, $m)) continue;
        return preg_replace_callback('/\{(\d)\}/', fn($g) => tr($m[(int)$g[1]] ?? '', $depth + 1), $km);
    }
    return $s;
}
/** Translates the visible text and labels of a finished page. Scripts, styles and text boxes are left alone. */
function translate_html(string $html): string
{
    if (lang() !== 'km') return $html;
    $parts = preg_split('/(<[^>]+>)/', $html, -1, PREG_SPLIT_DELIM_CAPTURE);
    $skip = '';
    foreach ($parts as $i => $p) {
        if ($p === '') continue;
        if ($p[0] === '<') {
            if ($skip) { if (stripos($p, "</$skip") === 0) $skip = ''; continue; }
            if (preg_match('/^<(script|style|textarea)\b/i', $p, $m) && !str_ends_with($p, '/>')) $skip = strtolower($m[1]);
            $parts[$i] = preg_replace_callback('/(\s(?:placeholder|aria-label|title|alt|data-confirm|data-hint)=")([^"]*)(")/', fn($m) => $m[1] . htmlspecialchars(tr(html_entity_decode($m[2], ENT_QUOTES | ENT_HTML5, 'UTF-8')), ENT_QUOTES, 'UTF-8') . $m[3], $p);
            continue;
        }
        if ($skip || trim($p) === '') continue;
        $text = trim(preg_replace('/\s+/u', ' ', html_entity_decode($p, ENT_QUOTES | ENT_HTML5, 'UTF-8')));
        $out = tr($text);
        if ($out !== $text) $parts[$i] = (preg_match('/^\s/u', $p) ? ' ' : '') . htmlspecialchars($out, ENT_NOQUOTES, 'UTF-8') . (preg_match('/\s$/u', $p) ? ' ' : '');
    }
    return implode('', $parts);
}
/** The switch at the top of pages: goes to the same page in the other language. */
function lang_switch(): string
{
    $other = lang() === 'km' ? 'en' : 'km';
    $uri = preg_replace('/([?&])lang=\w*&?/', '$1', $_SERVER['REQUEST_URI'] ?? '/');
    $uri = rtrim($uri, '?&') . (str_contains(rtrim($uri, '?&'), '?') ? '&' : '?') . 'lang=' . $other;
    return '<a class="round langbtn" href="' . e($uri) . '" hreflang="' . $other . '" lang="' . $other . '" aria-label="' . ($other === 'en' ? 'English' : 'ភាសាខ្មែរ') . '">' . ($other === 'en' ? 'EN' : 'ខ្មែរ') . '</a>';
}
