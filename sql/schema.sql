SET NAMES utf8mb4;

CREATE TABLE plans (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(60) NOT NULL,
  price DECIMAL(8,2) NOT NULL DEFAULT 0,
  sort INT NOT NULL DEFAULT 0,
  active TINYINT NOT NULL DEFAULT 1,
  max_accounts INT NOT NULL,
  daily_posts INT NOT NULL,
  max_photos INT NOT NULL DEFAULT 0,
  can_video TINYINT NOT NULL DEFAULT 0,
  can_reel TINYINT NOT NULL DEFAULT 0,
  can_schedule TINYINT NOT NULL DEFAULT 0,
  can_carousel TINYINT NOT NULL DEFAULT 0,   -- carousels and button posts
  can_story TINYINT NOT NULL DEFAULT 0,
  can_live TINYINT NOT NULL DEFAULT 0,
  max_rules INT NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE users (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  email VARCHAR(190) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  is_admin TINYINT NOT NULL DEFAULT 0,
  role VARCHAR(20) NOT NULL DEFAULT '',  -- owner, admin, finance or support; empty is an owner for older admins
  plan_id INT UNSIGNED NOT NULL DEFAULT 1,
  plan_until DATETIME NULL,
  discount INT NOT NULL DEFAULT 0,        -- percent off for this person
  discount_until DATETIME NULL,
  max_accounts INT NULL,                  -- set to give this person their own limits
  daily_posts INT NULL,
  blocked TINYINT NOT NULL DEFAULT 0,
  blocked_why VARCHAR(300) NOT NULL DEFAULT '',
  note VARCHAR(1000) NOT NULL DEFAULT '',
  avatar TINYINT NOT NULL DEFAULT 0,        -- 0 picks one by itself
  billing VARCHAR(300) NOT NULL DEFAULT '',   -- shown on their invoices
  gift VARCHAR(400) NOT NULL DEFAULT '',      -- a gift note shown until they close it
  notes_seen DATETIME NULL,                    -- when they last read their notifications
  last_seen DATETIME NULL,
  session_version INT NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (plan_id) REFERENCES plans(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE login_attempts (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  action VARCHAR(20) NOT NULL,
  email VARCHAR(190) NOT NULL,
  ip VARCHAR(45) NOT NULL,
  created_at DATETIME NOT NULL,
  KEY (action, email, created_at), KEY (action, ip, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE password_resets (
  token_hash CHAR(64) PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  expires_at DATETIME NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE fb_accounts (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  fb_user_id VARCHAR(40) NOT NULL,
  name VARCHAR(190) NOT NULL,
  token TEXT NOT NULL,
  token_expires DATETIME NULL,
  ad_accounts TEXT NULL,            -- JSON list to choose from
  ad_account VARCHAR(40) NULL,      -- the chosen one, used for video carousels and button videos
  updated_at DATETIME NOT NULL,
  UNIQUE KEY (user_id, fb_user_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE fb_pages (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  account_id INT UNSIGNED NOT NULL,
  fb_page_id VARCHAR(40) NOT NULL,
  name VARCHAR(190) NOT NULL,
  token TEXT NOT NULL,
  checked_at DATETIME NULL,         -- last look for new comments
  UNIQUE KEY (user_id, fb_page_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (account_id) REFERENCES fb_accounts(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE posts (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  type ENUM('text','photo','carousel','vcarousel','cta','vcta','video','reel','story','ie') NOT NULL,
  message TEXT NOT NULL,
  link VARCHAR(2000) NOT NULL DEFAULT '',
  options TEXT NULL,                -- JSON: cards, title, button, comment
  created_at DATETIME NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE media (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  post_id INT UNSIGNED NULL,
  position INT NOT NULL DEFAULT 0,
  kind ENUM('photo','video') NOT NULL,
  original_name VARCHAR(190) NOT NULL,
  path VARCHAR(190) NOT NULL,
  mime VARCHAR(60) NOT NULL DEFAULT '',
  size BIGINT UNSIGNED NOT NULL,
  received BIGINT UNSIGNED NOT NULL DEFAULT 0,
  ready TINYINT NOT NULL DEFAULT 0,
  fb_ref VARCHAR(160) NULL,         -- reused when one post goes to many Pages
  upload_key VARCHAR(40) NULL,      -- made by the browser per file, so a repeated start gives back the same upload
  created_at DATETIME NOT NULL,
  KEY (post_id), KEY path (path), KEY user_kind (user_id, kind, created_at), UNIQUE KEY upload_key (user_id, upload_key),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One row per Page that a post goes to.
CREATE TABLE targets (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  post_id INT UNSIGNED NOT NULL,
  user_id INT UNSIGNED NULL,        -- the post's owner, copied so a person's lists stay quick
  page_id INT UNSIGNED NULL,
  page_name VARCHAR(190) NOT NULL,
  message TEXT NULL,                -- set when the text was changed for this Page only
  progress TINYINT NULL,            -- % of the files sent to Facebook while publishing
  run_at DATETIME NOT NULL,
  status ENUM('pending','publishing','published','failed','cancelled','deleted') NOT NULL DEFAULT 'pending',
  started_at DATETIME NULL,
  finished_at DATETIME NULL,
  fb_post_id VARCHAR(100) NULL,
  error VARCHAR(500) NULL,
  comment_status ENUM('pending','sending','sent','failed') NULL,
  comment_tries INT NOT NULL DEFAULT 0,
  comment_after DATETIME NULL,
  likes INT NULL,                   -- read from Facebook for the dashboard
  comments INT NULL,
  shares INT NULL,
  stats_at DATETIME NULL,
  KEY (status, run_at), KEY (post_id), KEY user_state (user_id, status, finished_at), KEY user_wait (user_id, status, run_at), KEY user_time (user_id, run_at),
  FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
  FOREIGN KEY (page_id) REFERENCES fb_pages(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE rules (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  page_id INT UNSIGNED NULL,        -- NULL means every Page
  keywords VARCHAR(500) NOT NULL DEFAULT '',
  reply VARCHAR(2000) NOT NULL,
  sticker VARCHAR(60) NOT NULL DEFAULT '',
  active TINYINT NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (page_id) REFERENCES fb_pages(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Every comment is answered at most once.
CREATE TABLE replies (
  comment_id VARCHAR(100) PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  page_name VARCHAR(190) NOT NULL,
  comment VARCHAR(500) NOT NULL,
  reply VARCHAR(2000) NOT NULL,
  ok TINYINT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL,
  KEY (user_id, created_at),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE lives (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  page_id INT UNSIGNED NULL,
  page_name VARCHAR(190) NOT NULL,
  title VARCHAR(250) NOT NULL,
  fb_live_id VARCHAR(60) NOT NULL,
  stream_url TEXT NOT NULL,
  file VARCHAR(190) NULL,           -- set when the server plays an uploaded video
  pid INT NULL,
  status ENUM('open','ended') NOT NULL DEFAULT 'open',
  created_at DATETIME NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (page_id) REFERENCES fb_pages(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE presets (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  kind ENUM('comment','button','headline','link') NOT NULL,
  name VARCHAR(80) NOT NULL,
  data TEXT NOT NULL,
  UNIQUE KEY (user_id, kind, name),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE library (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  name VARCHAR(190) NOT NULL,
  path VARCHAR(190) NOT NULL,
  mime VARCHAR(60) NOT NULL,
  size BIGINT UNSIGNED NULL,         -- bytes on disk, kept right by the timer job
  created_at DATETIME NOT NULL,
  KEY path (path),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE orders (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  plan_id INT UNSIGNED NOT NULL,
  months INT NOT NULL,
  full_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
  amount DECIMAL(10,2) NOT NULL,
  why VARCHAR(200) NOT NULL DEFAULT '',   -- the discounts that were used
  coupon_id INT UNSIGNED NULL,
  method VARCHAR(20) NOT NULL DEFAULT '',
  reference VARCHAR(120) NOT NULL DEFAULT '',
  status ENUM('waiting','review','approved','rejected') NOT NULL DEFAULT 'waiting',
  by_admin TINYINT NOT NULL DEFAULT 0,      -- an invoice the admin made for this person
  note VARCHAR(300) NOT NULL DEFAULT '',
  created_at DATETIME NOT NULL,
  decided_at DATETIME NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (plan_id) REFERENCES plans(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE invoices (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,   -- the running invoice number
  order_id INT UNSIGNED NOT NULL UNIQUE,
  user_id INT UNSIGNED NOT NULL,
  data TEXT NOT NULL,                           -- JSON: names, item and amounts as they were
  created_at DATETIME NOT NULL,
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE admin_log (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  admin_id INT UNSIGNED NULL,
  what VARCHAR(300) NOT NULL,
  created_at DATETIME NOT NULL,
  FOREIGN KEY (admin_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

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
  online INT NOT NULL DEFAULT 0,
  swap_used INT NOT NULL DEFAULT 0,
  io_busy FLOAT NULL,                   -- % of the minute the disk was busy
  videos SMALLINT NOT NULL DEFAULT 0,   -- ffmpeg programs running
  reqs INT NOT NULL DEFAULT 0,          -- pages and quick API answers in the minute
  req_p95 INT NULL,                     -- the slowest 5% took at least this long (ms)
  req_slow INT NOT NULL DEFAULT 0       -- answers that took over 2 seconds
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Every stored file deleted, by whom and why, and the cleanup's own notes (kind 'event').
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE settings (
  name VARCHAR(60) PRIMARY KEY,
  value TEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT INTO plans (id,name,price,sort,max_accounts,daily_posts,max_photos,can_video,can_reel,can_schedule,can_carousel,can_story,can_live,max_rules) VALUES
 (1,'Free',0,1,1,5,0,0,0,0,0,0,0,0),
 (2,'Starter',2.99,2,3,50,4,1,0,0,1,0,0,1),
 (3,'Basic',3.99,3,5,100,10,1,1,1,1,0,0,2),
 (4,'Standard',4.99,4,10,300,10,1,1,1,1,1,1,4),
 (5,'Premium',7.99,5,20,600,10,1,1,1,1,1,1,6),
 (6,'Professional',12.99,6,50,1500,10,1,1,1,1,1,1,10),
 (7,'Enterprise',19.99,7,120,4000,10,1,1,1,1,1,1,20);


-- Indexes for busy pages and the timer job.
ALTER TABLE targets ADD KEY finished (status, finished_at);
ALTER TABLE targets ADD KEY comment_due (comment_status, comment_after);
ALTER TABLE users ADD KEY last_seen (last_seen);
ALTER TABLE orders ADD KEY decided (status, decided_at);
ALTER TABLE lives ADD KEY state (status);
ALTER TABLE media ADD KEY created (created_at);
ALTER TABLE posts ADD KEY user_made (user_id, created_at);
