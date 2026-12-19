<?php
// Brings an existing database up to date. Safe to run more than once.
if (PHP_SAPI !== 'cli') exit;
require __DIR__ . '/../app/bootstrap.php';
if (!val("SHOW TABLES LIKE 'library'")) exit("This database is older than version 3. Start again with an empty database.\n");
if (!val("SHOW TABLES LIKE 'presets'")) db()->exec(<<<'SQL'
CREATE TABLE presets (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  kind ENUM('comment','button') NOT NULL,
  name VARCHAR(80) NOT NULL,
  data TEXT NOT NULL,
  UNIQUE KEY (user_id, kind, name),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
SQL);
if (!val("SHOW COLUMNS FROM rules LIKE 'sticker'")) db()->exec("ALTER TABLE rules ADD sticker VARCHAR(60) NOT NULL DEFAULT '' AFTER reply");
if (!val("SHOW COLUMNS FROM targets LIKE 'message'")) db()->exec("ALTER TABLE targets ADD message TEXT NULL AFTER page_name");
if (!val("SHOW COLUMNS FROM fb_pages LIKE 'checked_at'")) {
    db()->exec("ALTER TABLE fb_pages ADD checked_at DATETIME NULL AFTER token");
    // Comments are now remembered by the last part of their id, so none is answered a second time.
    db()->exec("UPDATE IGNORE replies SET comment_id=SUBSTRING_INDEX(comment_id,'_',-1)");
}
foreach ([
    ['users', 'discount', "discount INT NOT NULL DEFAULT 0"],
    ['users', 'discount_until', "discount_until DATETIME NULL"],
    ['users', 'max_accounts', "max_accounts INT NULL"],
    ['users', 'daily_posts', "daily_posts INT NULL"],
    ['users', 'blocked', "blocked TINYINT NOT NULL DEFAULT 0"],
    ['users', 'blocked_why', "blocked_why VARCHAR(300) NOT NULL DEFAULT ''"],
    ['users', 'note', "note VARCHAR(1000) NOT NULL DEFAULT ''"],
    ['users', 'last_seen', "last_seen DATETIME NULL"],
    ['orders', 'full_amount', "full_amount DECIMAL(10,2) NOT NULL DEFAULT 0"],
    ['orders', 'why', "why VARCHAR(200) NOT NULL DEFAULT ''"],
    ['orders', 'coupon_id', "coupon_id INT UNSIGNED NULL"],
    ['users', 'avatar', 'avatar TINYINT NOT NULL DEFAULT 0'],
    ['users', 'billing', "billing VARCHAR(300) NOT NULL DEFAULT ''"],
    ['targets', 'likes', 'likes INT NULL'],
    ['targets', 'comments', 'comments INT NULL'],
    ['targets', 'shares', 'shares INT NULL'],
    ['targets', 'stats_at', 'stats_at DATETIME NULL'],
    ['orders', 'by_admin', 'by_admin TINYINT NOT NULL DEFAULT 0'],
    ['orders', 'note', "note VARCHAR(300) NOT NULL DEFAULT ''"],
    ['orders', 'method', "method VARCHAR(20) NOT NULL DEFAULT ''"],
    ['users', 'gift', "gift VARCHAR(400) NOT NULL DEFAULT ''"],
    ['users', 'role', "role VARCHAR(20) NOT NULL DEFAULT ''"],
    ['users', 'notes_seen', 'notes_seen DATETIME NULL'],
    ['targets', 'progress', 'progress TINYINT NULL'],
    ['targets', 'user_id', 'user_id INT UNSIGNED NULL AFTER post_id'],
    ['library', 'size', 'size BIGINT UNSIGNED NULL AFTER mime'],
    ['media', 'upload_key', 'upload_key VARCHAR(40) NULL AFTER fb_ref'],
] as [$table, $column, $how]) if (!val("SHOW COLUMNS FROM $table LIKE '$column'")) db()->exec("ALTER TABLE $table ADD $how");
db()->exec("ALTER TABLE presets MODIFY kind ENUM('comment','button','headline','link') NOT NULL");
foreach ([
    'storage_log' => <<<'SQL'
CREATE TABLE storage_log (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  at DATETIME NOT NULL,
  user_id INT UNSIGNED NULL,        -- the file's owner
  owner VARCHAR(190) NOT NULL DEFAULT '',
  file_name VARCHAR(190) NOT NULL DEFAULT '',
  kind VARCHAR(10) NOT NULL DEFAULT 'event',   -- video, photo, picture, temp or event
  size BIGINT UNSIGNED NOT NULL DEFAULT 0,
  freed BIGINT UNSIGNED NOT NULL DEFAULT 0,    -- bytes really freed on disk
  by_who VARCHAR(10) NOT NULL DEFAULT 'system', -- admin, user, auto, temp or system
  actor_id INT UNSIGNED NULL,
  reason VARCHAR(300) NOT NULL DEFAULT '',
  disk_before FLOAT NULL,
  disk_after FLOAT NULL,
  KEY (at), KEY owner_at (user_id, at), KEY by_at (by_who, at),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
SQL,
    'invoices' => <<<'SQL'
CREATE TABLE invoices (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  order_id INT UNSIGNED NOT NULL UNIQUE,
  user_id INT UNSIGNED NOT NULL,
  data TEXT NOT NULL,
  created_at DATETIME NOT NULL,
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
SQL,
    'coupons' => <<<'SQL'
CREATE TABLE coupons (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(40) NOT NULL UNIQUE,
  percent INT NOT NULL,
  plan_id INT UNSIGNED NULL,
  max_uses INT NOT NULL DEFAULT 0,
  expires_at DATETIME NULL,
  active TINYINT NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL,
  FOREIGN KEY (plan_id) REFERENCES plans(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
SQL,
    'payments' => <<<'SQL'
CREATE TABLE payments (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  order_id INT UNSIGNED NOT NULL,
  method ENUM('payway','khqr') NOT NULL,
  ref VARCHAR(64) NOT NULL UNIQUE,
  amount DECIMAL(14,2) NOT NULL,
  currency CHAR(3) NOT NULL,
  data TEXT NULL,
  status ENUM('pending','paid') NOT NULL DEFAULT 'pending',
  proof VARCHAR(190) NULL UNIQUE,
  expires_at DATETIME NOT NULL,
  checked_at DATETIME NULL,
  paid_at DATETIME NULL,
  created_at DATETIME NOT NULL,
  KEY (status, created_at),
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
SQL,
    'admin_log' => <<<'SQL'
CREATE TABLE admin_log (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  admin_id INT UNSIGNED NULL,
  what VARCHAR(300) NOT NULL,
  created_at DATETIME NOT NULL,
  FOREIGN KEY (admin_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
SQL,
    'server_stats' => <<<'SQL'
CREATE TABLE server_stats (
  at DATETIME PRIMARY KEY,
  cpu FLOAT NULL,
  load1 FLOAT NOT NULL DEFAULT 0,
  mem_used INT NOT NULL DEFAULT 0,
  mem_total INT NOT NULL DEFAULT 0,
  disk_used FLOAT NOT NULL DEFAULT 0,
  disk_total FLOAT NOT NULL DEFAULT 0,
  workers SMALLINT NOT NULL DEFAULT 0,
  late INT NOT NULL DEFAULT 0,
  busy INT NOT NULL DEFAULT 0,
  online INT NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
SQL,
] as $table => $sql) if (!val("SHOW TABLES LIKE '$table'")) db()->exec($sql);
// Payment details moved to the settings page.
foreach (['payment_instructions', 'payment_qr_url'] as $k) q("INSERT IGNORE INTO settings (name,value) SELECT CONCAT('cfg.',name),value FROM settings WHERE name=?", [$k]);
// Plans that still have the old default names get the new ones. Names an admin chose stay.
if (array_column(rows("SELECT id,name FROM plans WHERE id<=4 ORDER BY id"), 'name') === ['Free', 'Starter', 'Shop', 'Agency']) foreach ([1 => 'Fan', 2 => 'Creator', 3 => 'Star', 4 => 'Studio'] as $pid => $pn) q('UPDATE plans SET name=? WHERE id=?', [$pn, $pid]);
// Seven levels, from Free to Enterprise. Only sites that still use an earlier default set change; plans an admin renamed stay.
$names = array_column(rows('SELECT id,name FROM plans WHERE id<=4 ORDER BY id'), 'name');
if (in_array($names, [['Fan', 'Creator', 'Star', 'Studio'], ['Starter', 'Basic', 'Standard', 'Premium']], true)) {
    $seven = [[1, 'Free', 0, 1, 1, 5, 0, 0, 0, 0, 0, 0, 0, 0], [2, 'Starter', 2.99, 2, 3, 50, 4, 1, 0, 0, 1, 0, 0, 1], [3, 'Basic', 3.99, 3, 5, 100, 10, 1, 1, 1, 1, 0, 0, 2], [4, 'Standard', 4.99, 4, 10, 300, 10, 1, 1, 1, 1, 1, 1, 4],
        [0, 'Premium', 7.99, 5, 20, 600, 10, 1, 1, 1, 1, 1, 1, 6], [0, 'Professional', 12.99, 6, 50, 1500, 10, 1, 1, 1, 1, 1, 1, 10], [0, 'Enterprise', 19.99, 7, 120, 4000, 10, 1, 1, 1, 1, 1, 1, 20]];
    foreach ($seven as [$id, $name, $price, $sort]) if ($id) q('UPDATE plans SET name=?, sort=? WHERE id=?', [$name, $sort, $id]);
    foreach ($seven as $p) if (!$p[0] && !val('SELECT id FROM plans WHERE name=?', [$p[1]])) q('INSERT INTO plans (name,price,sort,max_accounts,daily_posts,max_photos,can_video,can_reel,can_schedule,can_carousel,can_story,can_live,max_rules) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', array_slice($p, 1));
    q('UPDATE plans SET sort=sort+10 WHERE id>4 AND name NOT IN (?,?,?)', ['Premium', 'Professional', 'Enterprise']);
}
// The old default headline moves to the new one. A headline the admin wrote stays.
q("UPDATE settings SET value='One click, post to every Page' WHERE name='cfg.home_title' AND value='Write on the post. Send it everywhere.'");
// The old default prices move to the new ones. Prices an admin chose stay.
if (array_map('floatval', array_column(rows('SELECT price FROM plans WHERE id IN (2,3,4) ORDER BY id'), 'price')) === [3.0, 4.0, 10.0]) foreach ([2 => 2.99, 3 => 3.99, 4 => 4.99] as $pid => $pp) q('UPDATE plans SET price=? WHERE id=?', [$pp, $pid]);
// The old shop stickers were replaced. Replies and saved comments that used one keep their words.
$gone = ['thank-you','thank-you-khmer','happy','sale','sale-khmer','new','order-now','best-price','free-delivery','in-stock','sold-out','gift','message-us','good-morning','coffee'];
$marks = implode(',', array_fill(0, count($gone), '?'));
q("UPDATE rules SET sticker='' WHERE sticker IN ($marks)", $gone);
foreach (rows('SELECT id,data FROM presets WHERE kind=\'comment\'') as $pr) { $d = json_decode($pr['data'], true) ?: []; if (in_array($d['sticker'] ?? '', $gone, true)) { $d['sticker'] = ''; q('UPDATE presets SET data=? WHERE id=?', [json_encode($d, JSON_UNESCAPED_UNICODE), $pr['id']]); } }
// People who paid before invoices existed get theirs, in the order they paid.
foreach (rows("SELECT o.* FROM orders o LEFT JOIN invoices i ON i.order_id=o.id WHERE o.status='approved' AND i.id IS NULL ORDER BY o.decided_at, o.id") as $o) invoice_for($o);
foreach (['swap_used' => 'INT NOT NULL DEFAULT 0', 'io_busy' => 'FLOAT NULL', 'videos' => 'SMALLINT NOT NULL DEFAULT 0', 'reqs' => 'INT NOT NULL DEFAULT 0', 'req_p95' => 'INT NULL', 'req_slow' => 'INT NOT NULL DEFAULT 0'] as $c => $how)
    if (!val("SHOW COLUMNS FROM server_stats LIKE '$c'")) db()->exec("ALTER TABLE server_stats ADD $c $how");
// Each Page's row knows its owner, so a person's lists never need to read everyone's posts.
while (q('UPDATE targets t JOIN posts p ON p.id=t.post_id SET t.user_id=p.user_id WHERE t.user_id IS NULL AND t.id IN (SELECT id FROM (SELECT id FROM targets WHERE user_id IS NULL LIMIT 5000) x)')->rowCount());
if (!val("SHOW INDEX FROM media WHERE Key_name='upload_key'")) db()->exec('ALTER TABLE media ADD UNIQUE KEY upload_key (user_id, upload_key)');
// Indexes so busy pages and the timer job stay quick as the tables grow.
foreach ([['targets', 'finished', 'status, finished_at'], ['targets', 'comment_due', 'comment_status, comment_after'], ['users', 'last_seen', 'last_seen'], ['orders', 'decided', 'status, decided_at'], ['lives', 'state', 'status'], ['media', 'created', 'created_at'], ['posts', 'user_made', 'user_id, created_at'], ['targets', 'user_state', 'user_id, status, finished_at'], ['targets', 'user_wait', 'user_id, status, run_at'], ['targets', 'user_time', 'user_id, run_at'], ['replies', 'made', 'created_at'], ['media', 'path', 'path'], ['library', 'path', 'path'], ['media', 'user_kind', 'user_id, kind, created_at'], ['fb_pages', 'checked', 'checked_at']] as [$table, $name, $cols])
    if (!val("SHOW INDEX FROM $table WHERE Key_name=?", [$name])) db()->exec("ALTER TABLE $table ADD KEY $name ($cols)");
echo "Database is up to date.\n";
