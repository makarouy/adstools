<?php
/**
 * The stored files list with filters, used by My Storage (one person's files) and Admin > Storage (everyone's).
 * $owner: the person's id, or null for the admin view. $base: the page's address without filters.
 * Every query is limited to $owner on the server; nothing here relies on hiding things in the page.
 */
function storage_files_view(?int $owner, string $base, array $extra = []): void
{
    $f = [
        'q' => mb_substr(query('q'), 0, 100), 'user' => $owner === null ? mb_substr(query('user'), 0, 100) : '',
        'kind' => isset(STORAGE_KINDS[query('kind')]) ? query('kind') : '', 'state' => isset(STORAGE_STATUS[query('state')]) ? query('state') : '',
        'min' => max(0, (float)query('min')), 'from' => preg_match('/^\d{4}-\d{2}-\d{2}$/', query('from')) ? query('from') : '', 'to' => preg_match('/^\d{4}-\d{2}-\d{2}$/', query('to')) ? query('to') : '',
        'sort' => in_array(query('sort'), ['old', 'big'], true) ? query('sort') : '',
    ];
    $n = max(1, (int)query('page'));
    [$items, $more] = storage_list($owner, $f, $n);
    $keep = array_filter($f + $extra, fn($v) => $v !== '' && $v !== 0 && $v !== 0.0);
    $link = fn(array $x) => url($base . (str_contains($base, '?') ? '&' : '?') . http_build_query($x + $keep));
    $back = $base . (str_contains($base, '?') ? '&' : '?') . http_build_query($keep + ($n > 1 ? ['page' => $n] : []));
    $tag = fn($s) => ['published' => 'published', 'scheduled' => 'pending', 'pending' => 'pending', 'publishing' => 'pending', 'failed' => 'failed', 'live' => 'pending', 'in_use' => 'pending'][$s] ?? '';
    [$path, $qs] = array_pad(explode('?', $base, 2), 2, '');
    parse_str($qs, $hidden); ?>
<form class="bar storefilter" method="get" action="<?= url($path) ?>"><?php foreach ($hidden + $extra as $k => $v): ?><input type="hidden" name="<?= e($k) ?>" value="<?= e($v) ?>"><?php endforeach ?>
<label>File name<input type="search" name="q" value="<?= e($f['q']) ?>"></label>
<?php if ($owner === null): ?><label>Owner's email<input type="search" name="user" value="<?= e($f['user']) ?>"></label><?php endif ?>
<label>Type<select name="kind"><option value="">All</option><?php foreach (STORAGE_KINDS as $k => $l): ?><option value="<?= $k ?>"<?= $f['kind'] === $k ? ' selected' : '' ?>><?= $l ?></option><?php endforeach ?></select></label>
<label>Status<select name="state"><option value="">All</option><?php foreach (STORAGE_STATUS as $k => $l): ?><option value="<?= $k ?>"<?= $f['state'] === $k ? ' selected' : '' ?>><?= $l ?></option><?php endforeach ?></select></label>
<label>At least (MB)<input type="number" name="min" min="0" step="1" value="<?= $f['min'] ? e((string)$f['min']) : '' ?>" inputmode="numeric"></label>
<label>From<input type="date" name="from" value="<?= e($f['from']) ?>"></label><label>To<input type="date" name="to" value="<?= e($f['to']) ?>"></label>
<label>Order<select name="sort"><option value="">Newest first</option><option value="old"<?= $f['sort'] === 'old' ? ' selected' : '' ?>>Oldest first</option><option value="big"<?= $f['sort'] === 'big' ? ' selected' : '' ?>>Largest first</option></select></label>
<button class="primary">Show</button></form>
<form method="post" id="delone" data-confirm="Delete this file?"><?= csrf_field() ?><input type="hidden" name="do" value="delete"><input type="hidden" name="back" value="<?= e($back) ?>"></form>
<section class="panel storefiles"><?php if (!$items): ?><p class="muted">No files match.</p><?php else: ?>
<form method="post" id="many" class="pickbar" data-many data-confirm="Delete the selected files? Files that are still in use are kept."><?= csrf_field() ?><input type="hidden" name="do" value="delete"><input type="hidden" name="back" value="<?= e($back) ?>"><label class="check"><input type="checkbox" class="pickall"><span>Select all</span></label><strong class="picked">None selected</strong><button class="danger pickgo" disabled><?= icon('trash') ?>Delete selected</button></form>
<div class="storewrap"><table class="table storetable"><thead><tr><th class="tick" aria-label="Select"></th><th>File</th><?php if ($owner === null): ?><th>Owner</th><?php endif ?><th>Type</th><th>Size</th><th>Added</th><th>Status</th><th aria-label="Delete"></th></tr></thead><tbody>
<?php foreach ($items as $i): $key = $i['src'] . ':' . $i['id']; $why = storage_blocker($i['state']); $mb = nice_bytes((float)$i['size']); ?>
<tr><td class="tick"><?php if (!$why): ?><input type="checkbox" form="many" name="ids[]" value="<?= e($key) ?>" aria-label="Select <?= e($i['name']) ?>"><?php endif ?></td>
<td class="storename"><?php if ($owner !== null): ?><a href="<?= e($i['src'] === 'library' ? url('image.php?id=' . (int)$i['id']) : url('media.php?id=' . (int)$i['id'])) ?>" target="_blank" rel="noopener"><?= e($i['name']) ?></a><?php else: ?><?= e($i['name']) ?><?php endif ?></td>
<?php if ($owner === null): ?><td><?php if ($i['email'] !== null): ?><a href="<?= url('admin.php?s=users&id=' . (int)$i['user_id']) ?>"><?= e($i['email']) ?></a><?php endif ?></td><?php endif ?>
<td><?= STORAGE_KINDS[$i['kind']] ?? e($i['kind']) ?></td><td><?= $mb ?></td><td><?= when($i['created_at']) ?></td>
<td><span class="tag <?= $tag($i['state']) ?>"><?= STORAGE_STATUS[$i['state']] ?></span></td>
<td><?php if ($why): ?><small class="muted" title="<?= e($why) ?>">Kept</small><?php else: ?><button class="danger small" form="delone" name="ids[]" value="<?= e($key) ?>" data-ask="<?= e('Delete “' . $i['name'] . '” (' . $mb . ')? It is removed from the server and can’t be brought back. Posts already on Facebook stay.') ?>">Delete</button><?php endif ?></td></tr>
<?php endforeach ?></tbody></table></div><?php endif ?></section>
<p class="pager"><?php if ($n > 1): ?><a href="<?= e($link(['page' => $n - 1])) ?>">Previous page</a><?php endif; if ($more): ?><a href="<?= e($link(['page' => $n + 1])) ?>">Next page</a><?php endif ?></p>
<?php
}

/** Storage cards: a meter and a few numbers. */
function storage_card(string $label, string $value, ?float $pct, string $small, string $level = ''): string
{
    $lvl = $level ?: ($pct === null ? '' : ($pct >= 90 ? 'bad' : ($pct >= 70 ? 'warn' : 'ok')));
    return '<div class="tile ' . $lvl . '"><span>' . $label . '</span><strong>' . $value . '</strong>'
        . ($pct === null ? '' : '<div class="track" role="meter" aria-valuenow="' . (int)$pct . '" aria-valuemin="0" aria-valuemax="100" aria-label="' . e($label) . '"><span data-w="' . (int)min(100, $pct) . '"></span></div>')
        . '<small>' . $small . '</small></div>';
}

/** Deleted files, newest first. $owner: only that person's (My Storage). */
function storage_history_view(?int $owner, string $base, int $per = 50): void
{
    $w = ['1']; $a = [];
    if ($owner !== null) { $w[] = "user_id=? AND kind<>'event'"; $a[] = $owner; }
    $by = $owner === null && in_array(query('by'), ['admin', 'user', 'auto', 'temp', 'system'], true) ? query('by') : '';
    if ($by !== '') { $w[] = 'by_who=?'; $a[] = $by; }
    $find = $owner === null ? mb_substr(query('hq'), 0, 100) : '';
    if ($find !== '') { $w[] = '(file_name LIKE ? OR owner LIKE ? OR reason LIKE ?)'; $like = '%' . addcslashes($find, '%_\\') . '%'; array_push($a, $like, $like, $like); }
    $n = max(1, (int)query('hpage'));
    $list = rows('SELECT * FROM storage_log WHERE ' . implode(' AND ', $w) . ' ORDER BY id DESC LIMIT ' . ($per + 1) . ' OFFSET ' . ($n - 1) * $per, $a);
    $more = count($list) > $per; $list = array_slice($list, 0, $per);
    $who = ['admin' => 'Admin', 'user' => $owner === null ? 'Owner' : 'You', 'auto' => 'Auto Cleanup', 'temp' => 'Temporary files rule', 'system' => 'Storage'];
    $link = fn(array $x) => url($base . (str_contains($base, '?') ? '&' : '?') . http_build_query(array_filter($x + ['by' => $by, 'hq' => $find]))); ?>
<?php if ($owner === null): [$path, $qs] = array_pad(explode('?', $base, 2), 2, ''); parse_str($qs, $hidden); ?><form class="bar" method="get" action="<?= url($path) ?>"><?php foreach ($hidden as $k => $v): ?><input type="hidden" name="<?= e($k) ?>" value="<?= e($v) ?>"><?php endforeach ?><label>Find<input type="search" name="hq" value="<?= e($find) ?>" placeholder="File, owner or reason"></label><label>Deleted by<select name="by"><option value="">Anyone</option><?php foreach ($who as $k => $l): ?><option value="<?= $k ?>"<?= $by === $k ? ' selected' : '' ?>><?= $l ?></option><?php endforeach ?></select></label><button>Show</button></form><?php endif ?>
<?php if (!$list): ?><p class="muted">Nothing yet.</p><?php else: ?><div class="storewrap"><table class="table storetable"><thead><tr><th>When</th><th>File</th><?php if ($owner === null): ?><th>Owner</th><?php endif ?><th>Size</th><th>By</th><th>Why</th><?php if ($owner === null): ?><th>Disk before → after</th><?php endif ?></tr></thead><tbody>
<?php foreach ($list as $r): ?><tr><td><?= when($r['at']) ?></td><td class="storename"><?= $r['kind'] === 'event' ? '<em>' . e('Note') . '</em>' : e($r['file_name']) ?></td><?php if ($owner === null): ?><td><?= e($r['owner']) ?></td><?php endif ?><td><?= $r['kind'] === 'event' ? '' : nice_bytes((float)$r['size']) ?></td><td><?= $who[$r['by_who']] ?? e($r['by_who']) ?></td><td class="storewhy"><?= e($r['reason']) ?></td><?php if ($owner === null): ?><td><?= $r['disk_before'] !== null ? round((float)$r['disk_before'], 1) . '%' : '' ?><?= $r['disk_after'] !== null ? ' → ' . round((float)$r['disk_after'], 1) . '%' : '' ?></td><?php endif ?></tr><?php endforeach ?>
</tbody></table></div><?php endif ?>
<p class="pager"><?php if ($n > 1): ?><a href="<?= e($link(['hpage' => $n - 1])) ?>">Newer</a><?php endif; if ($more): ?><a href="<?= e($link(['hpage' => $n + 1])) ?>">Older</a><?php endif ?></p>
<?php
}
