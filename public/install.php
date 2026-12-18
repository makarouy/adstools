<?php
// First-time setup. It stops working as soon as config.php exists.
declare(strict_types=1);
$root = dirname(__DIR__);
if (is_file("$root/config.php")) { http_response_code(404); exit('Not found.'); }
$h = fn($s) => htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');
$in = fn($k, $d = '') => is_string($_POST[$k] ?? null) ? trim($_POST[$k]) : $d;
$need = [];
if (PHP_VERSION_ID < 80100) $need[] = 'PHP 8.1 or newer (this server has ' . PHP_VERSION . ')';
foreach (['curl', 'pdo_mysql', 'openssl', 'mbstring', 'fileinfo'] as $x) if (!extension_loaded($x)) $need[] = "the PHP extension $x";
if (!is_writable("$root/storage/uploads")) $need[] = 'the folder storage/uploads to be writable';
$https = ($_SERVER['HTTPS'] ?? '') === 'on' || ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https';
$guess = ($https ? 'https' : 'http') . '://' . ($_SERVER['HTTP_HOST'] ?? 'localhost') . rtrim(dirname(strtok($_SERVER['REQUEST_URI'], '?')), '/');
$error = $manual = '';
if ($_SERVER['REQUEST_METHOD'] === 'POST' && !$need) {
    try {
        $email = mb_strtolower($in('email'));
        $pw = (string)($_POST['password'] ?? '');
        $base = rtrim($in('base_url'), '/');
        if (!preg_match('~^https?://[^\s/]+~', $base)) throw new RuntimeException('The site address must start with https://');
        if ($in('name') === '' || !filter_var($email, FILTER_VALIDATE_EMAIL)) throw new RuntimeException('Enter your name and a valid email address.');
        if (mb_strlen($pw) < 8 || strlen($pw) > 72) throw new RuntimeException('Use a password with 8 to 72 characters.');
        try {
            $db = new PDO('mysql:host=' . $in('db_host') . ';dbname=' . $in('db_name') . ';charset=utf8mb4', $in('db_user'), (string)($_POST['db_pass'] ?? ''), [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
        } catch (PDOException $ex) { throw new RuntimeException('The database didn’t accept these details. Check the name, user and password in your hosting panel.'); }
        if ($db->query('SHOW TABLES')->fetch()) throw new RuntimeException('That database isn’t empty. Create a new, empty one for adstools.');
        $sql = preg_replace('/--.*$/m', '', file_get_contents("$root/sql/schema.sql"));
        foreach (array_filter(array_map('trim', preg_split('/;\s*(\n|$)/', $sql))) as $st) $db->exec($st);
        $db->prepare('INSERT INTO users (name,email,password_hash,is_admin) VALUES (?,?,?,1)')->execute([mb_substr($in('name'), 0, 100), $email, password_hash($pw, PASSWORD_BCRYPT)]);
        $c = ['base_url' => $base, 'support_email' => $email, 'mail_from' => 'no-reply@' . parse_url($base, PHP_URL_HOST),
            'db_host' => $in('db_host'), 'db_name' => $in('db_name'), 'db_user' => $in('db_user'), 'db_pass' => (string)($_POST['db_pass'] ?? ''), 'app_key' => bin2hex(random_bytes(32))] + require "$root/config.sample.php";
        $php = "<?php\n// Written by install.php. Keep this file private.\nreturn " . var_export($c, true) . ";\n";
        if (@file_put_contents("$root/config.php", $php, LOCK_EX) === strlen($php)) {
            @chmod("$root/config.php", 0640);
            header('Location: login.php');
            exit;
        }
        $manual = $php;
    } catch (RuntimeException $ex) { $error = $ex instanceof PDOException ? 'The database tables couldn’t be created. Empty the database and try again.' : $ex->getMessage(); }
}
?><!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Set up adstools</title><link rel="stylesheet" href="assets/app.css"></head>
<body class="setup"><main class="narrow"><h1>Set up adstools</h1>
<?php if ($need): ?><p class="notice bad">This server still needs: <?= $h(implode(', ', $need)) ?>.</p><p>Ask your hosting company to fix this, then reload the page.</p>
<?php elseif ($manual): ?><p class="notice bad">Almost done. The server can’t create config.php itself.</p><p>Create a file named config.php in the adstools folder, next to config.sample.php, and paste this into it. Then <a href="login.php">log in</a>.</p><textarea rows="16" readonly><?= $h($manual) ?></textarea>
<?php else: if ($error): ?><p class="notice bad" role="alert"><?= $h($error) ?></p><?php endif ?>
<form method="post" class="stack"><h2>Your site</h2><label>Site address<input name="base_url" required value="<?= $h($in('base_url', $guess)) ?>"></label>
<h2>Database</h2><p>Create an empty MySQL database in your hosting panel first.</p><label>Host<input name="db_host" required value="<?= $h($in('db_host', 'localhost')) ?>"></label><label>Database name<input name="db_name" required value="<?= $h($in('db_name')) ?>"></label><label>Database user<input name="db_user" required value="<?= $h($in('db_user')) ?>"></label><label>Database password<input type="password" name="db_pass" autocomplete="off"></label>
<h2>Your admin account</h2><label>Name<input name="name" required value="<?= $h($in('name')) ?>"></label><label>Email<input type="email" name="email" required value="<?= $h($in('email')) ?>"></label><label>Password<input type="password" name="password" required minlength="8" maxlength="72" autocomplete="new-password"><small>At least 8 characters</small></label>
<button class="primary">Install</button></form><?php endif ?></main></body></html>
