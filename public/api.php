<?php
define('IS_API', true);
header('Content-Type: application/json');
require __DIR__ . '/../app/bootstrap.php';
try {
    $u = user();
    if (!$u) { http_response_code(401); throw new UserError('You’re logged out. Log in again.'); }
    if (cfg('closed') && !$u['is_admin']) throw new UserError('The site is closed for maintenance.');
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') throw new UserError('Reload the page and try again.');
    check_csrf();
    session_write_close();   // long uploads must not block the person's other tabs
    $needs = ['page_browse' => 'delete', 'page_delete' => 'delete', 'recent_list' => 'recent', 'recent_use' => 'recent', 'import_link' => 'links', 'edit_video' => 'studio', 'preset_save' => 'presets', 'library_add' => 'library'];
    if (isset($needs[query('do')])) need_feature($needs[query('do')], $u);
    switch (query('do')) {
        case 'notes':
            // Every open tab asks; one answer is kept for 30 seconds.
            $out = ['items' => json_decode(cached('notes:' . $u['id'] . ':' . $u['notes_seen'] . ':' . lang(), 30, fn() => json_encode(notifications($u), JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE)), true)];
            break;
        case 'notes_seen':
            q('UPDATE users SET notes_seen=? WHERE id=?', [now(), $u['id']]);
            $out = ['ok' => true];
            break;
        case 'upload_start':
            $out = ['id' => start_upload($u, input('kind'), input('name'), (int)input('size'), input('key')), 'chunk' => CHUNK];
            break;
        case 'upload_where':
            $m = row('SELECT received, ready FROM media WHERE id=? AND user_id=? AND post_id IS NULL', [(int)input('id'), $u['id']]);
            if (!$m) throw new UserError('The upload was interrupted. Add the file again.');
            $out = ['received' => (int)$m['received'], 'ready' => (bool)$m['ready']];
            break;
        case 'upload_chunk':
            $f = $_FILES['data'] ?? null;
            if (!$f || $f['error'] !== UPLOAD_ERR_OK) throw new UserError('The server refused part of the file. Its upload limit must be at least 8 MB.');
            $out = add_chunk($u, (int)input('id'), (int)input('offset'), $f['tmp_name']);
            break;
        case 'page_browse':
            $out = browse_page($u, (int)input('page'), input('kind'), input('after'));
            break;
        case 'page_delete':
            $out = delete_page_item($u, (int)input('page'), input('id'));
            break;
        case 'recent_list':
            $out = ['files' => recent_list($u)];
            break;
        case 'recent_use':
            $out = recent_use($u, (int)input('id'));
            break;
        case 'import_link':
            ignore_user_abort(true);
            set_time_limit(0);
            $out = import_link($u, input('url'));
            break;
        case 'edit_video':
            $out = ['id' => start_video_edit($u, $_POST)];
            break;
        case 'edit_status':
            $out = video_edit_status($u, (int)input('id'));
            break;
        case 'library_add':
            $out = library_add($u, (int)input('id'));
            break;
        case 'presets':
            $out = ['presets' => preset_list($u)];
            break;
        case 'preset_save':
            $out = preset_save($u, $_POST);
            break;
        case 'preset_delete':
            q('DELETE FROM presets WHERE id=? AND user_id=?', [(int)input('id'), $u['id']]);
            $out = ['presets' => preset_list($u)];
            break;
        case 'stickers':
            $out = ['stickers' => array_map(fn($k) => ['id' => $k, 'name' => STICKERS[$k], 'thumb' => sticker_url($k)], array_keys(STICKERS))];
            break;
        case 'library_list':
            $out = ['images' => array_map(fn($r) => ['id' => (int)$r['id'], 'name' => $r['name'], 'mime' => $r['mime'], 'thumb' => url("image.php?thumb=1&id={$r['id']}"), 'url' => url("image.php?id={$r['id']}")],
                rows('SELECT * FROM library WHERE user_id=? ORDER BY id DESC', [$u['id']]))];
            break;
        case 'pay_status':
            $y = row('SELECT y.* FROM payments y JOIN orders o ON o.id=y.order_id WHERE o.id=? AND o.user_id=? ORDER BY y.id DESC LIMIT 1', [(int)input('order'), $u['id']]);
            $paid = val('SELECT status FROM orders WHERE id=? AND user_id=?', [(int)input('order'), $u['id']]) === 'approved' || ($y && check_payment($y));
            $out = ['paid' => $paid, 'ended' => !$paid && (!$y || $y['expires_at'] < now())];
            break;
        case 'check':
        case 'create':
            $in = json_decode(file_get_contents('php://input'), true);
            $out = create_post($u, is_array($in) ? $in : [], query('do') === 'check');
            break;
        case 'cancel':
            q("UPDATE targets t JOIN posts p ON p.id=t.post_id SET t.status='cancelled', t.finished_at=? WHERE t.id=? AND p.user_id=? AND t.status='pending'", [now(), (int)input('id'), $u['id']]);
            $out = ['status' => val('SELECT t.status FROM targets t JOIN posts p ON p.id=t.post_id WHERE t.id=? AND p.user_id=?', [(int)input('id'), $u['id']])];
            break;
        case 'progress':
            $t = row('SELECT t.status, t.progress, t.error FROM targets t JOIN posts p ON p.id=t.post_id WHERE t.id=? AND p.user_id=?', [(int)input('id'), $u['id']]);
            if (!$t) throw new UserError('That post no longer exists.');
            $out = ['status' => $t['status'], 'progress' => $t['progress'] === null ? null : (int)$t['progress'], 'error' => $t['error']];
            break;
        case 'publish':
            $id = (int)input('id');
            if (!val('SELECT t.id FROM targets t JOIN posts p ON p.id=t.post_id WHERE t.id=? AND p.user_id=?', [$id, $u['id']])) throw new UserError('That post no longer exists.');
            ignore_user_abort(true);
            set_time_limit(0);
            $out = publish_target($id);
            break;
        default:
            throw new UserError('Unknown action.');
    }
    echo json_encode($out);
} catch (UserError $ex) {
    if (http_response_code() === 200) http_response_code(400);
    echo json_encode(['error' => tr($ex->getMessage())], JSON_UNESCAPED_UNICODE);
}
