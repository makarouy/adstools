<?php
/* Short tips at the top of each page, and small (?) hints beside fields. People can close one tip, or switch all tips off. */

const TIPS = [
    'dashboard.php' => 'Use the two lists at the top to see one Page or a different time. Tap a ring card to open that part of the site.',
    'post.php' => 'Write your post, add photos or a video, then choose your Pages. The best format is picked for you, and you can change it any time.',
    'scheduled.php' => 'Every post waiting to go out is on this calendar. Open one to change its words or time, or tick several to cancel them together.',
    'posts.php' => 'Everything you sent is here. If a post failed, the reason is shown under it. Tap Retry to try again.',
    'replies.php' => 'Add words people often write, like “price” or “part 2”. When a comment has one of them, your reply is sent by itself.',
    'live.php' => 'Choose a Page and a video, then press Go live. The video plays as a live stream until the time you chose is up.',
    'images.php' => 'Keep pictures you use often here, like your logo. You can pick them while writing a post, or use them as stickers.',
    'delete.php' => 'Choose a Page, tap the posts you want gone, then press Delete. Deleted posts can’t come back.',
    'accounts.php' => 'Press Connect Facebook and allow the Pages you want. If posting stops working, press Refresh Pages.',
    'account.php' => 'Pick an avatar you like and keep your name up to date. Your plan and its end date are shown at the top.',
    'billing.php' => 'All your invoices and payments are here. Open an invoice to save it as a picture or print it.',
    'pricing.php' => 'Choose how long first: longer plans cost less each month. Have a discount code? Type it before you choose a plan.',
    'pay.php' => 'KHQR and ABA PayWay start your plan by themselves. For a bank transfer, send the money, then type the transaction number.',
    'invoice.php' => 'Save the invoice as PNG or JPG to send it in a chat, or print it.',
    'admin:overview' => 'Pick any dates at the top. Every number and chart changes to match, and compares with the same number of days before.',
    'admin:functions' => 'Choose a state for each function. When it isn’t On, nobody can use it, and people see your message.',
    'admin:users' => 'Open a person to give a gift, add days, change their plan, password or details. Tick several people to change them all at once.',
    'admin:roles' => 'Owner can do everything. Admin can do everything except roles and the Facebook, payment, email and server settings. Finance handles money. Support helps customers.',
    'admin:paylog' => 'Filter by dates, client, method or step. Click an order number to see its whole story.',
    'admin:orders' => 'KHQR and PayWay payments approve themselves. Approve bank transfers only after you see the money in your account.',
    'admin:plans' => 'Change prices and limits here. Changes count right away for everyone on that plan.',
    'admin:coupons' => 'Make a code people type when they pay. You can limit how many times it is used and when it ends.',
    'admin:payment' => 'Turn on a payment method and fill in its details. It shows at checkout once everything is filled in.',
    'admin:facebook' => 'Copy the two addresses into your Meta app first, then paste the App ID and App secret here.',
    'admin:server' => 'Every line should say OK. The timer job has to run every minute for scheduled posts.',
];

function tips_on(): bool { return ($_COOKIE['tips'] ?? '1') !== '0'; }
function page_tip(string $current): string
{
    $key = $current === 'admin.php' ? 'admin:' . (query('s') ?: 'overview') : basename($_SERVER['SCRIPT_NAME'] ?? '');
    if (!isset(TIPS[$key])) return '';
    return '<aside class="tipbox" data-tip="' . e($key) . '">' . icon('bulb') . '<p><strong>Tip</strong> ' . e(TIPS[$key]) . '</p><button type="button" class="tipx" aria-label="Hide this tip">' . icon('x') . '</button></aside>';
}
/** A small (?) beside a field. The text shows when it is tapped or hovered. */
function hint(string $text): string { return '<button type="button" class="hint" data-hint="' . e($text) . '" aria-label="' . e($text) . '">?</button>'; }
