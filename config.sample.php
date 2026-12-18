<?php
// Normally install.php writes config.php for you. To do it by hand:
// Copy this file to config.php and fill in your own values.
// Never share config.php: it holds your database and Facebook secrets.
return [
    'site_name' => 'adstools',
    'base_url'  => 'https://your-domain.com',      // no slash at the end
    'support_email' => 'support@your-domain.com',
    'mail_from'     => 'no-reply@your-domain.com',

    'db_host' => 'localhost',
    'db_name' => 'adstools',
    'db_user' => 'adstools',
    'db_pass' => '',

    // 64 hex characters. Create with: php -r "echo bin2hex(random_bytes(32));"
    // Keep it safe: changing it means every Facebook account must be reconnected.
    'app_key' => '',

    // From developers.facebook.com > your app > App settings > Basic
    'fb_app_id'     => '',
    'fb_app_secret' => '',
    'fb_version'    => 'v26.0',

    // Video carousels and button videos are made through the customer's ad account.
    // Set to true once your Facebook app may use ads_management and pages_manage_ads.
    'fb_ads'        => false,

    // Path to ffmpeg, for editing videos and for playing a video to Facebook Live.
    // Leave empty if your hosting doesn't have it.
    'ffmpeg'        => '',

    'max_photo_mb' => 10,
    'max_video_mb' => 500,

    // Leave these alone. They exist so the site can be tested without Facebook.
    'fb_graph_url'  => 'https://graph.facebook.com',
    'fb_video_url'  => 'https://graph-video.facebook.com',
    'fb_dialog_url' => 'https://www.facebook.com',
];
