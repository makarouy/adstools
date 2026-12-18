# adstools setup

Post to many Facebook Pages from one place, with plans, payments and full admin control.

## What you need
- PHP 8.1 or newer (curl, pdo_mysql, openssl, mbstring, fileinfo; gd is nice to have), MySQL or MariaDB, HTTPS
- A timer job (cron) that runs every minute
- **ffmpeg** for editing videos, MOV files and playing videos to Facebook Live. Most shared hosting doesn't have it, so use a VPS if you want these.

## Fastest: one command on a VPS
For a new Ubuntu 22.04 or 24.04 server, with your domain already pointing to it:

    sudo apt-get install -y unzip
    unzip adstools-v12.zip && cd adstools
    sudo bash setup.sh

It asks for your domain, email and a password, then installs the web server, database, ffmpeg, timer job and HTTPS. During HTTPS setup, Let's Encrypt asks you to accept its terms.

## By hand
1. Put `adstools` outside your web folder and point the domain at `adstools/public`. If your host won't allow that, put everything, including the hidden `.htaccess` files, in `public_html` (Apache or LiteSpeed only; on Nginx, point the domain at `public`).
2. Create an empty MySQL database, then open `https://your-domain.com/install.php`. **Do this right after uploading**, because whoever opens it first sets up the site. It switches itself off when it finishes.
3. Log in and open **Admin, Server**. Run the timer job shown there every minute.

Keep a private copy of `config.php`. Without its `app_key`, saved keys can't be read and every Facebook account must be reconnected.

## Connect Facebook (Admin, Facebook app)
1. At developers.facebook.com, create an app and add Facebook Login.
2. Copy the redirect address and privacy address from the Admin page into it. Read the privacy page first and adjust it to your business.
3. Paste the app ID and secret into the Admin page. You can now test with your own Pages.
4. **Customers can't connect until Meta approves** these permissions, probably with business verification:
   - Posting: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`
   - Comments and auto-reply: `pages_read_user_content`, `pages_manage_engagement`
   - Video carousels, video buttons and Instant Experience: `ads_management`, `pages_manage_ads`

Turn on "Use ad accounts" once the last two are approved, then reconnect each Facebook account. No ad is ever started.

## Take payments (Admin, Payment methods)
**ABA PayWay.** Enter the merchant ID and API key from PayWay. Start in Sandbox mode, make a test payment, then switch to Live with your live key. Ask PayWay to allow your domain on your merchant profile, or it refuses the callback address.

**KHQR (Bakong).** Enter your Bakong account ID and name, and a token from api-bakong.nbc.gov.kh. Make one small real payment to yourself before you open it to customers. If Bakong doesn't answer your server, ask them whether it has to be in Cambodia. Enter the email you registered with, so the token can renew itself.

**Bank transfer.** The customer sends a reference and you approve it under Admin, Payments.

PayWay and KHQR orders start only after the payment company confirms the right amount, currency and account.

### Bank accounts
Under Bank transfer, add each bank with its account name and number. At checkout the client taps a bank, copies the details, and sends you the transaction number. You approve it under Admin, Payments.

### Invoices and the payment log
- Set your business name, address and tax number under Payment methods, Invoices.
- A client gets an invoice as soon as a payment is confirmed, and can save it as PNG or JPG or print it.
- Admin, Payments, Create an invoice for a client: choose a plan, a length and, if you like, your own price. The client sees it on the dashboard and under Billing, and can pay it there.
- Every step of every payment is in the log, for the client under Billing and for you under Admin, Payments. Both can be downloaded as CSV.
- An invoice keeps the names and amounts it was made with, even if you change a plan later.

### Dashboard numbers
The timer job reads reactions, comments and shares for posts of the last 30 days: every hour for the first two days, then twice a day.

## Control everything
- **Functions:** set each one to On, Coming soon, In maintenance, In development or Hidden, with your own message. Admins can still use them, to test. Scheduled posts wait while their type isn't on.
- **Users:** gifts, plan, end date, +7/+30/+90/+365 days, no end date, personal discount, own limits, details, password reset link, see the site as them, block, delete. Tick several people to give a gift, add days or set a discount at once.
- **Staff and roles:** Owner, Admin, Finance and Support, each with its own permissions. Only the owner gives roles.
- **Overview:** pick any dates; income, new clients, posts, the sign-up to paying funnel, most active clients, plans ending soon. Download as CSV.
- **Payment log:** every payment step, filtered by dates, client, method or step. Download as CSV.
- **Contact and terms:** contact details, Terms of Service and Privacy Policy in English and Khmer.
- **Server:** how long post files and My pictures are kept, and stored files by person.
- **Plans, discount codes, home page text, colors, announcement, free trial, sign-up, maintenance mode, size limits, email.**
- **Activity:** what each admin changed.

## Update an installed copy
From version 3 or later on a VPS, unzip the new version and run this inside its folder. It keeps your settings, database and uploads:

    sudo bash update.sh /var/www/adstools

On shared hosting, upload the new files over the old ones, keep `config.php` and `storage`, then run `php cron/update.php`. Make a copy of your database first.

## How it behaves
- **Failed posts are not resent automatically**, because the post may already be on the Page. Use Retry on the Posts page.
- **Auto-reply** covers posts and Reels from the last 7 days on each connected Page, and answers each comment once.
- **Playing a video to Live** uses a lot of processor time and about 1.4 GB of upload data an hour for each stream.
- **Uploads** are deleted after their posts finish, 7 days by default (Admin, Server). My pictures stay unless the admin sets a time.
- **Changing plan:** renewing the same plan adds time after the end date. Another plan starts at once, and the days left are turned into days on the new plan, by price.
- **Daily limits** count each Page as one post, over the last 24 hours.

## Files
- `public/` pages, styling and JavaScript; `app/` the code behind them; `app/admin/` the admin screens
- `cron/` timer job, updater, admin command; `sql/` database tables
- Font: Kantumruy Pro (SIL Open Font License). QR codes: qrcode-generator (MIT).
