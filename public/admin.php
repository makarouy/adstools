<?php
require __DIR__ . '/../app/bootstrap.php';
$u = require_admin();
const ROOMS = ['overview' => 'Overview', 'functions' => 'Functions', 'users' => 'Users', 'orders' => 'Payments', 'paylog' => 'Payment log', 'plans' => 'Plans', 'coupons' => 'Discount codes', 'home' => 'Home page', 'general' => 'Site settings', 'legal' => 'Contact and terms', 'facebook' => 'Facebook app', 'payment' => 'Payment methods', 'email' => 'Email', 'server' => 'Server', 'storage' => 'Storage', 'roles' => 'Staff and roles', 'log' => 'Activity'];
$mine = array_filter(ROOMS, fn($k) => can($u, ROOM_PERM[$k]), ARRAY_FILTER_USE_KEY);
if (!$mine) { http_response_code(404); exit('Page not found.'); }
$room = isset($mine[query('s')]) ? query('s') : array_key_first($mine);
$error = on_post(function () use ($room, $u) {
    require __DIR__ . '/../app/admin/actions.php';
    admin_action($room, $u);
});
require_once __DIR__ . '/../app/stats.php';
if ($room === 'overview' && query('csv')) admin_csv(admin_range());
if ($room === 'orders' && query('csv')) log_csv(payment_log(null, 5000), 'payment-log.csv');
if ($room === 'paylog' && query('csv')) { $r = admin_range(); log_csv(payment_log(null, 5000, null, ['a' => query('order') || $r['pick'] === 'all' ? '' : $r['a'], 'b' => $r['b'], 'q' => query('q'), 'method' => query('method'), 'type' => query('type'), 'order' => (int)query('order')]), 'payment-log-' . $r['from']->format('Y-m-d') . '-to-' . $r['to']->format('Y-m-d') . '.csv'); }
page_top(ROOMS[$room] . ' - Admin', $u, 'admin.php');
$review = (int)val("SELECT COUNT(*) FROM orders WHERE status='review'");
echo '<div class="office"><nav class="side" aria-label="Admin">';
foreach ($mine as $k => $l) echo '<a href="', url("admin.php?s=$k"), '"', $k === $room ? ' aria-current="page"' : '', '>', $l, $k === 'orders' && $review ? " <span class=\"badge\">$review</span>" : '', '</a>';
echo '</nav><div>';
require __DIR__ . '/../app/admin/' . (isset(setting_fields()[$room]) ? 'fields' : $room) . '.php';
echo '</div></div>';
page_bottom();
