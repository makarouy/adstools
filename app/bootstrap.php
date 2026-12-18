<?php
declare(strict_types=1);

$configFile = getenv('ADSTOOLS_CONFIG') ?: __DIR__ . '/../config.php';
if (!is_file($configFile)) {
    if (PHP_SAPI !== 'cli' && is_file(__DIR__ . '/../public/install.php')) { header('Location: install.php'); exit; }
    http_response_code(500);
    exit('Setup is not finished: there is no config.php yet.');
}
$GLOBALS['config'] = require $configFile;
if (!preg_match('/^[0-9a-f]{64}$/', (string)$GLOBALS['config']['app_key'])) {
    http_response_code(500);
    exit('Setup is not finished: app_key in config.php must be 64 hex characters.');
}

date_default_timezone_set('UTC');
mb_internal_encoding('UTF-8');
ini_set('display_errors', PHP_SAPI === 'cli' ? '1' : '0');
ini_set('log_errors', '1');

class UserError extends RuntimeException {}   // safe to show to the person

const FOREVER = '9999-12-31 00:00:00';   // a plan with no end date

function db(): PDO
{
    static $pdo;
    if (!$pdo) {
        $pdo = new PDO('mysql:host=' . cfg('db_host') . ';dbname=' . cfg('db_name') . ';charset=utf8mb4',
            cfg('db_user'), cfg('db_pass'), [
                PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                PDO::ATTR_EMULATE_PREPARES => false,
            ]);
        $pdo->exec("SET time_zone = '+00:00'");
    }
    return $pdo;
}
function q(string $sql, array $args = []): PDOStatement
{
    $st = db()->prepare($sql);
    $st->execute($args);
    return $st;
}
function row(string $sql, array $args = []): ?array { return q($sql, $args)->fetch() ?: null; }
function rows(string $sql, array $args = []): array { return q($sql, $args)->fetchAll(); }
function val(string $sql, array $args = []) { return q($sql, $args)->fetchColumn(); }
function now(int $offset = 0): string { return gmdate('Y-m-d H:i:s', time() + $offset); }


function e($s): string { return htmlspecialchars((string)$s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8'); }
function url(string $path = ''): string { return rtrim(cfg('base_url'), '/') . '/' . $path; }
function redirect(string $path): never { header('Location: ' . url($path)); exit; }
function input(string $key): string { $v = $_POST[$key] ?? ''; return is_string($v) ? trim($v) : ''; }
function query(string $key): string { $v = $_GET[$key] ?? ''; return is_string($v) ? trim($v) : ''; }
/** A date the browser turns into the visitor's own time zone. */
function when(?string $utc, string $empty = 'Never'): string
{
    if (!$utc) return e($empty);
    if ($utc >= FOREVER) return 'no end date';
    return '<time data-utc="' . e(str_replace(' ', 'T', $utc)) . 'Z">' . e(substr($utc, 0, 16)) . ' UTC</time>';
}

/* Facebook tokens are encrypted before they reach the database. */
function encrypt(string $plain): string
{
    $iv = random_bytes(12);
    $tag = '';
    $c = openssl_encrypt($plain, 'aes-256-gcm', hex2bin(cfg('app_key')), OPENSSL_RAW_DATA, $iv, $tag);
    return base64_encode($iv . $tag . $c);
}
function decrypt(string $stored): string
{
    $b = base64_decode($stored);
    $p = openssl_decrypt(substr($b, 28), 'aes-256-gcm', hex2bin(cfg('app_key')), OPENSSL_RAW_DATA, substr($b, 0, 12), substr($b, 12, 16));
    if ($p === false) throw new UserError('The saved Facebook connection can’t be read. Reconnect the account.');
    return $p;
}

require __DIR__ . '/settings.php';
require __DIR__ . '/i18n.php';
require __DIR__ . '/auth.php';
require __DIR__ . '/payments.php';
require __DIR__ . '/invoices.php';
require __DIR__ . '/profile.php';
require __DIR__ . '/roles.php';
require __DIR__ . '/site.php';
require __DIR__ . '/plans_view.php';
require __DIR__ . '/tips.php';
require __DIR__ . '/facebook.php';
require __DIR__ . '/posts.php';
require __DIR__ . '/media.php';
require __DIR__ . '/extras.php';
require __DIR__ . '/import.php';
require __DIR__ . '/worker.php';
require __DIR__ . '/storage.php';
require __DIR__ . '/server.php';
require __DIR__ . '/layout.php';

if (PHP_SAPI !== 'cli') {
    header("Content-Security-Policy: default-src 'self'; img-src 'self' https: data: blob:; media-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
    header('X-Content-Type-Options: nosniff');
    header('Referrer-Policy: strict-origin-when-cross-origin');
    $https = str_starts_with(cfg('base_url'), 'https://');
    ini_set('session.use_strict_mode', '1');
    session_name('adstools');
    session_set_cookie_params(['path' => '/', 'httponly' => true, 'secure' => $https, 'samesite' => 'Lax']);
    if (!defined('NO_SESSION')) session_start();   // the word list and app manifest don't need to know who is asking
    // ?lang=km or ?lang=en switches the language, then the address is cleaned.
    if (isset($_GET['lang']) && is_string($_GET['lang']) && isset(['km' => 1, 'en' => 1][$_GET['lang']]) && $_SERVER['REQUEST_METHOD'] === 'GET') {
        setcookie('lang', $_GET['lang'], ['expires' => time() + 31536000, 'path' => '/', 'samesite' => 'Lax', 'secure' => $https]);
        $back = preg_replace('/([?&])lang=\w*&?/', '$1', $_SERVER['REQUEST_URI']);
        header('Location: ' . rtrim($back, '?&'));
        exit;
    }
    // How long each page and quick API answer takes, for Admin > Server. File streams and uploads take as long as the file does, so they are left out.
    $skipTiming = ['media.php', 'image.php', 'card.php', 'pagepic.php', 'cron.php'];
    if (!in_array(basename($_SERVER['SCRIPT_NAME'] ?? ''), $skipTiming, true) && !in_array($_GET['do'] ?? '', ['publish', 'upload_chunk', 'edit_video', 'import_link', 'page_delete'], true)) {
        register_shutdown_function(function () {
            $ms = (int)round((microtime(true) - (float)$_SERVER['REQUEST_TIME_FLOAT']) * 1000);
            $dir = storage_dir() . '/cache';
            if (!is_dir($dir)) @mkdir($dir, 0755, true);
            @file_put_contents("$dir/req-" . gmdate('YmdHi'), "$ms\n", FILE_APPEND);
        });
    }
    set_exception_handler(function (Throwable $ex) {
        error_log((string)$ex);
        http_response_code(500);
        if (defined('IS_API')) { echo json_encode(['error' => 'Something went wrong on the server. Try again.']); return; }
        echo 'Something went wrong on the server. Go back and try again.';
    });
}
