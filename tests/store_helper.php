<?php
// Test helper for storage: php store_helper.php <command> [json]. Prints JSON.
require '/home/claude/build/adstools/app/bootstrap.php';
$cmd = $argv[1] ?? '';
$arg = json_decode($argv[2] ?? '{}', true) ?: [];
$dir = storage_dir();
$file = function (int $bytes, int $age = 0) use ($dir) {
    $p = bin2hex(random_bytes(20));
    file_put_contents("$dir/$p", random_bytes($bytes));
    if ($age) touch("$dir/$p", time() - $age);
    return $p;
};
$out = null;
switch ($cmd) {
case 'seed':
    $users = [];
    foreach (['alice' => 0, 'bob' => 0, 'admin' => 1] as $n => $adm) {
        q('INSERT INTO users (name,email,password_hash,is_admin,role,plan_id,plan_until) VALUES (?,?,?,?,?,4,?)', [ucfirst($n), "$n@example.com", password_hash('pass word 1', PASSWORD_DEFAULT), $adm, $adm ? 'owner' : '', FOREVER]);
        $users[$n] = (int)db()->lastInsertId();
    }
    q('INSERT INTO fb_accounts (user_id,fb_user_id,name,token,updated_at) VALUES (?,?,?,?,?)', [$users['alice'], 'U1', 'Alice', encrypt('USER'), now()]);
    q('INSERT INTO fb_pages (user_id,account_id,fb_page_id,name,token) VALUES (?,?,?,?,?)', [$users['alice'], db()->lastInsertId(), '101', 'Alice Page', encrypt('P101')]);
    $page = (int)db()->lastInsertId();
    $m = [];
    // A media file in a post whose Pages are in the given states. $ago: how old the upload is.
    $add = function (string $key, int $uid, string $kind, ?array $states, int $ago, int $bytes = 4194304, ?string $path = null) use (&$m, $file, $page) {
        $path ??= $file($bytes);
        $post = null;
        if ($states !== null) {
            q('INSERT INTO posts (user_id,type,message,link,created_at) VALUES (?,?,?,?,?)', [$uid, $kind === 'video' ? 'video' : 'photo', $key, '', now(-$ago)]);
            $post = (int)db()->lastInsertId();
            foreach ($states as $s) {
                [$st, $run] = is_array($s) ? $s : [$s, -$ago];
                q('INSERT INTO targets (post_id,user_id,page_id,page_name,run_at,status,finished_at) VALUES (?,?,?,?,?,?,?)', [$post, $uid, $page, 'Alice Page', now($run), $st, in_array($st, ['published', 'failed'], true) ? now(-$ago + 60) : null]);
            }
        }
        q('INSERT INTO media (user_id,post_id,kind,original_name,path,mime,size,received,ready,created_at) VALUES (?,?,?,?,?,?,?,?,1,?)', [$uid, $post, $kind, "$key." . ($kind === 'video' ? 'mp4' : 'jpg'), $path, $kind === 'video' ? 'video/mp4' : 'image/jpeg', $bytes, $bytes, now(-$ago)]);
        $m[$key] = ['id' => (int)db()->lastInsertId(), 'path' => $path];
    };
    $A = $users['alice']; $B = $users['bob'];
    for ($i = 1; $i <= 8; $i++) $add("old$i", $A, 'video', ['published'], (30 - $i) * 86400);   // old1 is the oldest
    $add('fresh', $A, 'video', ['published'], 2 * 3600);              // published 2 hours ago: must stay (no 60-minute rule)
    $add('sched', $A, 'video', [['pending', 86400]], 40 * 86400);      // scheduled for tomorrow
    $add('pend', $A, 'video', [['pending', -10]], 40 * 86400);          // due now
    $add('sending', $A, 'video', ['publishing'], 40 * 86400);
    $add('failed', $A, 'video', ['failed', 'published'], 40 * 86400);
    $add('draft', $A, 'video', null, 3600);                             // unused upload, 1 hour old
    $add('abandoned', $A, 'video', null, 2 * 86400);                    // unused upload, 2 days old
    $add('bobvid', $B, 'video', ['published'], 50 * 86400);
    // Hard link: a "Used before" copy of old8, in its own published post
    $hl = bin2hex(random_bytes(20)); link("$dir/{$m['old8']['path']}", "$dir/$hl");
    $add('linkcopy', $A, 'video', ['published'], 60 * 86400, 4194304, $hl);
    // A picture whose file is also a published photo's (same name), and a picture used by a comment rule
    $add('photo', $A, 'photo', ['published'], 45 * 86400, 100000);
    q('INSERT INTO library (user_id,name,path,mime,size,created_at) VALUES (?,?,?,?,?,?)', [$A, 'shared.jpg', $m['photo']['path'], 'image/jpeg', 100000, now(-45 * 86400)]);
    $m['shared'] = ['id' => (int)db()->lastInsertId(), 'path' => $m['photo']['path']];
    $p = $file(100000);
    q('INSERT INTO library (user_id,name,path,mime,size,created_at) VALUES (?,?,?,?,?,?)', [$A, 'sticker.jpg', $p, 'image/jpeg', 100000, now(-45 * 86400)]);
    $m['sticker'] = ['id' => (int)db()->lastInsertId(), 'path' => $p];
    q('INSERT INTO rules (user_id,keywords,reply,sticker,active,created_at) VALUES (?,?,?,?,1,?)', [$A, 'price', 'Hi', 'lib:' . $m['sticker']['id'], now()]);
    // Strays: an old file nobody uses, a failed conversion, and a new stray (kept: it may be an upload starting)
    $m['orphan'] = ['path' => $file(5000, 3 * 86400)];
    $bad = bin2hex(random_bytes(20)) . '.bad'; file_put_contents("$dir/$bad", ''); touch("$dir/$bad", time() - 2 * 86400); $m['badfile'] = ['path' => $bad];
    $m['newstray'] = ['path' => $file(5000)];
    $out = ['users' => $users, 'm' => $m];
    break;
case 'exists':   // which records and files are still there
    $r = [];
    foreach ($arg as $k => $x) {
        $rec = isset($x['id']) ? (bool)val(($k === 'shared' || $k === 'sticker') ? 'SELECT 1 FROM library WHERE id=?' : 'SELECT 1 FROM media WHERE id=?', [$x['id']]) : null;
        $r[$k] = ['rec' => $rec, 'file' => is_file("$dir/{$x['path']}")];
    }
    $out = $r;
    break;
case 'tick': storage_tick(); $out = ['pct' => storage_pct()]; break;
case 'temp': $out = ['n' => clean_temp_files()]; break;
case 'cleanup': $out = storage_cleanup(30, (bool)($arg['force'] ?? false)); break;
case 'measure': $out = storage_measure(); break;
case 'set': foreach ($arg as $k => $v) set_setting($k, (string)$v); $out = true; break;
case 'pct': $out = storage_pct(); break;
case 'log': $out = rows('SELECT by_who, kind, file_name, reason FROM storage_log ORDER BY id'); break;
case 'notes': $out = notifications(row('SELECT * FROM users WHERE id=?', [$arg['id']])); break;
case 'unlink': @unlink("$dir/{$arg['path']}"); $out = true; break;
case 'upload': try { $out = ['id' => start_upload(row('SELECT * FROM users WHERE id=?', [$arg['id']]), 'video', 'x.mp4', 1000)]; } catch (UserError $e) { $out = ['error' => $e->getMessage()]; } break;
case 'upkey': try { $out = ['id' => start_upload(row('SELECT * FROM users WHERE id=?', [$arg['id']]), $arg['kind'] ?? 'video', 'x.mp4', (int)($arg['size'] ?? 1000), $arg['key'])]; } catch (Throwable $e) { $out = ['error' => $e->getMessage()]; } break;
case 'slow': set_setting('fb_rest_at', ''); set_setting('fb_rest_n', ''); set_setting('fb_rest_until', ''); $r = []; foreach ([1, 2, 3, 4, 5] as $i) { set_setting('fb_rest_until', ''); fb_slow_down(30, 'test'); $r[] = round((strtotime(setting('fb_rest_until')) - time()) / 60); } $out = $r; break;
case 'resting_replies':
    set_setting('fb_rest_until', now(1800));
    $before = is_file('/home/claude/test/mock.log') ? filesize('/home/claude/test/mock.log') : 0;
    q('UPDATE fb_pages SET checked_at=NULL');
    run_auto_replies(); refresh_stats(); refresh_page_pics();
    clearstatcache(); $out = ['calls' => (is_file('/home/claude/test/mock.log') ? filesize('/home/claude/test/mock.log') : 0) - $before];
    set_setting('fb_rest_until', '');
    break;
case 'delete': try { $out = storage_delete($arg['src'], (int)$arg['id'], $arg['owner'] ?? null, 'user', 'test'); } catch (UserError $e) { $out = ['error' => $e->getMessage()]; } break;
}
echo json_encode($out);
