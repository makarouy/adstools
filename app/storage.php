<?php
/*
 * Storage: what this server keeps, who owns it, and the rules that delete files by themselves.
 *
 * Every file belongs to one person: media.user_id and library.user_id are set when the file is made and can't be empty.
 * Files live in storage_dir() under 40-character names; a few helper files sit next to them (.t thumbnail, .jpg still,
 * .src/.ok/.bad while a video is converted). "Used before" makes hard links, so two names can share one file on disk.
 *
 * There are exactly two automatic rules, both run by the timer job, never by a page:
 *  1. Temporary files (clean_temp_files): uploads never used in a post after 24 hours, failed edits and imports, and
 *     stray files no record points to. Drafts, waiting, publishing and failed posts are never touched.
 *  2. Storage cleanup (storage_cleanup): only when the disk passes the trigger (80%), eligible files go, oldest or
 *     largest first, in small batches, until the disk is under the target (65%). Published videos and temporary files
 *     by default; published photos and Pictures only when the admin allows them. Nothing protected is ever deleted.
 * Published videos are no longer deleted because of their age.
 */

const STORAGE_TEMP_HOURS = 24;
const STORAGE_TYPES = ['videos' => 'Published videos', 'temp' => 'Temporary files', 'images' => 'Published photos and Pictures'];
const STORAGE_STATUS = ['uploading' => 'Uploading', 'draft' => 'Draft', 'abandoned' => 'Not used', 'scheduled' => 'Scheduled', 'pending' => 'Pending', 'publishing' => 'Publishing',
    'failed' => 'Failed', 'published' => 'Published', 'live' => 'In a Live video', 'picture' => 'In Pictures', 'in_use' => 'In use'];
const STORAGE_KINDS = ['video' => 'Video', 'photo' => 'Photo', 'picture' => 'Picture'];

/** The admin's cleanup settings, always safe: a bad saved value falls back to the defaults. */
function storage_conf(): array
{
    $t = (int)(setting('storage_trigger') ?: 80);
    $g = (int)(setting('storage_target') ?: 65);
    if ($t < 1 || $t > 99 || $g < 1 || $g > 99 || $g >= $t) [$t, $g] = [80, 65];
    $raw = setting('storage_types');
    $types = $raw === '' ? ['videos', 'temp'] : ($raw === 'none' ? [] : array_values(array_intersect(array_keys(STORAGE_TYPES), explode(',', $raw))));
    return ['on' => setting('storage_auto') !== '0', 'trigger' => $t, 'target' => $g, 'types' => $types, 'order' => setting('storage_order') === 'largest' ? 'largest' : 'oldest'];
}

/** The whole disk that holds the uploads, in bytes. This is the VPS disk, not a quota for adstools. */
function storage_disk(): array
{
    if ($f = cfg('storage_test_disk')) {   // tests set a pretend disk
        $d = json_decode((string)@file_get_contents($f), true) ?: [];
        return ['total' => (float)($d['total'] ?? 0), 'used' => (float)($d['used'] ?? 0)];
    }
    $dir = is_dir(storage_dir()) ? storage_dir() : '/';
    $t = (float)@disk_total_space($dir);
    return ['total' => $t, 'used' => max(0.0, $t - (float)@disk_free_space($dir))];
}
function storage_pct(?array $d = null): float { $d ??= storage_disk(); return $d['total'] > 0 ? round(100 * $d['used'] / $d['total'], 1) : 0.0; }
/** 0 normal, 70 warning, 80 cleanup, 90 critical, 95 emergency (new uploads wait). */
function storage_level(float $pct): int
{
    foreach ([95, 90, 80, 70] as $l) if ($pct >= $l) return $l;
    return 0;
}
const STORAGE_LEVELS = [0 => 'Normal', 70 => 'Warning: the disk is filling up', 80 => 'Cleanup started', 90 => 'Critical: the disk is almost full', 95 => 'Emergency: new uploads are paused'];

/** Uploads and imports stop while the disk is dangerously full. The website itself keeps working. */
function storage_guard(): void
{
    if (storage_pct() >= 95) throw new UserError('The server’s storage is almost full, so new uploads are paused for now. Try again later.');
}

/** A stored name, made into a full path only when it is a plain file name inside the storage folder. */
function storage_file(string $name): ?string
{
    if (!preg_match('/^[0-9a-f]{40}(\.t|\.jpg|\.src|\.ok|\.bad)?$/', $name)) return null;
    return storage_dir() . '/' . $name;
}
/** Removes one stored name and its helper files. Returns the bytes really freed (0 when another name still shares the file). */
function storage_unlink(string $path): int
{
    $freed = 0;
    foreach (['', '.t', '.jpg', '.src', '.ok', '.bad'] as $x) {
        $f = storage_file($path . $x);
        if (!$f || !is_file($f) || is_link($f)) continue;
        $s = @stat($f);
        if (@unlink($f) && $s && $s['nlink'] <= 1) $freed += (int)$s['blocks'] * 512 ?: (int)$s['size'];
    }
    if ($freed && ($t = cfg('storage_test_disk'))) {   // the pretend disk gets the space back too
        $d = json_decode((string)file_get_contents($t), true);
        $d['used'] = max(0, $d['used'] - $freed);
        file_put_contents($t, json_encode($d));
    }
    if ($freed) storage_scan_less($freed);
    return $freed;
}

/**
 * What a list of media rows is doing now: id => status. Library rows are 'picture' or 'in_use'.
 * One query for all their posts, so a page of 50 files costs two queries.
 */
function storage_states(array $items): array
{
    $posts = array_values(array_unique(array_filter(array_map(fn($i) => $i['src'] === 'media' ? (int)$i['post_id'] : 0, $items))));
    $t = [];
    if ($posts) foreach (rows("SELECT post_id, SUM(status='publishing') AS pub, SUM(status='pending' AND run_at>?) AS fut, SUM(status='pending') AS pen, SUM(status='failed') AS bad
        FROM targets WHERE post_id IN (" . implode(',', $posts) . ') GROUP BY post_id', [now()]) as $r) $t[(int)$r['post_id']] = $r;
    $live = array_flip(array_column(rows("SELECT file FROM lives WHERE status='open' AND file IS NOT NULL"), 'file'));
    $out = [];
    foreach ($items as $i) {
        $k = $i['src'] . ':' . $i['id'];
        if ($i['src'] === 'library') { $out[$k] = library_in_use((int)$i['user_id'], (int)$i['id']) ? 'in_use' : 'picture'; continue; }
        if (isset($live[$i['path']])) { $out[$k] = 'live'; continue; }
        if (!$i['post_id']) { $out[$k] = $i['created_at'] < now(-STORAGE_TEMP_HOURS * 3600) ? 'abandoned' : (!(int)$i['ready'] ? 'uploading' : 'draft'); continue; }
        $r = $t[(int)$i['post_id']] ?? null;
        $out[$k] = !$r ? 'published' : ((int)$r['pub'] ? 'publishing' : ((int)$r['fut'] ? 'scheduled' : ((int)$r['pen'] ? 'pending' : ((int)$r['bad'] ? 'failed' : 'published'))));
    }
    return $out;
}
/** Why a file must stay, in words for the person, or '' when it may be deleted. */
function storage_blocker(string $state): string
{
    return [
        'uploading' => 'It is still uploading.',
        'draft' => 'It was added to a post that isn’t sent yet. Finish or clear that post first.',
        'scheduled' => 'A scheduled post uses it. Cancel the post first.',
        'pending' => 'A post that is about to go out uses it.',
        'publishing' => 'A post is being sent with it right now.',
        'failed' => 'A failed post uses it and can still be retried. Remove that post from Post History first.',
        'live' => 'A Live video is playing it.',
        'in_use' => 'A comment rule or a waiting first comment uses this picture. Change that first.',
    ][$state] ?? '';
}

/** One stored file with its owner, or null. $owner limits it to that person's files (everyone but admins). */
function storage_item(string $src, int $id, ?int $owner): ?array
{
    $mine = $owner === null ? '' : ' AND x.user_id=' . (int)$owner;
    return $src === 'library'
        ? row("SELECT 'library' AS src, x.id, x.user_id, x.name, 'picture' AS kind, COALESCE(x.size,0) AS size, x.created_at, NULL AS post_id, 1 AS ready, x.path, u.email FROM library x LEFT JOIN users u ON u.id=x.user_id WHERE x.id=?$mine", [$id])
        : ($src === 'media' ? row("SELECT 'media' AS src, x.id, x.user_id, x.original_name AS name, x.kind, x.size, x.created_at, x.post_id, x.ready, x.path, u.email FROM media x LEFT JOIN users u ON u.id=x.user_id WHERE x.id=?$mine", [$id]) : null);
}

/**
 * Deletes one stored file after every safety check. $owner: the person's own files only (null for admins and the timer job).
 * $by is admin, user, auto or temp. Throws UserError with the reason when the file must stay.
 */
function storage_delete(string $src, int $id, ?int $owner, string $by, string $reason, ?int $actor = null): array
{
    $before = storage_pct();
    db()->beginTransaction();
    try {
        $i = storage_item($src, $id, $owner);
        if (!$i) throw new UserError('That file doesn’t exist any more, or it isn’t yours.');
        // Lock the post's rows, so nothing can start sending it between this check and the delete.
        if ($i['post_id']) rows('SELECT id FROM targets WHERE post_id=? FOR UPDATE', [$i['post_id']]);
        $state = storage_states([$i])["$src:$id"];
        if ($why = storage_blocker($state)) throw new UserError($why);
        q($src === 'library' ? 'DELETE FROM library WHERE id=?' : 'DELETE FROM media WHERE id=?', [$id]);
        // Another record may point at the same name (a picture saved from a post): then only this record goes.
        $shared = (int)val('SELECT (SELECT COUNT(*) FROM media WHERE path=?) + (SELECT COUNT(*) FROM library WHERE path=?) + (SELECT COUNT(*) FROM lives WHERE file=?)', [$i['path'], $i['path'], $i['path']]);
        db()->commit();
    } catch (Throwable $ex) {
        if (db()->inTransaction()) db()->rollBack();
        throw $ex;
    }
    $freed = $shared ? 0 : storage_unlink($i['path']);
    storage_log(['user_id' => $i['user_id'], 'owner' => (string)$i['email'], 'file_name' => $i['name'], 'kind' => $i['kind'], 'size' => (int)$i['size'], 'freed' => $freed,
        'by_who' => $by, 'actor_id' => $actor, 'reason' => $reason . ($shared ? ' (the file is still used by another record, so it stays on disk)' : ''), 'disk_before' => $before, 'disk_after' => storage_pct()]);
    return ['name' => $i['name'], 'size' => (int)$i['size'], 'freed' => $freed, 'state' => $state];
}

function storage_log(array $r): void
{
    $r += ['user_id' => null, 'owner' => '', 'file_name' => '', 'kind' => 'event', 'size' => 0, 'freed' => 0, 'by_who' => 'system', 'actor_id' => null, 'reason' => '', 'disk_before' => null, 'disk_after' => null];
    q('INSERT INTO storage_log (at,user_id,owner,file_name,kind,size,freed,by_who,actor_id,reason,disk_before,disk_after) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', [now(), $r['user_id'], mb_substr($r['owner'], 0, 190), mb_substr($r['file_name'], 0, 190),
        $r['kind'], $r['size'], $r['freed'], $r['by_who'], $r['actor_id'], mb_substr($r['reason'], 0, 300), $r['disk_before'], $r['disk_after']]);
}

/**
 * The stored files list, for one person ($owner) or everyone (null), with filters. Returns [items, more].
 * f: q (file name), user (email), kind (video, photo, picture), state, min (MB), from, to (dates), sort (new, old, big).
 */
function storage_list(?int $owner, array $f, int $page = 1, int $per = 50): array
{
    $now = now(); $temp = now(-STORAGE_TEMP_HOURS * 3600);
    $wm = []; $wl = []; $am = []; $al = [];
    $both = function (string $sql, array $args = [], ?string $lib = null) use (&$wm, &$wl, &$am, &$al) { $wm[] = $sql; array_push($am, ...$args); $wl[] = $lib ?? $sql; array_push($al, ...$args); };
    if ($owner !== null) $both('x.user_id=?', [$owner]);
    if (($f['q'] ?? '') !== '') { $like = '%' . addcslashes($f['q'], '%_\\') . '%'; $wm[] = 'x.original_name LIKE ?'; $am[] = $like; $wl[] = 'x.name LIKE ?'; $al[] = $like; }
    if ($owner === null && ($f['user'] ?? '') !== '') $both('u.email LIKE ?', ['%' . addcslashes($f['user'], '%_\\') . '%']);
    if (($f['min'] ?? 0) > 0) $both('COALESCE(x.size,0)>=?', [(int)($f['min'] * 1048576)]);
    if (($f['from'] ?? '') !== '') $both('x.created_at>=?', [$f['from'] . ' 00:00:00']);
    if (($f['to'] ?? '') !== '') $both('x.created_at<?', [date('Y-m-d', strtotime($f['to'] . ' +1 day')) . ' 00:00:00']);
    $busy = "EXISTS (SELECT 1 FROM targets t WHERE t.post_id=x.post_id AND t.status IN ('pending','publishing','failed'))";
    $st = [
        'uploading' => "x.post_id IS NULL AND x.ready=0 AND x.created_at>='$temp'", 'draft' => "x.post_id IS NULL AND x.ready=1 AND x.created_at>='$temp'", 'abandoned' => "x.post_id IS NULL AND x.created_at<'$temp'",
        'scheduled' => "EXISTS (SELECT 1 FROM targets t WHERE t.post_id=x.post_id AND t.status='pending' AND t.run_at>'$now')",
        'pending' => "EXISTS (SELECT 1 FROM targets t WHERE t.post_id=x.post_id AND t.status='pending' AND t.run_at<='$now')",
        'publishing' => "EXISTS (SELECT 1 FROM targets t WHERE t.post_id=x.post_id AND t.status='publishing')",
        'failed' => "EXISTS (SELECT 1 FROM targets t WHERE t.post_id=x.post_id AND t.status='failed') AND NOT EXISTS (SELECT 1 FROM targets t WHERE t.post_id=x.post_id AND t.status IN ('pending','publishing'))",
        'published' => "x.post_id IS NOT NULL AND NOT $busy",
    ];
    $kind = $f['kind'] ?? '';
    $state = $f['state'] ?? '';
    $useMedia = $kind !== 'picture' && !in_array($state, ['picture', 'in_use'], true);
    $useLib = in_array($kind, ['', 'picture'], true) && ($state === '' || $state === 'picture' || $state === 'in_use');
    if (in_array($kind, ['video', 'photo'], true)) { $wm[] = 'x.kind=?'; $am[] = $kind; }
    if (isset($st[$state])) $wm[] = $st[$state];
    $sql = [];
    $args = [];
    if ($useMedia) { $sql[] = "SELECT 'media' AS src, x.id, x.user_id, x.original_name AS name, x.kind, x.size, x.created_at, x.post_id, x.ready, x.path, u.email FROM media x LEFT JOIN users u ON u.id=x.user_id" . ($wm ? ' WHERE ' . implode(' AND ', $wm) : ''); array_push($args, ...$am); }
    if ($useLib) { $sql[] = "SELECT 'library' AS src, x.id, x.user_id, x.name, 'picture' AS kind, COALESCE(x.size,0) AS size, x.created_at, NULL AS post_id, 1 AS ready, x.path, u.email FROM library x LEFT JOIN users u ON u.id=x.user_id" . ($wl ? ' WHERE ' . implode(' AND ', $wl) : ''); array_push($args, ...$al); }
    if (!$sql) return [[], false];
    $order = ['old' => 'created_at, id', 'big' => 'size DESC, id DESC'][$f['sort'] ?? ''] ?? 'created_at DESC, id DESC';
    $items = rows(implode(' UNION ALL ', $sql) . " ORDER BY $order LIMIT " . ($per + 1) . ' OFFSET ' . (max(1, $page) - 1) * $per, $args);
    $more = count($items) > $per;
    $items = array_slice($items, 0, $per);
    $states = storage_states($items);
    foreach ($items as &$i) $i['state'] = $states[$i['src'] . ':' . $i['id']];
    if ($state === 'in_use' || $state === 'picture') $items = array_values(array_filter($items, fn($i) => $i['state'] === $state || $i['src'] === 'media'));
    return [$items, $more];
}

/** The person's own totals, from the database (quick, for their page). */
function storage_mine(int $userId): array
{
    $m = row("SELECT COUNT(*) AS n, COALESCE(SUM(size),0) AS b, COALESCE(SUM(IF(kind='video',size,0)),0) AS v, SUM(kind='video') AS vn, COALESCE(SUM(IF(kind='photo',size,0)),0) AS p, SUM(kind='photo') AS pn FROM media WHERE user_id=?", [$userId]);
    $l = row('SELECT COUNT(*) AS n, COALESCE(SUM(size),0) AS b FROM library WHERE user_id=?', [$userId]);
    return ['files' => (int)$m['n'] + (int)$l['n'], 'bytes' => (int)$m['b'] + (int)$l['b'], 'videos' => (int)$m['v'], 'video_n' => (int)$m['vn'], 'photos' => (int)$m['p'], 'photo_n' => (int)$m['pn'], 'pictures' => (int)$l['b'], 'picture_n' => (int)$l['n']];
}

/**
 * Measures the storage folder on disk: every file once (hard links counted once), by type and by owner.
 * Run by the timer job every 15 minutes, never by a page. Also fixes sizes the database had wrong.
 */
function storage_measure(): array
{
    $dir = storage_dir();
    $owner = []; $kind = [];
    foreach (rows('SELECT path, user_id, kind, size FROM media') as $m) { $owner[$m['path']] = (int)$m['user_id']; $kind[$m['path']] = $m['kind'] === 'video' ? 'videos' : 'images'; }
    foreach (rows('SELECT path, user_id FROM library') as $l) { $owner[$l['path']] ??= (int)$l['user_id']; $kind[$l['path']] ??= 'images'; }
    foreach (rows('SELECT file, user_id FROM lives WHERE file IS NOT NULL') as $l) { $owner[$l['file']] ??= (int)$l['user_id']; $kind[$l['file']] ??= 'videos'; }
    $by = ['videos' => 0, 'images' => 0, 'thumbs' => 0, 'temp' => 0, 'other' => 0];
    $count = ['videos' => 0, 'images' => 0, 'thumbs' => 0, 'temp' => 0, 'other' => 0];
    $users = []; $seen = []; $sizes = [];
    $it = is_dir($dir) ? new RecursiveIteratorIterator(new RecursiveDirectoryIterator($dir, FilesystemIterator::SKIP_DOTS)) : [];
    foreach ($it as $file) {
        if ($file->isLink() || !$file->isFile()) continue;
        $s = @lstat($file->getPathname());
        if (!$s) continue;
        $key = $s['dev'] . ':' . $s['ino'];
        if (isset($seen[$key])) continue;   // a hard link to a file already counted
        $seen[$key] = true;
        $bytes = (int)$s['blocks'] * 512 ?: (int)$s['size'];
        $rel = substr($file->getPathname(), strlen($dir) + 1);
        $name = basename($rel);
        $base = substr($name, 0, 40);
        if (str_contains($rel, '/')) $t = str_starts_with($rel, 'pagepics/') ? 'thumbs' : 'temp';   // cache and page pictures
        elseif (preg_match('/^[0-9a-f]{40}$/', $name)) { $t = $kind[$name] ?? 'temp'; $sizes[$name] = (int)$s['size']; }
        elseif (preg_match('/^[0-9a-f]{40}\.(t|jpg)$/', $name)) $t = 'thumbs';
        elseif (preg_match('/^[0-9a-f]{40}\./', $name) || str_starts_with($name, '.lock')) $t = 'temp';
        else $t = 'other';
        $by[$t] += $bytes; $count[$t]++;
        if (isset($owner[$base]) && $t !== 'temp') { $users[$owner[$base]] ??= [0, 0]; $users[$owner[$base]][0] += $bytes; $users[$owner[$base]][1]++; }
    }
    // Sizes from the database were what the browser said; keep the real ones.
    foreach (rows('SELECT id, path, size FROM media WHERE ready=1') as $m) if (isset($sizes[$m['path']]) && $sizes[$m['path']] !== (int)$m['size']) q('UPDATE media SET size=? WHERE id=?', [$sizes[$m['path']], $m['id']]);
    foreach (rows('SELECT id, path FROM library WHERE size IS NULL OR size=0 LIMIT 2000') as $l) if (isset($sizes[$l['path']])) q('UPDATE library SET size=? WHERE id=?', [$sizes[$l['path']], $l['id']]);
    arsort($users);
    $users = array_slice($users, 0, 200, true);
    $d = storage_disk();
    $scan = ['at' => now(), 'by' => $by, 'count' => $count, 'bytes' => array_sum($by), 'files' => array_sum($count), 'users' => array_map(fn($u) => ['b' => $u[0], 'n' => $u[1]], $users), 'disk' => $d];
    set_setting('storage_scan', json_encode($scan));
    return $scan;
}
/** The last measurement. */
function storage_scan(): array { return json_decode(setting('storage_scan'), true) ?: []; }
/** After a delete the measurement is lowered right away, without measuring again. */
function storage_scan_less(int $freed): void
{
    $s = storage_scan();
    if (!$s) return;
    $s['bytes'] = max(0, (int)$s['bytes'] - $freed);
    set_setting('storage_scan', json_encode($s));
}

/** Files the cleanup may take, in the admin's order. Temporary first, then videos, then (if allowed) photos and Pictures. */
function storage_candidates(array $c, int $limit): array
{
    $order = $c['order'] === 'largest' ? 'size DESC, id' : 'created_at, id';
    $out = [];
    $free = "x.post_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM targets t WHERE t.post_id=x.post_id AND t.status IN ('pending','publishing','failed')) AND NOT EXISTS (SELECT 1 FROM lives l WHERE l.status='open' AND l.file=x.path)";
    if (in_array('temp', $c['types'], true)) foreach (rows("SELECT 'media' AS src, id FROM media x WHERE x.post_id IS NULL AND x.created_at<? ORDER BY $order LIMIT $limit", [now(-STORAGE_TEMP_HOURS * 3600)]) as $r) $out[] = $r + ['why' => 'temp'];
    if (in_array('videos', $c['types'], true) && count($out) < $limit) foreach (rows("SELECT 'media' AS src, id FROM media x WHERE x.kind='video' AND $free ORDER BY $order LIMIT " . ($limit - count($out))) as $r) $out[] = $r + ['why' => 'video'];
    if (in_array('images', $c['types'], true) && count($out) < $limit) {
        foreach (rows("SELECT 'media' AS src, id FROM media x WHERE x.kind='photo' AND $free ORDER BY $order LIMIT " . ($limit - count($out))) as $r) $out[] = $r + ['why' => 'photo'];
        foreach (rows("SELECT 'library' AS src, id, user_id FROM library ORDER BY " . ($c['order'] === 'largest' ? 'size DESC, id' : 'created_at, id') . ' LIMIT ' . max(0, ($limit - count($out)) * 3)) as $r)
            if (count($out) < $limit && !library_in_use((int)$r['user_id'], (int)$r['id'])) $out[] = ['src' => 'library', 'id' => $r['id'], 'why' => 'picture'];
    }
    return $out;
}

/**
 * The automatic cleanup. Starts when the disk passes the trigger, then keeps going in batches of 20 (this run and the
 * next ones) until the disk is under the target, or nothing more may be deleted. $force: the admin pressed Run now.
 */
function storage_cleanup(int $seconds = 40, bool $force = false): array
{
    $lock = fopen(storage_dir() . '/.lock-cleanup', 'c') ?: null;
    if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) return ['ran' => false, 'why' => 'busy'];   // another run is cleaning
    try {
        $c = storage_conf();
        $pct = storage_pct();
        $going = setting('storage_cleaning') === '1';
        if (!$c['on'] && !$force) { if ($going) set_setting('storage_cleaning', ''); return ['ran' => false, 'why' => 'off']; }
        if (!$going && $pct < $c['trigger'] && !$force) return ['ran' => false, 'why' => 'fine'];
        // Found nothing to delete lately: look again only every 30 minutes, so the history isn't filled with the same note.
        if (!$going && !$force && setting('storage_stuck') > now(-1800)) return ['ran' => false, 'why' => 'stuck'];
        if ($pct <= $c['target']) { set_setting('storage_cleaning', ''); return ['ran' => false, 'why' => 'fine']; }
        if (!$going) {
            set_setting('storage_cleaning', '1');
            storage_log(['reason' => "Cleanup started: the disk is at $pct%, over the {$c['trigger']}% trigger. It stops at {$c['target']}%.", 'disk_before' => $pct]);
        }
        $n = 0; $bytes = 0; $end = microtime(true) + $seconds; $tried = [];
        while (microtime(true) < $end) {
            $list = array_values(array_filter(storage_candidates($c, 20), fn($x) => !isset($tried[$x['src'] . $x['id']])));
            if (!$list) {
                set_setting('storage_cleaning', '');
                if (setting('storage_stuck') < now(-6 * 3600)) storage_log(['reason' => "Cleanup stopped: nothing more can be deleted safely, and the disk is still at " . storage_pct() . "% (target {$c['target']}%). Protected files were kept. Allow more file types, or add disk space.", 'disk_before' => storage_pct()]);
                set_setting('storage_stuck', now());
                return ['ran' => true, 'deleted' => $n, 'bytes' => $bytes, 'stuck' => true];
            }
            foreach ($list as $x) {
                $tried[$x['src'] . $x['id']] = true;
                $why = ['temp' => 'Never used in a post', 'video' => 'Published video', 'photo' => 'Published photo', 'picture' => 'Picture'][$x['why']];
                try {
                    $r = storage_delete($x['src'], (int)$x['id'], null, 'auto', "Automatic cleanup: disk over {$c['trigger']}%. $why, " . ($c['order'] === 'largest' ? 'largest' : 'oldest') . ' first.');
                    $n++; $bytes += $r['freed'];
                } catch (UserError $ex) { continue; }   // it became busy since it was picked: it stays
                catch (Throwable $ex) { error_log('Storage cleanup: ' . $ex->getMessage()); }
                if (storage_pct() <= $c['target']) break;   // the disk is checked after every file (a cheap call), so it stops right at the target
            }
            if (storage_pct() <= $c['target']) {
                set_setting('storage_cleaning', '');
                set_setting('storage_stuck', '');
                storage_log(['reason' => "Cleanup finished: the disk is at " . storage_pct() . "%, under the {$c['target']}% target.", 'disk_after' => storage_pct()]);
                return ['ran' => true, 'deleted' => $n, 'bytes' => $bytes, 'stuck' => false];
            }
        }
        return ['ran' => true, 'deleted' => $n, 'bytes' => $bytes, 'stuck' => false, 'more' => true];
    } finally { flock($lock, LOCK_UN); }
}

/**
 * Temporary files. Uploads never used in a post after 24 hours, failed edits and imports, and files on disk
 * that no record points to (only after a day, so an upload that is just starting is never touched).
 */
function clean_temp_files(): int
{
    $n = 0;
    foreach (rows('SELECT id FROM media WHERE post_id IS NULL AND created_at<? ORDER BY id LIMIT 300', [now(-STORAGE_TEMP_HOURS * 3600)]) as $m) {
        try { storage_delete('media', (int)$m['id'], null, 'temp', 'Never used in a post, ' . STORAGE_TEMP_HOURS . ' hours after it was added.'); $n++; } catch (UserError) {}
    }
    // Strays: names on disk that no record uses, and leftovers of conversions.
    $dir = storage_dir();
    $known = [];
    foreach (rows('SELECT path FROM media UNION SELECT path FROM library UNION SELECT file FROM lives WHERE file IS NOT NULL') as $r) $known[(string)$r['path']] = true;
    $old = time() - 86400;
    foreach ((is_dir($dir) ? scandir($dir) : []) ?: [] as $name) {
        if (!preg_match('/^([0-9a-f]{40})(\.t|\.jpg|\.src|\.ok|\.bad)?$/', $name, $m) || isset($known[$m[1]])) continue;
        $f = "$dir/$name";
        if (!is_file($f) || is_link($f) || filemtime($f) > $old) continue;
        $s = @stat($f);
        if (@unlink($f)) {
            $n++;
            if ($s && $s['nlink'] <= 1) storage_scan_less((int)$s['blocks'] * 512);
            storage_log(['file_name' => $name, 'kind' => 'temp', 'size' => (int)($s['size'] ?? 0), 'freed' => $s && $s['nlink'] <= 1 ? (int)$s['blocks'] * 512 : 0, 'by_who' => 'temp', 'reason' => 'Leftover file that no record uses.']);
        }
    }
    foreach (glob("$dir/cache/*") ?: [] as $f) if (is_file($f) && filemtime($f) < time() - 3600) @unlink($f);
    return $n;
}

/** Photos from finished posts go to the person's Pictures (or are dropped when it is full or already there). Not a deletion rule: the file stays. */
function move_posted_photos(): void
{
    $done = "NOT EXISTS (SELECT 1 FROM targets t WHERE t.post_id=m.post_id AND (t.status IN ('pending','publishing') OR t.finished_at>?))";
    $failed = "EXISTS (SELECT 1 FROM targets t WHERE t.post_id=m.post_id AND t.status='failed')";
    // Right away when every Page got it, after 7 days when some failed (so Retry still works).
    foreach (rows("SELECT m.* FROM media m WHERE m.post_id IS NOT NULL AND m.kind='photo' AND m.ready=1 AND $done AND (NOT $failed OR m.created_at<?) LIMIT 200", [now(-60), now(-7 * 86400)]) as $m) {
        $full = (int)val('SELECT COUNT(*) FROM library WHERE user_id=?', [$m['user_id']]) >= 500;
        $twice = (int)val('SELECT COUNT(*) FROM library WHERE user_id=? AND path=?', [$m['user_id'], $m['path']]) > 0;
        if ($twice) { q('DELETE FROM media WHERE id=?', [$m['id']]); continue; }   // Pictures has it already: the file stays for Pictures
        if ($full || !is_file(media_path($m))) continue;   // stays a published photo, managed in Storage
        q('INSERT INTO library (user_id,name,path,mime,size,created_at) VALUES (?,?,?,?,?,?)', [$m['user_id'], $m['original_name'], $m['path'], $m['mime'], (int)@filesize(media_path($m)), now()]);
        q('DELETE FROM media WHERE id=?', [$m['id']]);   // the file stays: Pictures uses it now
        make_thumb(media_path($m));
    }
}

/** Run each minute by the timer job. Cheap unless there is work: measuring every 15 minutes, temporary files every hour. */
function storage_tick(): void
{
    move_posted_photos();
    $pct = storage_pct();
    $level = storage_level($pct);
    if ((string)$level !== setting('storage_level')) {
        if ($level > (int)setting('storage_level')) storage_log(['reason' => STORAGE_LEVELS[$level] . " ($pct% of the disk used).", 'disk_before' => $pct]);
        set_setting('storage_level', (string)$level);
    }
    if (setting('storage_temp_at') < now(-3600)) { set_setting('storage_temp_at', now()); clean_temp_files(); }
    $force = setting('storage_run_now') === '1';
    if ($force) set_setting('storage_run_now', '');
    storage_cleanup(40, $force);
    if (setting('storage_scan_now') === '1' || (storage_scan()['at'] ?? '') < now(-900)) { set_setting('storage_scan_now', ''); storage_measure(); }
}
