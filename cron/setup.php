<?php
// Used by setup.sh: creates the tables, the admin account and config.php.
if (PHP_SAPI !== 'cli') exit;
$root = dirname(__DIR__);
$v = fn($k) => (string)getenv($k);
if (is_file("$root/config.php")) exit("config.php already exists, so nothing was changed.\n");
$db = new PDO('mysql:host=localhost;dbname=' . $v('DB') . ';charset=utf8mb4', $v('DB_USER'), $v('DB_PASS'), [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
$sql = preg_replace('/--.*$/m', '', file_get_contents("$root/sql/schema.sql"));
foreach (array_filter(array_map('trim', preg_split('/;\s*(\n|$)/', $sql))) as $st) $db->exec($st);
$email = mb_strtolower($v('EMAIL'));
$db->prepare('INSERT INTO users (name,email,password_hash,is_admin) VALUES (?,?,?,1)')->execute(['Admin', $email, password_hash($v('ADMIN_PASS'), PASSWORD_BCRYPT)]);
$c = ['base_url' => $v('BASE_URL'), 'support_email' => $email, 'mail_from' => 'no-reply@' . $v('DOMAIN'), 'db_host' => 'localhost', 'db_name' => $v('DB'), 'db_user' => $v('DB_USER'),
    'db_pass' => $v('DB_PASS'), 'app_key' => bin2hex(random_bytes(32)), 'ffmpeg' => '/usr/bin/ffmpeg'] + require "$root/config.sample.php";
file_put_contents("$root/config.php", "<?php\n// Written by setup.sh. Keep this file private.\nreturn " . var_export($c, true) . ";\n");
echo "Tables, admin account and config.php are ready.\n";
