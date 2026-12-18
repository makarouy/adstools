<?php
/* Saved presets and comment stickers. */

const STICKERS = [
    'thanks' => 'Thank you',
    'love' => 'Love',
    'haha' => 'So funny',
    'lol' => 'Haha',
    'heartbroken' => 'Heartbroken',
    'crying' => 'Crying',
    'sad' => 'So sad',
    'nice-song' => 'Beautiful song',
    'listen' => 'Listen to the end',
    'next-part' => 'Next part',
    'share' => 'Please share',
    'follow' => 'Follow us',
    'comment' => 'Leave a comment',
    'viral' => 'Going viral',
    'morning' => 'Good morning',
    'goodnight' => 'Good night',
];

/** Checks a sticker choice: a pack name, or lib:ID for one of the person's own library images. */
function clean_sticker(array $u, string $s): string
{
    if ($s === '' || isset(STICKERS[$s])) return $s;
    if (preg_match('/^lib:(\d+)$/', $s, $m) && val('SELECT id FROM library WHERE id=? AND user_id=?', [(int)$m[1], $u['id']])) return 'lib:' . (int)$m[1];
    throw new UserError('That sticker is no longer available. Choose another one.');
}
function sticker_file(int $userId, string $s): ?CURLFile
{
    if (isset(STICKERS[$s])) return new CURLFile(__DIR__ . "/../public/assets/stickers/$s.png", 'image/png', 'sticker.png');
    if (!str_starts_with($s, 'lib:')) return null;
    $i = row('SELECT * FROM library WHERE id=? AND user_id=?', [(int)substr($s, 4), $userId]);
    return $i && is_file(media_path($i)) ? fb_photo($i) : null;
}
function sticker_url(string $s): string { return isset(STICKERS[$s]) ? url("assets/stickers/$s.png") : url('image.php?thumb=1&id=' . (int)substr($s, 4)); }

/** Writes a comment, or a reply to one, with text, a sticker, or both. */
function fb_comment(string $on, string $token, int $userId, string $text, string $sticker): void
{
    $p = $text !== '' ? ['message' => $text] : [];
    if ($file = sticker_file($userId, $sticker)) $p['source'] = $file;
    if (!$p) throw new UserError('The comment has no text, and its sticker is gone.');
    fb_call('POST', "$on/comments", $token, $p);
}
/** True while a library image is still needed as a sticker. */
function library_in_use(int $userId, int $id): bool
{
    return (bool)val("SELECT 1 FROM rules WHERE user_id=? AND sticker=?
        UNION SELECT 1 FROM posts p JOIN targets t ON t.post_id=p.id WHERE p.user_id=? AND p.options LIKE ? AND (t.status IN ('pending','publishing') OR t.comment_status IN ('pending','sending')) LIMIT 1",
        [$userId, "lib:$id", $userId, '%"sticker":"lib:' . $id . '"%']);
}

function preset_list(array $u): array
{
    return array_map(fn($r) => ['id' => (int)$r['id'], 'kind' => $r['kind'], 'name' => $r['name'], 'data' => json_decode($r['data'], true)],
        rows('SELECT * FROM presets WHERE user_id=? ORDER BY name', [$u['id']]));
}
function preset_save(array $u, array $in): array
{
    $t = fn($k, $max) => mb_substr(is_string($in[$k] ?? null) ? trim($in[$k]) : '', 0, $max);
    if (in_array($t('kind', 10), ['headline', 'link'], true)) {
        $kind = $t('kind', 10);
        $text = $t('text', $kind === 'link' ? 2001 : 100);
        if ($text === '') throw new UserError('Write it first, then save it.');
        if ($kind === 'link' && !good_link($text)) throw new UserError('The link must start with https://');
        if ((int)val('SELECT COUNT(*) FROM presets WHERE user_id=? AND kind=?', [$u['id'], $kind]) >= 100) throw new UserError('You have saved 100 already. Remove one first.');
        q('INSERT IGNORE INTO presets (user_id,kind,name,data) VALUES (?,?,?,?)', [$u['id'], $kind, mb_substr($text, 0, 60) . ' ' . substr(sha1($text), 0, 10), json_encode(['text' => $text], JSON_UNESCAPED_UNICODE)]);
        return ['presets' => preset_list($u)];
    }
    $name = $t('name', 80);
    if ($name === '') throw new UserError('Give the preset a name.');
    if ($t('kind', 10) === 'comment') {
        $data = ['text' => $t('text', 2000), 'sticker' => clean_sticker($u, $t('sticker', 60))];
        if ($data['text'] === '' && $data['sticker'] === '') throw new UserError('Write a comment or choose a sticker first.');
    } else {
        $data = ['button' => isset(BUTTONS[$t('button', 30)]) ? $t('button', 30) : 'LEARN_MORE', 'link' => $t('link', 2001), 'title' => $t('title', 100)];
        if ($data['link'] !== '' && !good_link($data['link'])) throw new UserError('The link must start with https://');
    }
    $kind = isset($data['button']) ? 'button' : 'comment';
    $same = val('SELECT id FROM presets WHERE user_id=? AND kind=? AND name=?', [$u['id'], $kind, $name]);
    if (!$same && (int)val('SELECT COUNT(*) FROM presets WHERE user_id=? AND kind IN (\'comment\',\'button\')', [$u['id']]) >= 100) throw new UserError('You have 100 presets already. Delete one first.');
    q('INSERT INTO presets (user_id,kind,name,data) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE data=VALUES(data)', [$u['id'], $kind, $name, json_encode($data, JSON_UNESCAPED_UNICODE)]);
    return ['presets' => preset_list($u)];
}
