# របៀបដាក់ adstools លើ tools.adsadviser.com

ឯកសារនេះពន្យល់ជាជំហានៗ ដើម្បីដាក់វេបសាយលើ Host ហើយសាកប្រើពិតប្រាកដ។

## ១. អ្វីដែលត្រូវមាន
- **VPS Ubuntu 22.04 ឬ 24.04** (ល្អបំផុត) ឬ Shared hosting ដែលមាន PHP 8.1+ និង MySQL/MariaDB
- Domain **tools.adsadviser.com** ចង្អុល (A record) ទៅ IP របស់ Server
- **HTTPS** (ត្រូវតែមាន ព្រោះ Facebook និង ABA PayWay មិនដំណើរការលើ http:// ទេ)
- **Cron job** រត់រៀងរាល់ ១ នាទី (សម្រាប់ផុសកំណត់ពេល ឆ្លើយមតិ ពិនិត្យការបង់ប្រាក់ និងលុបឯកសារចាស់)
- **ffmpeg** (មិនចាំបាច់ តែត្រូវការសម្រាប់កែវីដេអូ និង Live) — Shared hosting ភាគច្រើនគ្មានទេ

## ២. វិធីលឿនបំផុត: VPS (មួយបញ្ជា)
1. ក្នុង DNS របស់ adsadviser.com បង្កើត A record: `tools` → IP Server។ រង់ចាំប៉ុន្មាននាទី។
2. Upload `adstools-v12.zip` ទៅ Server រួចរត់៖

       sudo apt-get install -y unzip
       unzip adstools-v12.zip && cd adstools
       sudo bash setup.sh

3. វាសួរ Domain (វាយ `tools.adsadviser.com`) អ៊ីមែល និងពាក្យសម្ងាត់ Admin។ វាដំឡើង Apache, PHP, MariaDB, ffmpeg, Cron និង HTTPS ឲ្យដោយខ្លួនឯង។
4. បើក https://tools.adsadviser.com ហើយចូលដោយអ៊ីមែល និងពាក្យសម្ងាត់ដែលបានដាក់។ គណនីនេះជា **ម្ចាស់ (Owner)**។

## ៣. Shared hosting (cPanel) — ធ្វើដោយដៃ
1. បង្កើត Subdomain `tools` ហើយបើក **SSL (AutoSSL / Let's Encrypt)**។
2. Upload ឯកសារទាំងអស់។ ល្អបំផុត៖ ដាក់ folder `adstools` ក្រៅ `public_html` ហើយចង្អុល Document root របស់ subdomain ទៅ `adstools/public`។ បើមិនអាច ដាក់ទាំងអស់ក្នុង folder subdomain (រួមទាំងឯកសារលាក់ `.htaccess`)។
3. ក្នុង cPanel › MySQL Databases បង្កើត Database និង User (ផ្តល់សិទ្ធិទាំងអស់)។
4. **ភ្លាមៗ** បើក https://tools.adsadviser.com/install.php ហើយបំពេញព័ត៌មាន Database និងគណនី Admin។ (អ្នកណាបើកមុនគេ នឹងក្លាយជាម្ចាស់ ដូច្នេះធ្វើភ្លាមក្រោយ Upload)
5. ក្នុង cPanel › Cron Jobs ដាក់រត់ **រៀងរាល់នាទី** (យកបញ្ជាពិតពី Admin › ម៉ាស៊ីនមេ)៖

       php /home/USER/adstools/cron/publish.php

6. ទុកច្បាប់ចម្លង `config.php` ឲ្យមានសុវត្ថិភាព (កុំផ្ញើឲ្យអ្នកណា)។ បើបាត់ `app_key` គណនី Facebook ទាំងអស់ត្រូវភ្ជាប់ឡើងវិញ។

## ៤. ភ្ជាប់ Facebook (Admin › Facebook app)
1. ចូល developers.facebook.com › បង្កើត App (ប្រភេទ Business) › បន្ថែម **Facebook Login for Business**។
2. ចម្លងពីទំព័រ Admin ទៅក្នុង Meta app៖
   - Valid OAuth Redirect URI: `https://tools.adsadviser.com/fb_callback.php`
   - Privacy Policy URL: `https://tools.adsadviser.com/privacy.php`
   - Terms of Service URL: `https://tools.adsadviser.com/terms.php`
   - User data deletion: `https://tools.adsadviser.com/privacy.php`
3. បិទភ្ជាប់ **App ID** និង **App secret** ក្នុង Admin › Facebook app (កុំផ្ញើក្នុង Chat ឬ Email)។
4. ពេលនេះ អ្នក (និងអ្នកមានតួនាទីក្នុង App) អាចសាកជាមួយផេករបស់ខ្លួនបានភ្លាម។ សម្រាប់អតិថិជនទូទៅ ត្រូវស្នើ **App Review** សម្រាប់សិទ្ធិ៖ `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `pages_read_user_content`, `pages_manage_engagement` (ភាគច្រើនត្រូវ Business verification)។

## ៥. ទទួលការបង់ប្រាក់ (Admin › វិធីបង់ប្រាក់)
- **KHQR (Bakong):** ដាក់ Bakong account (ឧ. yourname@aclb) ឈ្មោះ និង Token ពី api-bakong.nbc.gov.kh។
- **ABA PayWay:** ដាក់ Merchant ID និង API key ហើយផ្ញើ Callback address ដែលបង្ហាញក្នុង Admin ទៅ ABA ឲ្យអនុញ្ញាត Domain។
- **ផ្ទេរតាមធនាគារ:** បន្ថែមគណនីធនាគារ។ Admin ត្រូវអនុម័តដោយដៃក្រោយឃើញលុយចូល។
- វិធីបង់ដែលបានបើក នឹងបង្ហាញនៅ Footer និងទំព័រដើមដោយខ្លួនឯង។

## ៦. ការកំណត់ដំបូង (Admin)
1. **ការកំណត់វេបសាយ:** ឈ្មោះវេបសាយ ភាសាដើម (ខ្មែរ) ពណ៌ ម៉ោងតំបន់ (កម្ពុជា)។
2. **ទំនាក់ទំនង និងលក្ខខណ្ឌ:** អ៊ីមែល ទូរស័ព្ទ Telegram Facebook និងអានពិនិត្យ លក្ខខណ្ឌប្រើប្រាស់ និងគោលការណ៍ឯកជនភាព (ខ្មែរ និងអង់គ្លេស)។
3. **កញ្ចប់:** Free, Starter $2.99, Basic $3.99, Standard $4.99, Premium $7.99, Professional $12.99, Enterprise $19.99 — កែតម្លៃ និងដែនកំណត់បានទាំងអស់។
4. **ម៉ាស៊ីនមេ:** ពិនិត្យ Checks ទាំងអស់ឲ្យ OK និងកំណត់ថ្ងៃលុបឯកសារផុស (លំនាំដើម ៧ ថ្ងៃ)។
5. **បុគ្គលិក និងតួនាទី:** បន្ថែមបុគ្គលិក (Admin, Finance, Support) តាមអ៊ីមែល។

## ៧. បញ្ជីសាកល្បង (Test) ក្រោយដាក់រួច
- [ ] បើកវេបសាយលើទូរស័ព្ទ និងកុំព្យូទ័រ ប្តូរ ខ្មែរ/EN និងងងឹត/ភ្លឺ
- [ ] ចុះឈ្មោះគណនីសាកល្បងមួយ
- [ ] ភ្ជាប់ Facebook ហើយឃើញផេក និងរូបផេក
- [ ] ផុសអក្សរ រូបភាព វីដេអូ Reel ទៅផេក ២ ហើយមើលលើ Facebook
- [ ] កំណត់ពេលផុស ៥ នាទីក្រោយ (Cron ត្រូវដំណើរការ)
- [ ] លុបផុសចេញពី Facebook ពី ប្រវត្តិផុស ឬ សម្អាតផុស
- [ ] បង្កើតច្បាប់ឆ្លើយមតិ ហើយសាក Comment លើផុស
- [ ] ទិញកញ្ចប់ Starter ដោយ KHQR ចំនួនតិច (ឧ. កំណត់តម្លៃ $0.10 សិន) ហើយមើលវិក្កយបត្រ
- [ ] Admin: ផ្តល់កាដូ បន្ថែមថ្ងៃ មើល Overview និងកំណត់ត្រាបង់ប្រាក់

## ៨. ធ្វើបច្ចុប្បន្នភាពពេលក្រោយ
- VPS: unzip កំណែថ្មី ហើយរត់ `sudo bash update.sh /var/www/adstools`
- Shared hosting: Backup Database សិន → Upload ឯកសារថ្មីជាន់លើ (ទុក `config.php` និង `storage`) → រត់ `php cron/update.php`

## ៩. បើមានបញ្ហា
- ផុសមិនចេញតាមពេល → ពិនិត្យ Cron ក្នុង Admin › ម៉ាស៊ីនមេ
- ភ្ជាប់ Facebook មិនបាន → ពិនិត្យ Redirect URI និង App ID/secret, និង HTTPS
- KHQR មិនបញ្ជាក់ → ពិនិត្យ Bakong token (ប៊ូតុង «បន្ត Bakong token ឥឡូវ»)
- ឯកសារ log កំហុស PHP របស់ Host ជួយប្រាប់មូលហេតុ
